package com.yorumi.app;

import android.app.Activity;
import android.content.Intent;
import android.util.AtomicFile;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONObject;
import org.json.JSONArray;
import android.os.Build;
import android.os.Environment;
import android.net.Uri;
import android.provider.Settings;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.IntentFilter;
import android.content.pm.PackageInstaller;
import android.os.Handler;
import android.os.Looper;
import androidx.core.content.ContextCompat;
import java.io.OutputStream;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.CipherInputStream;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;

@CapacitorPlugin(name = "NativeDownloadStorage")
public class NativeDownloadStoragePlugin extends Plugin {
    private static final int BUFFER_SIZE = 128 * 1024;
    private static final int HLS_CONCURRENCY = 6;
    private static final int HLS_PREFETCH_WINDOW = HLS_CONCURRENCY * 2;
    private static final long HLS_STORAGE_BUFFER_BYTES = 64L * 1024L * 1024L;
    private static final int SEGMENT_RETRIES = 3;
    private final Map<String, Boolean> pausedOperations = new ConcurrentHashMap<>();
    private final Map<String, Boolean> cancelledOperations = new ConcurrentHashMap<>();
    private final Map<String, byte[]> hlsKeyCache = new ConcurrentHashMap<>();
    private final OkHttpClient client = new OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build();

    @PluginMethod
    public void download(PluginCall call) {
        String operationId = call.getString("operationId", "");
        String url = call.getString("url", "");
        String relativePath = call.getString("relativePath", "");
        String referer = call.getString("referer", "");
        boolean hls = call.getBoolean("hls", false);
        int maxHeight = call.getInt("maxHeight", 720);
        if (operationId.isEmpty() || url.isEmpty() || relativePath.isEmpty()) {
            call.reject("Missing download parameters");
            return;
        }

        pausedOperations.put(operationId, false);
        cancelledOperations.remove(operationId);
        new Thread(() -> {
            File temp = null;
            File transportTemp = null;
            try {
                File target = resolveTarget(relativePath);
                temp = new File(target.getAbsolutePath() + ".tmp");
                transportTemp = hls ? new File(target.getAbsolutePath() + ".hls.tmp.ts") : temp;
                File parent = target.getParentFile();
                if (parent == null || (!parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory())) {
                    throw new IOException("Unable to create download directory");
                }
                if (temp.exists() && !temp.delete()) throw new IOException("Unable to reset partial download");
                if (transportTemp.exists() && !transportTemp.equals(temp) && !transportTemp.delete()) {
                    throw new IOException("Unable to reset partial HLS download");
                }

                DownloadStats stats = hls
                    ? downloadHls(operationId, url, referer, transportTemp, maxHeight)
                    : downloadFile(operationId, url, referer, temp);
                if (stats.bytes <= 0 || !transportTemp.exists()) throw new IOException("Downloaded file is empty");
                boolean savedAsHlsTs = false;
                File finalTarget = target;
                File sourceToMove = temp;
                if (hls) {
                    emitProgress(operationId, 99, stats.bytes, stats.bytes);
                    try {
                        transmuxToMp4(transportTemp, temp);
                        if (!transportTemp.delete()) transportTemp.deleteOnExit();
                    } catch (IOException transmuxError) {
                        // Fallback: keep raw MPEG-TS stream so offline hls.js playback succeeds instead of losing the download
                        if (temp.exists()) temp.delete();
                        savedAsHlsTs = true;
                        sourceToMove = transportTemp;
                        String targetPath = target.getAbsolutePath();
                        finalTarget = new File(targetPath.replaceAll("(?i)\\.mp4$", ".ts"));
                    }
                }
                checkCancelled(operationId);
                if (!sourceToMove.exists() || sourceToMove.length() <= 0) throw new IOException("Final video file is empty");
                if (finalTarget.exists() && !finalTarget.delete()) throw new IOException("Unable to replace existing download");
                if (!sourceToMove.renameTo(finalTarget)) {
                    Files.move(sourceToMove.toPath(), finalTarget.toPath());
                }

                JSArray segmentsJson = new JSArray();
                if (savedAsHlsTs && stats.segments != null) {
                    for (SegmentRange seg : stats.segments) {
                        JSObject segObj = new JSObject();
                        segObj.put("offset", seg.offset);
                        segObj.put("size", seg.size);
                        segObj.put("duration", seg.duration);
                        segmentsJson.put(segObj);
                    }
                }

                JSObject result = new JSObject();
                result.put("filePath", finalTarget.getAbsolutePath());
                result.put("fileUrl", LocalMediaProxyPlugin.getFileUrl(finalTarget));
                result.put("fileSize", finalTarget.length());
                result.put("duration", stats.duration);
                result.put("isHls", savedAsHlsTs);
                result.put("hlsSegments", segmentsJson);
                call.resolve(result);
            } catch (Exception error) {
                if (temp != null && temp.exists()) temp.delete();
                if (transportTemp != null && transportTemp.exists()) transportTemp.delete();
                call.reject(error.getMessage() != null ? error.getMessage() : "Native download failed", error);
            } finally {
                pausedOperations.remove(operationId);
                cancelledOperations.remove(operationId);
            }
        }, "yorumi-native-download").start();
    }

