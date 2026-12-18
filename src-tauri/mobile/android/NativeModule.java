package com.yorumi.app;

import android.app.Activity;
import android.net.Uri;
import androidx.webkit.JavaScriptReplyProxy;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.File;

// Only reachable through MainActivity's origin-restricted, main-frame channel.
abstract class NativeModule {
    private Activity activity;
    private JavaScriptReplyProxy channel;
    void attach(Activity host) { activity = host; load(); }
    void connect(JavaScriptReplyProxy sender) { channel = sender; }
    Activity getActivity() { return activity; }
    Activity getContext() { return activity; }
    public void load() {}
    protected void handleOnDestroy() { channel = null; }

    String localMediaUrl(File file) {
        return "http://yorumi-media.localhost/local-file?path=" + Uri.encode(file.getAbsolutePath());
    }
    void notifyListeners(String name, JSObject data, boolean... ignored) {
        activity.runOnUiThread(() -> {
            if (channel != null) channel.postMessage(new JSObject().put("event", name).put("data", data).toString());
        });
    }
    static class JSObject extends JSONObject {
        @Override public JSObject put(String key, Object value) {
            try { super.put(key, value); return this; }
            catch (JSONException e) { throw new IllegalArgumentException(e); }
        }
        @Override public JSObject put(String key, int n) { return put(key, (Object)n); }
        @Override public JSObject put(String key, long n) { return put(key, (Object)n); }
        @Override public JSObject put(String key, double n) { return put(key, (Object)n); }
        @Override public JSObject put(String key, boolean n) { return put(key, (Object)n); }
    }
    static class PluginCall {
        private final JSONObject args;
        private final int id;
        private final Activity host;
        private final JavaScriptReplyProxy reply;
        PluginCall(Activity activity, JSONObject request, JavaScriptReplyProxy reply) {
            host = activity;
            this.reply = reply;
            id = request.optInt("id");
            args = request.optJSONObject("args") == null ? new JSONObject() : request.optJSONObject("args");
        }
        String getString(String key, String fallback) { return args.optString(key, fallback); }
        int getInt(String key, int fallback) { return args.optInt(key, fallback); }
        boolean getBoolean(String key, boolean fallback) { return args.optBoolean(key, fallback); }
        JSONObject getObject(String key) { return args.optJSONObject(key); }
        JSONArray getArray(String key) { return args.optJSONArray(key); }
        void reject(String error, Exception... cause) { send("error", error == null ? "Native request failed" : error); }
        void resolve() { resolve(new JSObject()); }
        void resolve(JSONObject data) { send("data", data); }
        void send(String key, Object value) {
            String message = new JSObject().put("id", id).put(key, value).toString();
            host.runOnUiThread(() -> reply.postMessage(message));
        }
    }
}
