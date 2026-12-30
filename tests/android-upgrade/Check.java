package com.yorumi.upgradecheck;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import java.io.File;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

// Dedicated emulator only. This test APK must never be bundled with the app.
public final class Check extends Instrumentation {
    private String mode;
    private Activity activity;

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        mode = args.getString("mode", "verify");
        start();
    }

    private WebView find(View node) {
        if (node instanceof WebView) return (WebView) node;
        if (node instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) node;
            for (int i = 0; i < group.getChildCount(); i++) {
                WebView found = find(group.getChildAt(i));
                if (found != null) return found;
            }
        }
        return null;
    }

    private String eval(String js) throws Exception {
        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        runOnMainSync(() -> {
            WebView view = find(activity.getWindow().getDecorView());
            if (view == null) { latch.countDown(); return; }
            view.evaluateJavascript(js, value -> { result.set(value); latch.countDown(); });
        });
        if (!latch.await(45, TimeUnit.SECONDS)) throw new Exception("WebView not responding");
        return result.get();
    }

    private byte[] asset(String name) throws Exception {
        try (java.io.InputStream input = getContext().getAssets().open(name)) {
            java.io.ByteArrayOutputStream buffer = new java.io.ByteArrayOutputStream();
            byte[] block = new byte[8192];
            int n;
            while ((n = input.read(block)) >= 0) buffer.write(block, 0, n);
            return buffer.toByteArray();
        }
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        try {
            if (!(Build.HARDWARE.startsWith("ranchu") || Build.HARDWARE.startsWith("goldfish")))
                throw new Exception("Requires a disposable emulator");
            boolean seed = mode.equals("seed");
            String version = getTargetContext().getPackageManager().getPackageInfo("com.yorumi.app", 0).versionName;
            boolean baseline = seed || mode.equals("baseline");
            boolean supportedBaseline = "5.0.9".equals(version) || "5.1.0".equals(version) || "5.1.1".equals(version);
            if (baseline ? !supportedBaseline : !"5.1.2".equals(version)) {
                throw new Exception("Unexpected version " + version);
            }
            File root = new File(getTargetContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "Yorumi");
            for (String name : new String[]{"Anime/upgrade/1.mp4","Manga/upgrade/c1/001.png","LightNovels/upgrade/1.html"}) {
                File file = new File(root, name);
                byte[] bytes = asset(name);
                if (seed) {
                    file.getParentFile().mkdirs();
                    if (!file.createNewFile()) throw new Exception("Use a fresh emulator");
                    Files.write(file.toPath(), bytes);
                }
                if (!Arrays.equals(bytes, Files.readAllBytes(file.toPath()))) throw new Exception("File changed: " + name);
            }
            Intent intent = new Intent().setClassName("com.yorumi.app", "com.yorumi.app.MainActivity");
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity = startActivitySync(intent);
            long started = SystemClock.elapsedRealtime();
            long end = started + 90000;
            String ready = "false";
            while (SystemClock.elapsedRealtime() < end) {
                ready = eval("!!document.querySelector('#root > *') && !document.body.innerText.includes('Could not copy')");
                if ("true".equals(ready)) break;
                Thread.sleep(400);
            }
            if (!"true".equals(ready)) throw new Exception("App not ready: " + eval("[location.origin,document.body.innerText.slice(0,100),localStorage.yorumi_tauri_import_v1,localStorage.length,performance.getEntriesByType('resource').slice(-3).map(r=>r.name)]"));
            result.putLong("readyMs", SystemClock.elapsedRealtime() - started);
            Thread.sleep(1500);
            String js = new String(asset("fixture.js"), java.nio.charset.StandardCharsets.UTF_8);
            eval("window.qaResult=null;(" + js + ")(" + JSONObject.quote(mode) + "," +
                JSONObject.quote(root.getAbsolutePath()) + "," + JSONObject.quote(version) +
                ").then(x=>window.qaResult=x,e=>window.qaResult='FAIL '+e.message)");
            String response = "null";
            for (int i = 0; i < 90 && "null".equals(response); i++) {
                Thread.sleep(400);
                response = eval("window.qaResult");
            }
            result.putString("checks", response);
            if (response == null || !response.startsWith("\"PASS ")) throw new Exception("Web checks failed");
            result.putString("version", version);
            result.putString("files", "3 exact matches");
            // Let WebView persist localStorage before the harness force-stops the seed process.
            if (seed) Thread.sleep(8000);
            finish(Activity.RESULT_OK, result);
        } catch (Throwable error) {
            result.putString("failure", error.toString());
            finish(Activity.RESULT_CANCELED, result);
        }
    }
}