    @PluginMethod
    public void writeText(PluginCall call) {
        String relativePath = call.getString("relativePath", "");
        String content = call.getString("content", "");
        if (relativePath.isEmpty()) {
            call.reject("Missing file path");
            return;
        }
        new Thread(() -> {
            try {
                File target = resolveTarget(relativePath);
                File parent = target.getParentFile();
                if (parent == null || (!parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory())) throw new IOException("Unable to create directory");
                Files.write(target.toPath(), content.getBytes(StandardCharsets.UTF_8));
                JSObject result = new JSObject();
                result.put("filePath", target.getAbsolutePath());
                result.put("fileUrl", LocalMediaProxyPlugin.getFileUrl(target));
                result.put("fileSize", target.length());
                call.resolve(result);
            } catch (Exception error) {
                call.reject(error.getMessage(), error);
            }
        }, "yorumi-native-write").start();
    }

    @PluginMethod
    public void delete(PluginCall call) {
        String rawPath = call.getString("filePath", "");
        try {
            File target = new File(rawPath).getCanonicalFile();
            File root = getDownloadRoot().getCanonicalFile();
            if (!target.getPath().startsWith(root.getPath() + File.separator)) throw new IOException("Invalid download path");
            deleteRecursively(target);
            call.resolve();
        } catch (Exception error) {
            call.reject(error.getMessage(), error);
        }
    }

    @PluginMethod
    public void setPaused(PluginCall call) {
        String operationId = call.getString("operationId", "");
        if (pausedOperations.containsKey(operationId)) {
            pausedOperations.put(operationId, call.getBoolean("paused", false));
        }
        call.resolve();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String operationId = call.getString("operationId", "");
        if (pausedOperations.containsKey(operationId)) {
            cancelledOperations.put(operationId, true);
            pausedOperations.put(operationId, false);
        }
        call.resolve();
    }

    private void checkCancelled(String operationId) throws IOException {
        if (Boolean.TRUE.equals(cancelledOperations.get(operationId))) {
            throw new IOException("Download cancelled");
        }
    }

    private DownloadStats downloadFile(String operationId, String url, String referer, File target) throws Exception {
        RequestTarget source = resolveRequestTarget(url, referer);
        try (Response response = executeWithHeaderFallback(source.url, source.referer)) {
            if (!response.isSuccessful() || response.body() == null) throw new IOException("Download failed (HTTP " + response.code() + ")");
            long total = response.body().contentLength();
            try (BufferedInputStream input = new BufferedInputStream(response.body().byteStream());
                 BufferedOutputStream output = new BufferedOutputStream(new FileOutputStream(target))) {
                return copy(operationId, input, output, total, 0, 100);
            }
        }
    }

    private DownloadStats downloadHls(String operationId, String playlistUrl, String referer, File target, int maxHeight) throws Exception {
        Playlist playlist = resolveMediaPlaylist(playlistUrl, referer, 0, maxHeight, 0);
        ensureHlsStorageAvailable(target, playlist.estimatedBytes);
        long written = 0;
        List<SegmentRange> segmentRanges = new ArrayList<>();
        HlsProgressTracker progressTracker = new HlsProgressTracker(operationId, playlist.segments.size());
        File segmentDirectory = new File(target.getAbsolutePath() + ".segments");
        deleteRecursively(segmentDirectory);
        if (!segmentDirectory.mkdirs()) throw new IOException("Unable to create HLS staging directory");
        ExecutorService executor = Executors.newFixedThreadPool(HLS_CONCURRENCY);
        try {
            List<Future<Integer>> downloads = new ArrayList<>();
            for (int index = 0; index < playlist.segments.size(); index++) {
                downloads.add(null);
            }
            int initialDownloads = Math.min(HLS_PREFETCH_WINDOW, playlist.segments.size());
            for (int index = 0; index < initialDownloads; index++) {
                downloads.set(index, submitHlsSegmentDownload(
                    executor, operationId, playlist, progressTracker, segmentDirectory, index
                ));
            }

            try (BufferedOutputStream output = new BufferedOutputStream(new FileOutputStream(target))) {
                byte[] buffer = new byte[BUFFER_SIZE];
                for (int index = 0; index < playlist.segments.size(); index++) {
                    checkCancelled(operationId);
                    waitIfPaused(operationId);
                    checkCancelled(operationId);
                    awaitHlsSegment(downloads.get(index));
                    File segmentFile = new File(segmentDirectory, String.format("%06d.part", index));
                    if (segmentFile.length() <= 0) {
                        throw new IOException("Downloaded HLS segment " + (index + 1) + " is empty");
                    }
                    long segmentOffset = written;
                    try (BufferedInputStream input = new BufferedInputStream(new FileInputStream(segmentFile))) {
                        int read;
                        while ((read = input.read(buffer)) != -1) {
                            output.write(buffer, 0, read);
                            written += read;
                        }
                    }
                    segmentRanges.add(new SegmentRange(
                        segmentOffset,
                        written - segmentOffset,
                        playlist.segmentDurations.get(index)
                    ));
                    if (!segmentFile.delete()) {
                        throw new IOException("Unable to clear HLS segment " + (index + 1));
                    }

                    int nextIndex = index + HLS_PREFETCH_WINDOW;
                    if (nextIndex < playlist.segments.size()) {
                        downloads.set(nextIndex, submitHlsSegmentDownload(
                            executor, operationId, playlist, progressTracker, segmentDirectory, nextIndex
                        ));
                    }
                }
            }
        } finally {
            executor.shutdownNow();
            deleteRecursively(segmentDirectory);
        }
        return new DownloadStats(written, playlist.duration, segmentRanges);
    }

