package com.wails.app;

import android.util.Log;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import com.wails.app.BuildConfig;

/**
 * WailsJSBridge provides the JavaScript interface that allows the web frontend
 * to communicate with the Go backend. This is exposed to JavaScript as the
 * `window.wails` object.
 *
 * Similar to iOS's WKScriptMessageHandler but using Android's addJavascriptInterface.
 */
public class WailsJSBridge {
    private static final String TAG = "WailsJSBridge";
    private static final boolean DEBUG = BuildConfig.DEBUG;
    // 一次回调允许携带的最大字符数（4 Mi 字符 ≈ 8 MB UTF-16）。
    // Android 端回传只有 evaluateJavascript(字符串) 一条通道，且要先做全量转义，
    // 超过这个量级就该让调用方失败，而不是把 256 MB 的进程堆榨干。见 sendCallback。
    private static final int MAX_CALLBACK_CHARS = 4 << 20;
    // Pooled threads avoid unbounded thread creation under high call volume.
    private static final ExecutorService executor = Executors.newCachedThreadPool();

    private final WailsBridge bridge;
    private final WebView webView;

    public WailsJSBridge(WailsBridge bridge, WebView webView) {
        this.bridge = bridge;
        this.webView = webView;
    }

    /**
     * Send a message to Go and return the response synchronously.
     * Called from JavaScript: wails.invoke(message)
     *
     * @param message The message to send (JSON string)
     * @return The response from Go (JSON string)
     */
    @JavascriptInterface
    public String invoke(String message) {
        if (DEBUG) Log.d(TAG, "Invoke called: " + truncate(message, 2048));
        return bridge.handleMessage(message);
    }

    /**
     * Send a message to Go asynchronously.
     * The response will be sent back via a callback.
     * Called from JavaScript: wails.invokeAsync(callbackId, message)
     *
     * @param callbackId The callback ID to use for the response
     * @param message The message to send (JSON string)
     */
    @JavascriptInterface
    public void invokeAsync(final String callbackId, final String payload) {
        if (DEBUG) Log.d(TAG, "InvokeAsync called: " + truncate(payload, 2048));

        // Handle off the JS thread so we don't block the WebView.
        executor.execute(() -> {
            try {
                String response = bridge.handleRuntimeCall(payload);
                sendCallback(callbackId, response, null);
            } catch (Exception e) {
                Log.e(TAG, "Error in async invoke", e);
                sendCallback(callbackId, null, e.getMessage());
            }
        });
    }

    /**
     * Log a message from JavaScript to Android's logcat
     * Called from JavaScript: wails.log(level, message)
     *
     * @param level The log level (debug, info, warn, error)
     * @param message The message to log
     */
    @JavascriptInterface
    public void log(String level, String message) {
        switch (level.toLowerCase()) {
            case "debug":
                Log.d(TAG + "/JS", message);
                break;
            case "info":
                Log.i(TAG + "/JS", message);
                break;
            case "warn":
                Log.w(TAG + "/JS", message);
                break;
            case "error":
                Log.e(TAG + "/JS", message);
                break;
            default:
                Log.v(TAG + "/JS", message);
                break;
        }
    }

    /**
     * Get the platform name
     * Called from JavaScript: wails.platform()
     *
     * @return "android"
     */
    @JavascriptInterface
    public String platform() {
        return "android";
    }

    /**
     * Check if we're running in debug mode
     * Called from JavaScript: wails.isDebug()
     *
     * @return true if debug build, false otherwise
     */
    @JavascriptInterface
    public boolean isDebug() {
        return BuildConfig.DEBUG;
    }

    /**
     * Send a callback response to JavaScript
     */
    private void sendCallback(String callbackId, String result, String error) {
        // 护栏：一次回调的响应体上限。
        //
        // Android 端唯一的回传通道是 evaluateJavascript(字符串)，字符串还要先过
        // escapeJsString 做一遍全量转义。26 MB 的响应就在这一步直接 OOM
        // （Failed to allocate a110180744 byte with 94MB until OOM，堆上限 256 MB）。
        // 超过上限就不再转义，直接把错误回给 JS 走 reject 分支——代价是这一次调用
        // 失败，好过整个进程被杀。
        if (error == null && result != null && result.length() > MAX_CALLBACK_CHARS) {
            final int size = result.length();
            Log.e(TAG, "Callback response too large: " + size + " chars (limit "
                    + MAX_CALLBACK_CHARS + ", callback " + truncate(callbackId, 64) + ")");
            result = null;
            error = "response_too_large:" + size;
        }
        final String js;
        if (error != null) {
            js = String.format(
                    "window._wailsAndroidCallback && window._wailsAndroidCallback('%s', null, '%s');",
                    escapeJsString(callbackId),
                    escapeJsString(error)
            );
        } else {
            js = String.format(
                    "window._wailsAndroidCallback && window._wailsAndroidCallback('%s', '%s', null);",
                    escapeJsString(callbackId),
                    escapeJsString(result != null ? result : "")
            );
        }

        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    /**
     * Escape a string for embedding inside a single-quoted JS string literal.
     *
     * 单遍扫描：命中需要转义的字符才建缓冲，并把原串前半段一次性拷进去。
     * 原先是 6 次链式 String.replace(CharSequence, CharSequence)，每个命中的 pass
     * 都要把整串重建一遍，大响应会被放大成数倍内存，扩容器一翻倍就是
     * Failed to allocate 110180744 byte。这里每个字符只读一次、只写一次。
     *
     * U+2028 / U+2029 用数值比较，避免 Java 词法器把源码里的转义提前解释成换行。
     */
    static String escapeJsString(String str) {
        if (str == null || str.isEmpty()) return "";
        final int length = str.length();
        StringBuilder out = null;
        for (int i = 0; i < length; i++) {
            final char c = str.charAt(i);
            String replacement;
            switch (c) {
                case '\\':
                    replacement = "\\\\";
                    break;
                case '\'':
                    replacement = "\\'";
                    break;
                case '\n':
                    replacement = "\\n";
                    break;
                case '\r':
                    replacement = "\\r";
                    break;
                default:
                    if (c == 0x2028) {
                        replacement = "\\u2028";
                    } else if (c == 0x2029) {
                        replacement = "\\u2029";
                    } else {
                        replacement = null;
                    }
                    break;
            }
            if (replacement == null) {
                if (out != null) out.append(c);
                continue;
            }
            if (out == null) {
                // 首次命中才建缓冲：没有引号/反斜杠的普通 JSON 整串原样返回。
                out = new StringBuilder(length + 16);
                out.append(str, 0, i);
            }
            out.append(replacement);
        }
        return out == null ? str : out.toString();
    }

    /** 日志只留头部，避免把整包请求/响应复制进 logcat。 */
    static String truncate(String value, int limit) {
        if (value == null) return "null";
        if (value.length() <= limit) return value;
        return value.substring(0, limit) + "...(" + value.length() + " chars)";
    }
}