    private void transmuxToMp4(File source, File target) throws IOException {
        MediaExtractor extractor = new MediaExtractor();
        MediaMuxer muxer = null;
        try {
            extractor.setDataSource(source.getAbsolutePath());
            muxer = new MediaMuxer(target.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            Map<Integer, Integer> trackMap = new HashMap<>();
            int maxInputSize = 1024 * 1024;
            for (int index = 0; index < extractor.getTrackCount(); index++) {
                MediaFormat format = extractor.getTrackFormat(index);
                String mime = format.getString(MediaFormat.KEY_MIME);
                if (mime == null || (!mime.startsWith("video/") && !mime.startsWith("audio/"))) continue;
                extractor.selectTrack(index);
                trackMap.put(index, muxer.addTrack(format));
                if (format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
                    maxInputSize = Math.max(maxInputSize, format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE));
                }
            }
            if (trackMap.isEmpty()) throw new IOException("Downloaded stream contains no playable audio or video tracks");

            muxer.start();
            ByteBuffer buffer = ByteBuffer.allocateDirect(maxInputSize);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            long firstSampleTimeUs = -1;
            while (true) {
                buffer.clear();
                int size = extractor.readSampleData(buffer, 0);
                if (size < 0) break;
                int sourceTrack = extractor.getSampleTrackIndex();
                Integer destinationTrack = trackMap.get(sourceTrack);
                if (destinationTrack != null) {
                    long sampleTimeUs = extractor.getSampleTime();
                    if (firstSampleTimeUs < 0) firstSampleTimeUs = sampleTimeUs;
                    info.set(0, size, Math.max(0, sampleTimeUs - firstSampleTimeUs), extractor.getSampleFlags());
                    muxer.writeSampleData(destinationTrack, buffer, info);
                }
                extractor.advance();
            }
        } catch (RuntimeException error) {
            throw new IOException("Unable to finalize HLS stream as MP4", error);
        } finally {
            extractor.release();
            if (muxer != null) {
                try { muxer.stop(); } catch (Exception ignored) {}
                muxer.release();
            }
        }
        if (!target.exists() || target.length() <= 0) throw new IOException("Unable to finalize HLS stream as MP4");
    }

    private Future<Integer> submitHlsSegmentDownload(
        ExecutorService executor,
        String operationId,
        Playlist playlist,
        HlsProgressTracker progressTracker,
        File segmentDirectory,
        int index
    ) {
        File segmentFile = new File(segmentDirectory, String.format("%06d.part", index));
        return executor.submit(() -> {
            downloadHlsSegment(
                operationId,
                playlist.segments.get(index),
                playlist.referer,
                index,
                playlist.segments.size(),
                progressTracker,
                segmentFile
            );
            return index;
        });
    }

    private void awaitHlsSegment(Future<Integer> download) throws Exception {
        if (download == null) throw new IOException("HLS segment was not scheduled");
        try {
            download.get();
        } catch (ExecutionException error) {
            Throwable cause = error.getCause();
            if (cause instanceof Exception) throw (Exception) cause;
            throw new IOException("HLS segment download failed", cause);
        }
    }

    private void ensureHlsStorageAvailable(File target, long estimatedBytes) throws IOException {
        File parent = target.getParentFile();
        if (parent == null || estimatedBytes <= 0) return;
        long availableBytes = parent.getUsableSpace();
        long requiredBytes = estimatedBytes + HLS_STORAGE_BUFFER_BYTES;
        if (availableBytes > 0 && availableBytes < requiredBytes) {
            long requiredMb = (requiredBytes + (1024L * 1024L) - 1) / (1024L * 1024L);
            long availableMb = availableBytes / (1024L * 1024L);
            throw new IOException(
                "Not enough storage for this episode. About " + requiredMb
                    + " MB is required; " + availableMb + " MB is available."
            );
        }
    }

    private void downloadHlsSegment(
        String operationId,
        SegmentSource segmentSource,
        String referer,
        int segmentIndex,
        int segmentCount,
        HlsProgressTracker progressTracker,
        File segmentFile
    ) throws Exception {
        Exception lastError = null;
        for (int attempt = 1; attempt <= SEGMENT_RETRIES; attempt++) {
            checkCancelled(operationId);
            waitIfPaused(operationId);
            checkCancelled(operationId);
            RequestTarget source = resolveRequestTarget(segmentSource.url, referer);
            try (Response response = executeWithHeaderFallback(source.url, source.referer)) {
                if (!response.isSuccessful() || response.body() == null) {
                    throw new IOException("HTTP " + response.code());
                }
                InputStream responseStream = response.body().byteStream();
                if (segmentSource.keyUrl != null) {
                    byte[] key = loadHlsKey(segmentSource.keyUrl, referer);
                    Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
                    cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new IvParameterSpec(segmentSource.iv));
                    responseStream = new CipherInputStream(responseStream, cipher);
                }
                try (BufferedInputStream input = new BufferedInputStream(responseStream);
                     BufferedOutputStream segment = new BufferedOutputStream(new FileOutputStream(segmentFile))) {
                    byte[] buffer = new byte[BUFFER_SIZE];
                    long segmentBytes = 0;
                    long segmentTotal = response.body().contentLength();
                    int read;
                    while ((read = input.read(buffer)) != -1) {
                        waitIfPaused(operationId);
                        segment.write(buffer, 0, read);
                        segmentBytes += read;
                        progressTracker.update(segmentIndex, segmentBytes, segmentTotal, false);
                    }
                    progressTracker.update(segmentIndex, segmentBytes, segmentTotal, true);
                    return;
                }
            } catch (Exception error) {
                lastError = error;
                if (attempt < SEGMENT_RETRIES) Thread.sleep(250L * attempt);
            }
        }
        throw new IOException(
            "Failed HLS segment " + (segmentIndex + 1) + "/" + segmentCount
                + (lastError != null && lastError.getMessage() != null ? ": " + lastError.getMessage() : ""),
            lastError
        );
    }

    private byte[] loadHlsKey(String keyUrl, String referer) throws IOException {
        byte[] cached = hlsKeyCache.get(keyUrl);
        if (cached != null) return cached;
        RequestTarget source = resolveRequestTarget(keyUrl, referer);
        try (Response response = executeWithHeaderFallback(source.url, source.referer)) {
            if (!response.isSuccessful() || response.body() == null) {
                throw new IOException("Failed HLS encryption key (HTTP " + response.code() + ")");
            }
            byte[] key = response.body().bytes();
            if (key.length != 16) throw new IOException("Unsupported HLS encryption key length");
            hlsKeyCache.put(keyUrl, key);
            return key;
        }
    }

    private Playlist resolveMediaPlaylist(String url, String referer, int depth, int maxHeight, long selectedBandwidth) throws Exception {
        if (depth > 5) throw new IOException("Too many HLS playlist redirects");
        RequestTarget source = resolveRequestTarget(url, referer);
        String text;
        try (Response response = executeWithHeaderFallback(source.url, source.referer)) {
            if (!response.isSuccessful() || response.body() == null) throw new IOException("Failed HLS playlist (HTTP " + response.code() + ")");
            text = response.body().string();
        }
        String[] lines = text.split("\\r?\\n");
        String bestVariant = null;
        long bestBandwidth = -1;
        String smallestVariant = null;
        long smallestBandwidth = Long.MAX_VALUE;
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i].trim();
            if (line.startsWith("#EXT-X-STREAM-INF:")) {
                long bandwidth = parseBandwidth(line);
                int height = parseResolutionHeight(line);
                for (int j = i + 1; j < lines.length; j++) {
                    String candidate = lines[j].trim();
                    if (!candidate.isEmpty() && !candidate.startsWith("#")) {
                        String candidateUrl = absoluteUrl(source.url, candidate);
                        if (bandwidth < smallestBandwidth) {
                            smallestBandwidth = bandwidth;
                            smallestVariant = candidateUrl;
                        }
                        boolean eligible = maxHeight <= 0 || height <= 0 || height <= maxHeight;
                        if (eligible && bandwidth > bestBandwidth) {
                            bestBandwidth = bandwidth;
                            bestVariant = candidateUrl;
                        }
                        break;
                    }
                }
            }
        }
        if (bestVariant == null) {
            bestVariant = smallestVariant;
            bestBandwidth = smallestBandwidth;
        }
        if (bestVariant != null) {
            return resolveMediaPlaylist(bestVariant, source.referer, depth + 1, maxHeight, bestBandwidth);
        }

        List<SegmentSource> segments = new ArrayList<>();
        List<Double> segmentDurations = new ArrayList<>();
        double duration = 0;
        double pendingDuration = 0;
        long segmentSequence = 0;
        String keyUrl = null;
        byte[] explicitIv = null;
        for (String raw : lines) {
            String line = raw.trim();
            if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
                try {
                    segmentSequence = Long.parseLong(line.substring("#EXT-X-MEDIA-SEQUENCE:".length()).trim());
                } catch (Exception ignored) {}
            } else if (line.startsWith("#EXT-X-KEY:")) {
                String method = attributeValue(line, "METHOD");
                if ("NONE".equalsIgnoreCase(method)) {
                    keyUrl = null;
                    explicitIv = null;
                } else if ("AES-128".equalsIgnoreCase(method)) {
                    String uri = attributeValue(line, "URI");
                    if (uri == null || uri.isEmpty()) throw new IOException("HLS encryption key URL is missing");
                    keyUrl = absoluteUrl(source.url, uri);
                    String iv = attributeValue(line, "IV");
                    explicitIv = iv == null || iv.isEmpty() ? null : parseHlsIv(iv);
                } else {
                    throw new IOException("Unsupported HLS encryption method: " + method);
                }
            } else if (line.startsWith("#EXTINF:")) {
                try { pendingDuration = Double.parseDouble(line.substring(8).split(",")[0]); } catch (Exception ignored) {
                    pendingDuration = 0;
                }
            } else if (!line.isEmpty() && !line.startsWith("#")) {
                byte[] iv = keyUrl == null ? null : (explicitIv != null ? explicitIv.clone() : sequenceIv(segmentSequence));
                segments.add(new SegmentSource(absoluteUrl(source.url, line), keyUrl, iv));
                segmentDurations.add(pendingDuration);
                duration += pendingDuration;
                pendingDuration = 0;
                segmentSequence++;
            }
        }
        if (segments.isEmpty()) throw new IOException("No HLS video segments found");
        long estimatedBytes = selectedBandwidth > 0 && duration > 0
            ? (long) Math.ceil((selectedBandwidth * duration) / 8d)
            : 0;
        return new Playlist(segments, segmentDurations, duration, source.referer, estimatedBytes);
    }

    private static String attributeValue(String line, String name) {
        java.util.regex.Matcher matcher = java.util.regex.Pattern
            .compile("(?:^|,)" + java.util.regex.Pattern.quote(name) + "=(?:\\\"([^\\\"]*)\\\"|([^,]*))", java.util.regex.Pattern.CASE_INSENSITIVE)
            .matcher(line.substring(line.indexOf(':') + 1));
        if (!matcher.find()) return null;
        return matcher.group(1) != null ? matcher.group(1).trim() : matcher.group(2).trim();
    }

    private static byte[] parseHlsIv(String value) throws IOException {
        String hex = value.trim().replaceFirst("(?i)^0x", "");
        if (hex.length() > 32) throw new IOException("Invalid HLS encryption IV");
        hex = String.format("%32s", hex).replace(' ', '0');
        byte[] iv = new byte[16];
        try {
            for (int index = 0; index < iv.length; index++) {
                iv[index] = (byte) Integer.parseInt(hex.substring(index * 2, index * 2 + 2), 16);
            }
            return iv;
        } catch (NumberFormatException error) {
            throw new IOException("Invalid HLS encryption IV", error);
        }
    }

    private static byte[] sequenceIv(long sequence) {
        byte[] iv = new byte[16];
        for (int index = 15; index >= 8; index--) {
            iv[index] = (byte) (sequence & 0xff);
            sequence >>>= 8;
        }
        return iv;
    }

    private DownloadStats copy(String operationId, BufferedInputStream input, BufferedOutputStream output, long total, int start, int span) throws Exception {
        byte[] buffer = new byte[BUFFER_SIZE];
        long written = 0;
        int lastProgress = -1;
        int read;
        while ((read = input.read(buffer)) != -1) {
            waitIfPaused(operationId);
            output.write(buffer, 0, read);
            written += read;
            int progress = total > 0 ? start + (int) Math.min(span - 1, (written * span) / total) : start;
            // Manga reports completed pages in JS. Video needs at most one event per percent.
            if (progress != lastProgress && !operationId.startsWith("manga:")) {
                emitProgress(operationId, progress, written, total > 0 ? total : written);
                lastProgress = progress;
            }
        }
        return new DownloadStats(written, 0);
    }

    private void waitIfPaused(String operationId) throws InterruptedException, IOException {
        while (Boolean.TRUE.equals(pausedOperations.get(operationId))) Thread.sleep(150);
        checkCancelled(operationId);
    }

    private void emitProgress(String operationId, int progress, long received, long total) {
        JSObject event = new JSObject();
        event.put("operationId", operationId);
        event.put("progress", progress);
        event.put("receivedBytes", received);
        event.put("totalBytes", total);
        notifyListeners("progress", event);
    }

    private Response executeWithHeaderFallback(String url, String referer) throws IOException {
        Response first = client.newCall(request(url, referer, true).build()).execute();
        if (first.isSuccessful() || (first.code() != 403 && first.code() != 401)) {
            return first;
        }
        first.close();

        // Retry without Origin header (some CDNs reject Origin on HLS playlists/segments)
        if (referer != null && !referer.isEmpty()) {
            Response second = client.newCall(request(url, referer, false).build()).execute();
            if (second.isSuccessful() || (second.code() != 403 && second.code() != 401)) {
                return second;
            }
            second.close();
        }

        // Final retry with no Referer/Origin
        return client.newCall(request(url, null, false).build()).execute();
    }

    private Request.Builder request(String url, String referer, boolean includeOrigin) {
        Request.Builder builder = new Request.Builder().url(url)
            .header("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124 Mobile Safari/537.36")
            .header("Accept", "*/*");
        if (referer != null && !referer.isEmpty()) {
            builder.header("Referer", referer);
            if (includeOrigin) {
                try {
                    URL refUrl = new URL(referer);
                    builder.header("Origin", refUrl.getProtocol() + "://" + refUrl.getAuthority());
                } catch (Exception ignored) {}
            }
        }
        return builder;
    }

    private RequestTarget resolveRequestTarget(String url, String fallbackReferer) {
        try {
            Uri parsed = Uri.parse(url);
            boolean localProxy = "127.0.0.1".equals(parsed.getHost()) && "/proxy".equals(parsed.getPath());
            if (localProxy) {
                String upstreamUrl = parsed.getQueryParameter("url");
                String embeddedReferer = parsed.getQueryParameter("referer");
                if (upstreamUrl != null && !upstreamUrl.isEmpty()) {
                    return new RequestTarget(
                        upstreamUrl,
                        embeddedReferer != null && !embeddedReferer.isEmpty() ? embeddedReferer : fallbackReferer
                    );
                }
            }
        } catch (Exception ignored) {}
        return new RequestTarget(url, fallbackReferer);
    }

    // Keep one atomic metadata file per completed download, independent of WebView storage.
    private final ExecutorService catalogWorker = Executors.newSingleThreadExecutor();

    private String catalogToken(String id) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(id.getBytes(StandardCharsets.UTF_8));
        StringBuilder token = new StringBuilder();
        for (byte b : digest) token.append(Integer.toHexString((b & 255) + 256).substring(1));
        return token.toString();
    }

    private boolean validMedia(String path, String category) throws IOException {
        File root = new File(getDownloadRoot(), category).getCanonicalFile();
        File file = new File(path).getCanonicalFile();
        return file.getPath().startsWith(root.getPath() + File.separator) && file.isFile() && file.length() > 0;
    }

    private boolean completeRecord(JSONObject record, boolean anime) throws Exception {
        if (anime) {
            String path = record.optString("filePath");
            return validMedia(path, "Anime") && new File(path).length() == record.optLong("fileSize", new File(path).length());
        }
        JSONArray pages = record.optJSONArray("pages");
        if (pages == null || pages.length() == 0 || pages.length() != record.optInt("totalPages")) return false;
        for (int i = 0; i < pages.length(); i++) {
            if (!validMedia(pages.getJSONObject(i).optString("filePath"), "Manga")) return false;
        }
        return true;
    }

    @PluginMethod
    public void catalog(PluginCall call) {
        catalogWorker.execute(() -> {
            try {
                String store = call.getString("store", "");
                if (!store.equals("episodes") && !store.equals("chapters")) throw new IOException("Invalid store");
                File dir = new File(getContext().getNoBackupFilesDir(), "download-index/" + store);
                if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("Cannot open download index");
                String action = call.getString("action", "");
                JSObject result = new JSObject();
                if ("compare".equals(action)) {
                    Set<String> missing = new HashSet<>();
                    String[] files = dir.list();
                    if (files == null) throw new IOException("Cannot list download index");
                    for (String file : files) if (file.matches("[0-9a-f]{64}")) missing.add(file);
                    JSArray ids = call.getArray("ids");
                    JSArray unsaved = new JSArray();
                    for (int i = 0; i < ids.length(); i++) {
                        String id = ids.getString(i);
                        if (!missing.remove(catalogToken(id))) unsaved.put(id);
                    }
                    result.put("restore", new JSONArray(missing));
                    result.put("backup", unsaved);
                } else if ("read".equals(action)) {
                    String token = call.getString("token", "");
                    if (!token.matches("[0-9a-f]{64}")) throw new IOException("Invalid download token");
                    AtomicFile file = new AtomicFile(new File(dir, token));
                    JSONObject record = new JSONObject(new String(file.readFully(), StandardCharsets.UTF_8));
                    if (token.equals(catalogToken(record.getString("id"))) && completeRecord(record, store.equals("episodes"))) {
                        result.put("record", record);
                    }
                } else {
                    String id = call.getString("id", "");
                    if (id.isEmpty()) throw new IOException("Missing download ID");
                    AtomicFile file = new AtomicFile(new File(dir, catalogToken(id)));
                    if ("delete".equals(action)) {
                        file.delete();
                    } else if ("save".equals(action)) {
                        JSObject record = call.getObject("record");
                        if (!id.equals(record.getString("id")) || !completeRecord(record, store.equals("episodes"))) {
                            throw new IOException("Incomplete download");
                        }
                        FileOutputStream output = file.startWrite();
                        try {
                            output.write(record.toString().getBytes(StandardCharsets.UTF_8));
                            file.finishWrite(output);
                        } catch (Exception error) {
                            file.failWrite(output);
                            throw error;
                        }
                    } else throw new IOException("Unknown catalog operation");
                }
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Download index failed", error);
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        catalogWorker.shutdown();
        updateWorker.shutdownNow();
        super.handleOnDestroy();
    }

    private File getDownloadRoot() {
        File external = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        File base = external != null ? external : getContext().getFilesDir();
        return new File(base, "Yorumi");
    }

    private File resolveTarget(String relativePath) throws IOException {
        File root = getDownloadRoot().getCanonicalFile();
        File target = new File(root, sanitizeRelativePath(relativePath)).getCanonicalFile();
        if (!target.getPath().startsWith(root.getPath() + File.separator)) throw new IOException("Invalid download path");
        return target;
    }

    private static String sanitizeRelativePath(String path) {
        String[] pieces = path.replace('\\', '/').split("/");
        StringBuilder safe = new StringBuilder();
        for (String piece : pieces) {
            String cleaned = piece.replaceAll("[\\p{Cntrl}<>:\"|?*]", "_").replace("..", "_").trim();
            if (cleaned.isEmpty()) continue;
            if (safe.length() > 0) safe.append(File.separator);
            safe.append(cleaned.length() > 100 ? cleaned.substring(0, 100) : cleaned);
        }
        return safe.toString();
    }

    private static String absoluteUrl(String base, String value) throws Exception { return new URL(new URL(base), value).toString(); }
    private static long parseBandwidth(String line) {
        try {
            String value = line.replaceAll(".*BANDWIDTH=(\\d+).*", "$1");
            return Long.parseLong(value);
        } catch (Exception ignored) { return 0; }
    }
    private static int parseResolutionHeight(String line) {
        try {
            String value = line.replaceAll(".*RESOLUTION=\\d+x(\\d+).*", "$1");
            return Integer.parseInt(value);
        } catch (Exception ignored) { return 0; }
    }
    private static void deleteRecursively(File file) {
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) for (File child : children) deleteRecursively(child);
        }
        file.delete();
    }

    private static final class DownloadStats {
        final long bytes; final double duration; final List<SegmentRange> segments;
        DownloadStats(long bytes, double duration) { this(bytes, duration, new ArrayList<>()); }
        DownloadStats(long bytes, double duration, List<SegmentRange> segments) {
            this.bytes = bytes; this.duration = duration; this.segments = segments;
        }
    }
    private static final class Playlist {
        final List<SegmentSource> segments; final List<Double> segmentDurations; final double duration; final String referer;
        final long estimatedBytes;
        Playlist(List<SegmentSource> segments, List<Double> segmentDurations, double duration, String referer, long estimatedBytes) {
            this.segments = segments; this.segmentDurations = segmentDurations; this.duration = duration;
            this.referer = referer; this.estimatedBytes = estimatedBytes;
        }
    }
    private static final class SegmentSource {
        final String url; final String keyUrl; final byte[] iv;
        SegmentSource(String url, String keyUrl, byte[] iv) {
            this.url = url; this.keyUrl = keyUrl; this.iv = iv;
        }
    }
    private static final class SegmentRange {
        final long offset; final long size; final double duration;
        SegmentRange(long offset, long size, double duration) {
            this.offset = offset; this.size = size; this.duration = duration;
        }
    }
    private static final class RequestTarget {
        final String url; final String referer;
        RequestTarget(String url, String referer) { this.url = url; this.referer = referer; }
    }
    private final class HlsProgressTracker {
        private final String operationId;
        private final long[] received;
        private final long[] totals;
        private final boolean[] complete;
        private int lastProgress;

        HlsProgressTracker(String operationId, int segmentCount) {
            this.operationId = operationId;
            this.received = new long[segmentCount];
            this.totals = new long[segmentCount];
            this.complete = new boolean[segmentCount];
        }

        synchronized void update(int index, long bytes, long total, boolean finished) {
            received[index] = bytes;
            totals[index] = total;
            complete[index] = finished;

            double segmentUnits = 0;
            long receivedBytes = 0;
            for (int i = 0; i < received.length; i++) {
                receivedBytes += received[i];
                if (complete[i]) {
                    segmentUnits += 1;
                } else if (totals[i] > 0) {
                    segmentUnits += Math.min(1d, (double) received[i] / totals[i]);
                }
            }
            int progress = Math.min(99, (int) Math.floor((segmentUnits * 100d) / received.length));
            if (progress <= lastProgress) return;
            lastProgress = progress;
            long estimatedTotal = progress > 0 ? Math.max(receivedBytes, (receivedBytes * 100L) / progress) : receivedBytes;
            emitProgress(operationId, progress, receivedBytes, estimatedTotal);
        }
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        String rawUrl = call.getString("url", "").trim();
        boolean allowed =
            rawUrl.startsWith("https://github.com/davenarchives/Yorumi/") ||
            rawUrl.startsWith("https://objects.githubusercontent.com/") ||
            rawUrl.startsWith("https://release-assets.githubusercontent.com/");
        if (!allowed) {
            call.reject("Untrusted update download URL");
            return;
        }

        // On Android 8+, ensure the app is permitted to launch package installs
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !getContext().getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent permIntent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName())
                );
                permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(permIntent);
            } catch (Exception ignored) {}
            call.reject("Allow \"Install unknown apps\" for Yorumi, then tap Download again.");
            return;
        }

        updateWorker.execute(() -> {
            PackageInstaller installer = getContext().getPackageManager().getPackageInstaller();
            int sessionId = -1;
            try {
                Request request = new Request.Builder().url(rawUrl)
                    .header("User-Agent", "Yorumi-Android-Updater/1.0").build();
                try (Response response = client.newCall(request).execute()) {
                    if (!response.isSuccessful() || response.body() == null) {
                        throw new IOException("Update server returned HTTP " + response.code());
                    }
                    ResponseBody body = response.body();
                    long total = body.contentLength();
                    PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                        PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                    params.setAppPackageName(getContext().getPackageName());
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
                    }
                    if (total > 0) params.setSize(total);
                    long expectedSize = total > 0 ? total : -1L;
                    sessionId = installer.createSession(params);
                    try (PackageInstaller.Session session = installer.openSession(sessionId)) {
                        long downloaded = 0;
                        int lastPercent = -1;
                        try (InputStream in = body.byteStream();
                             OutputStream out = session.openWrite("base.apk", 0, expectedSize)) {
                            byte[] buf = new byte[BUFFER_SIZE];
                            int read;
                            while ((read = in.read(buf)) != -1) {
                                out.write(buf, 0, read);
                                downloaded += read;
                                int pct = total > 0 ? (int) Math.min(99L, downloaded * 100L / total) : 0;
                                if (pct != lastPercent) {
                                    lastPercent = pct;
                                    JSObject evt = new JSObject();
                                    evt.put("percent", pct);
                                    evt.put("downloaded", downloaded);
                                    evt.put("total", total);
                                    notifyListeners("updateDownloadProgress", evt);
                                }
                            }
                            if (downloaded == 0 || (total > 0 && downloaded != total)) {
                                throw new IOException("Incomplete APK. Please retry.");
                            }
                            session.fsync(out);
                        }
                        JSObject ready = new JSObject();
                        ready.put("percent", 100);
                        notifyListeners("updateDownloadProgress", ready);
                        commitUpdate(call, session, sessionId);
                    }
                }
            } catch (Exception e) {
                if (sessionId >= 0) {
                    try { installer.abandonSession(sessionId); } catch (RuntimeException ignored) {}
                }
                call.reject("Could not prepare update: " + e.getMessage());
            }
        });
    }

    private final ExecutorService updateWorker = Executors.newSingleThreadExecutor();

    // Android reads its own staged APK. No file manager or temporary URI grant is required.
    private void commitUpdate(PluginCall call, PackageInstaller.Session session, int id) {
        Context context = getContext().getApplicationContext();
        String action = context.getPackageName() + ".INSTALL_UPDATE." + id;
        Handler main = new Handler(Looper.getMainLooper());
        class InstallResult extends BroadcastReceiver implements Runnable {
            boolean finished;

            void close() {
                finished = true;
                main.removeCallbacks(this);
                context.unregisterReceiver(this);
            }

            @Override public void run() {
                if (finished) return;
                close();
                UpdateInstalledReceiver.clear(context);
                call.reject("Android did not open the installer. Please tap Download & Install again.");
            }

            @Override public void onReceive(Context ctx, Intent result) {
                if (finished || result.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != id) return;
                close();
                int status = result.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    Intent confirm = result.getParcelableExtra(Intent.EXTRA_INTENT);
                    Activity activity = getActivity();
                    if (confirm == null || activity == null || activity.isFinishing() || activity.isDestroyed()) {
                        UpdateInstalledReceiver.clear(context);
                        call.reject("Keep Yorumi open and retry to confirm the update.");
                        return;
                    }
                    try {
                        UpdateInstalledReceiver.expectUpdate(context);
                        activity.startActivity(confirm);
                    } catch (RuntimeException e) {
                        UpdateInstalledReceiver.clear(context);
                        call.reject("Could not open the Android installer. Please try again.");
                        return;
                    }
                } else if (status != PackageInstaller.STATUS_SUCCESS) {
                    UpdateInstalledReceiver.clear(context);
                    call.reject("Android rejected the update: " + result.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
                    return;
                }
                JSObject response = new JSObject();
                response.put("installed", status == PackageInstaller.STATUS_SUCCESS);
                call.resolve(response);
            }
        }
        InstallResult receiver = new InstallResult();
        // The OS fills the status and confirmation intent into this package-scoped callback.
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
        PendingIntent callback = PendingIntent.getBroadcast(context, id,
            new Intent(action).setPackage(context.getPackageName()), flags);
        ContextCompat.registerReceiver(context, receiver, new IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED);
        main.postDelayed(receiver, 30_000);
        // Persist the reopen marker synchronously before committing so silent Android 12+
        // self-updates reliably restart Yorumi when MY_PACKAGE_REPLACED fires.
        UpdateInstalledReceiver.expectUpdate(context);
        try {
            session.commit(callback.getIntentSender());
        } catch (RuntimeException error) {
            UpdateInstalledReceiver.clear(context);
            receiver.close();
            throw error;
        }
    }
}
