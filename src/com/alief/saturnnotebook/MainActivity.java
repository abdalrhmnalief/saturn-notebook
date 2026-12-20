package com.alief.saturnnotebook;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;

import org.json.JSONObject;

/**
 * Saturn Notebook — educational Jupyter notebook runner for Android.
 *
 * The whole UI + the Pyodide (CPython-in-WebAssembly) core runtime ship inside
 * the APK assets and are served to the WebView through a virtual https origin
 * (https://notebook.local/) intercepted here. Heavy scientific packages
 * (numpy, pandas, ...) are NOT bundled: when Pyodide asks for a package file
 * that is not in assets, this class downloads it once from the Pyodide CDN,
 * stores it in the app's private files dir, and serves it from there on every
 * later launch — so each library costs data exactly once.
 */
public class MainActivity extends Activity {

    private static final String TAG = "SaturnNotebook";
    private static final String HOST = "notebook.local";
    private static final String PYODIDE_VERSION = "0.29.5";
    private static final String CDN_BASE =
            "https://cdn.jsdelivr.net/pyodide/v" + PYODIDE_VERSION + "/full/";

    private static final long MAX_FILE_BYTES = 25L * 1024 * 1024;
    /** Wheels not in the Pyodide CDN (openpyxl), cached like the rest:
     *  filename -> {download URL, sha256}. */
    private static final Map<String, String[]> EXTRA_WHEELS = new HashMap<>();
    static {
        EXTRA_WHEELS.put("openpyxl-3.1.5-py2.py3-none-any.whl",
            new String[]{"https://files.pythonhosted.org/packages/c0/da/"
                + "977ded879c29cbd04de313843e76868e6e13408a94ed6b987245dc7c8506/"
                + "openpyxl-3.1.5-py2.py3-none-any.whl",
                "5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2"});
        EXTRA_WHEELS.put("et_xmlfile-2.0.0-py3-none-any.whl",
            new String[]{"https://files.pythonhosted.org/packages/c1/8b/"
                + "5fe2cc11fee489817272089c4203e679c63b570a5aaeb18d852ae3cbba6a/"
                + "et_xmlfile-2.0.0-py3-none-any.whl",
                "7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa"});
    }
    private static final int REQ_OPEN = 1001;
    private static final int REQ_SAVE = 1002;
    private static final int REQ_OPEN_DATA = 1003;
    private static final int REQ_SAVE_BINARY = 1004;

    private WebView webView;
    private String pendingSaveContent;
    private byte[] pendingSaveBytes;

    // Cold-start file open: page not ready yet, hold the notebook here.
    private volatile boolean pageReady = false;
    private volatile String pendingOpenB64;
    private volatile String pendingOpenName;

    // Native input() bridge: the worker makes a synchronous XHR to
    // /__input, which blocks here on a latch until the user answers
    // the inline input box in the UI. Needed because Android WebView
    // does not provide SharedArrayBuffer even with COOP/COEP.
    private static class InputWaiter {
        final CountDownLatch latch = new CountDownLatch(1);
        volatile String value;
        volatile boolean cancelled;
    }
    private final ConcurrentHashMap<String, InputWaiter> pendingInputs =
            new ConcurrentHashMap<>();

    private void cancelAllInputsInternal() {
        for (InputWaiter w : pendingInputs.values()) {
            w.cancelled = true;
            w.latch.countDown();
        }
    }

    @Override
    protected void onDestroy() {
        cancelAllInputsInternal();
        super.onDestroy();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        cleanStaleTmpFiles();
        // Web contents debugging only in debuggable (debug) builds —
        // never in the release APK the user installs.
        boolean debuggable = (getApplicationInfo().flags
                & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debuggable);
        migratePkgCache();
        createWebView();
        handleIncomingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    /**
     * Opens a .ipynb arriving via ACTION_VIEW ("Open with") or
     * ACTION_SEND (Share). Reads the bytes immediately on a background
     * thread, before the temporary URI read grant expires; delivers to
     * the page now if ready, or holds them for notifyReady().
     */
    /** Read at most MAX_FILE_BYTES; returns null if the file is bigger. */
    private byte[] readCapped(InputStream in) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[64 * 1024];
        long total = 0;
        int n;
        while ((n = in.read(buf)) != -1) {
            total += n;
            if (total > MAX_FILE_BYTES) return null;
            bos.write(buf, 0, n);
        }
        return bos.toByteArray();
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;
        Uri uri = null;
        String action = intent.getAction();
        if (Intent.ACTION_VIEW.equals(action)) {
            uri = intent.getData();
        } else if (Intent.ACTION_SEND.equals(action)) {
            uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        }
        if (uri == null) return;
        final Uri fileUri = uri;
        new Thread(() -> {
            try (InputStream in =
                         getContentResolver().openInputStream(fileUri)) {
                if (in == null) return;
                byte[] data = readCapped(in);
                if (data == null) {
                    callJs("window.__onFileTooBig && window.__onFileTooBig()");
                    return;
                }
                String b64 = Base64.encodeToString(data, Base64.NO_WRAP);
                String name = displayName(fileUri);
                if (pageReady) {
                    callJs("window.__onNotebookOpened('" + b64 + "',"
                            + jsString(name) + ")");
                } else {
                    pendingOpenB64 = b64;
                    pendingOpenName = name;
                }
            } catch (Exception e) {
                Log.e(TAG, "incoming notebook open failed", e);
                if (pageReady) callJs("window.__onNotebookOpened(null,null)");
            }
        }).start();
    }

    private void createWebView() {
        pageReady = false;
        webView = new WebView(this);
        setContentView(webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);          // autosave + theme persistence
        s.setDatabaseEnabled(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setTextZoom(100);

        webView.setWebViewClient(new NotebookClient());
        webView.setWebChromeClient(new NotebookChrome());
        webView.addJavascriptInterface(new Bridge(), "AndroidBridge");

        webView.loadUrl("https://" + HOST + "/index.html");
    }

    @Override
    public void onBackPressed() {
        if (webView == null || isFinishing() || isDestroyed()) {
            super.onBackPressed();
            return;
        }
        // Let the page close any open modal first; if it returns false, exit.
        webView.evaluateJavascript(
                "(window.__onBackPressed && window.__onBackPressed()) ? 'handled' : 'exit'",
                value -> {
                    if (value == null || value.contains("exit")) {
                        finish();
                    }
                });
    }

    // ------------------------------------------------------------------ client

    private class NotebookClient extends WebViewClient {

        @Override
        public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            // Diagnostic (logcat): confirms COOP/COEP took effect.
            view.evaluateJavascript(
                    "String(window.crossOriginIsolated) + '/' + "
                    + "typeof SharedArrayBuffer",
                    v -> Log.i(TAG, "crossOriginIsolated/SharedArrayBuffer: " + v));
        }

        @Override
        public boolean onRenderProcessGone(WebView view,
                                           RenderProcessGoneDetail detail) {
            // Android killed the renderer (usually OOM). Rebuild the
            // WebView and reload; the page autosave restores the notebook.
            Log.e(TAG, "render process gone, didCrash="
                    + detail.didCrash() + " — recreating WebView");
            cancelAllInputsInternal();
            try {
                if (webView != null) {
                    webView.stopLoading();
                    webView.removeJavascriptInterface("AndroidBridge");
                    android.view.ViewGroup parent =
                            (android.view.ViewGroup) webView.getParent();
                    if (parent != null) parent.removeView(webView);
                    webView.destroy();
                    webView = null;
                }
            } catch (Exception ignored) { }
            createWebView();
            return true;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (HOST.equals(uri.getHost())) return false;
            // External links open in the real browser — http/https only.
            // Any other scheme (intent:, file:, content:, ...) is refused.
            String scheme = uri.getScheme();
            if ("http".equalsIgnoreCase(scheme)
                    || "https".equalsIgnoreCase(scheme)) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) { }
            } else {
                Log.w(TAG, "blocked external scheme: " + scheme);
            }
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!HOST.equals(uri.getHost())) return null; // let network handle it

            String path = uri.getPath();
            if ("/__input".equals(path)) {
                return handleNativeInput(uri);
            }
            if (path == null || path.equals("/")) path = "/index.html";
            String assetPath = path.substring(1);

            // 1) Bundled asset?
            try {
                InputStream in = getAssets().open(assetPath);
                return response(mimeFor(assetPath), in, !isImmutableAsset(assetPath));
            } catch (Exception notBundled) {
                // fall through
            }

            // 2) A Pyodide package file (wheel / shared lib): serve from the
            //    on-device cache, downloading it once from the CDN if needed.
            if (assetPath.startsWith("pyodide/")) {
                String fileName = assetPath.substring("pyodide/".length());
                if (isSafeFileName(fileName)) {
                    try {
                        File cached = ensureCached(fileName);
                        if (cached != null) {
                            return response(mimeFor(fileName),
                                    new FileInputStream(cached), false);
                        }
                    } catch (Exception e) {
                        Log.e(TAG, "package fetch failed: " + fileName, e);
                    }
                }
            }

            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                    securityHeaders(false),
                    new ByteArrayInputStream("not found".getBytes(StandardCharsets.UTF_8)));
        }

        private WebResourceResponse handleNativeInput(Uri uri) {
            String id = uri.getQueryParameter("id");
            String prompt = uri.getQueryParameter("prompt");
            if (id == null) id = "";
            InputWaiter waiter = new InputWaiter();
            pendingInputs.put(id, waiter);
            try {
                callJs("window.__onNativeInputRequest && "
                        + "window.__onNativeInputRequest("
                        + jsString(id) + "," + jsString(prompt) + ")");
                waiter.latch.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                waiter.cancelled = true;
            } finally {
                pendingInputs.remove(id);
            }
            String json;
            try {
                JSONObject obj = new JSONObject();
                obj.put("ok", !waiter.cancelled);
                if (!waiter.cancelled)
                    obj.put("value", waiter.value == null ? "" : waiter.value);
                json = obj.toString();
            } catch (Exception e) {
                json = "{\"ok\":false}";
            }
            Map<String, String> headers = securityHeaders(false);
            headers.put("Cache-Control", "no-store");
            return new WebResourceResponse("application/json", "utf-8",
                    200, "OK", headers,
                    new ByteArrayInputStream(
                            json.getBytes(StandardCharsets.UTF_8)));
        }

        /**
         * Only vendored libraries and Pyodide binary payloads may be
         * cached immutably. The app's own code (index.html, styles.css,
         * js/*, py-worker.js, packages.json) must revalidate, or a stale
         * copy would survive an APK update in the WebView cache.
         */
        private boolean isImmutableAsset(String assetPath) {
            if (assetPath.startsWith("vendor/")) return true;
            if (assetPath.startsWith("pyodide/")
                    && (assetPath.endsWith(".whl")
                        || assetPath.endsWith(".wasm")
                        || assetPath.endsWith(".zip"))) return true;
            return false;
        }

        private WebResourceResponse response(String mime, InputStream in, boolean noCache) {
            Map<String, String> headers = securityHeaders("text/html".equals(mime));
            headers.put("Cache-Control", noCache ? "no-cache" : "public, max-age=31536000, immutable");
            boolean isText = mime.startsWith("text/")
                    || "application/json".equals(mime)
                    || "image/svg+xml".equals(mime);
            return new WebResourceResponse(mime, isText ? "utf-8" : null,
                    200, "OK", headers, in);
        }
    }

    /**
     * Cross-origin isolation (COOP/COEP/CORP) so window.crossOriginIsolated
     * is true and SharedArrayBuffer is available for the future Web Worker
     * phase, plus a CSP on the document. Library downloads still work:
     * package files are served same-origin from the local cache, and
     * micropip's PyPI fetches are CORS-mode requests to hosts allowed in
     * connect-src (PyPI/jsDelivr send Access-Control-Allow-Origin, which
     * satisfies COEP require-corp).
     */
    private Map<String, String> securityHeaders(boolean isDocument) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cross-Origin-Opener-Policy", "same-origin");
        headers.put("Cross-Origin-Embedder-Policy", "require-corp");
        headers.put("Cross-Origin-Resource-Policy", "same-origin");
        if (isDocument) {
            headers.put("Content-Security-Policy",
                    "default-src 'self'; "
                    + "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; "
                    + "style-src 'self' 'unsafe-inline'; "
                    + "img-src 'self' data: blob:; "
                    + "font-src 'self' data:; "
                    + "worker-src 'self' blob:; "
                    + "connect-src 'self' https://pypi.org "
                    + "https://files.pythonhosted.org "
                    + "https://cdn.jsdelivr.net; "
                    + "object-src 'none'; base-uri 'self'; "
                    + "frame-src 'none'; form-action 'none'");
        }
        return headers;
    }

    private boolean isSafeFileName(String name) {
        return name != null && !name.isEmpty()
                && !name.contains("/") && !name.contains("..")
                && name.matches("[A-Za-z0-9._+\\-]+");
    }

    private File cacheDir() {
        // No-backup dir: downloaded libraries are re-downloadable and
        // must not eat the user's Google Backup quota.
        File dir = new File(getNoBackupFilesDir(), "pkgcache");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    /** One-time move of pkgcache out of the backed-up files dir. */
    private void migratePkgCache() {
        File oldDir = new File(getFilesDir(), "pkgcache");
        if (!oldDir.isDirectory()) return;
        File newDir = cacheDir();
        File[] files = oldDir.listFiles();
        if (files != null) {
            for (File f : files) {
                String name = f.getName();
                if (!f.isFile() || name.endsWith(".tmp")
                        || name.endsWith(".part")) {
                    f.delete();
                    continue;
                }
                File dest = new File(newDir, name);
                if (!dest.exists() && !f.renameTo(dest)) {
                    // Cross-filesystem fallback: copy then delete.
                    try (InputStream in = new FileInputStream(f);
                         OutputStream out = new FileOutputStream(dest)) {
                        byte[] buf = new byte[64 * 1024];
                        int n;
                        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                        f.delete();
                    } catch (Exception e) {
                        Log.e(TAG, "pkgcache migrate failed: " + name, e);
                    }
                } else {
                    f.delete();
                }
            }
        }
        oldDir.delete();
    }

    /**
     * Resolves a cache file name, rejecting path traversal: the canonical
     * path must stay directly inside the package cache directory.
     */
    private File safeCacheFile(String fileName) {
        if (!isSafeFileName(fileName)) return null;
        try {
            File dir = cacheDir().getCanonicalFile();
            File f = new File(dir, fileName).getCanonicalFile();
            if (!dir.equals(f.getParentFile())) return null;
            return f;
        } catch (Exception e) {
            return null;
        }
    }

    /** Deletes leftover partial downloads from a previous session. */
    private void cleanStaleTmpFiles() {
        File[] files = cacheDir().listFiles();
        if (files == null) return;
        for (File f : files) {
            String n = f.getName();
            if (n.endsWith(".tmp") || n.endsWith(".part")) {
                if (f.delete()) Log.i(TAG, "cleaned stale partial: " + n);
            }
        }
    }

    private Map<String, String> lockHashes;  // file_name -> sha256

    /** SHA-256 per package file, from the bundled pyodide-lock.json. */
    private synchronized Map<String, String> lockHashes() {
        if (lockHashes != null) return lockHashes;
        lockHashes = new HashMap<>();
        try (InputStream in = getAssets().open("pyodide/pyodide-lock.json")) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) bos.write(buf, 0, n);
            JSONObject packages = new JSONObject(
                    bos.toString("UTF-8")).getJSONObject("packages");
            Iterator<String> keys = packages.keys();
            while (keys.hasNext()) {
                JSONObject p = packages.getJSONObject(keys.next());
                String fileName = p.optString("file_name", "");
                String sha = p.optString("sha256", "");
                if (!fileName.isEmpty() && !sha.isEmpty())
                    lockHashes.put(fileName, sha.toLowerCase());
            }
            Log.i(TAG, "lock hashes loaded: " + lockHashes.size());
        } catch (Exception e) {
            Log.e(TAG, "could not read pyodide-lock.json", e);
        }
        return lockHashes;
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    /**
     * Returns the cached file, downloading it from the CDN first if absent.
     * Downloads land in filename.tmp, are verified (size + SHA-256 from
     * pyodide-lock.json when known), and only then atomically renamed into
     * the cache — a dropped connection can never leave a corrupt file
     * that later looks installed.
     */
    private final ConcurrentHashMap<String, Object> downloadLocks =
            new ConcurrentHashMap<>();

    private File ensureCached(String fileName) throws Exception {
        // One download per file at a time: parallel intercept requests
        // for the same wheel must not write over the same .tmp.
        Object lock = downloadLocks.computeIfAbsent(fileName, k -> new Object());
        synchronized (lock) {
            // Lock entries are kept for the process lifetime: removing
            // one here could let a third concurrent request create a
            // second lock object for the same file and race the .tmp.
            return ensureCachedLocked(fileName);
        }
    }

    private File ensureCachedLocked(String fileName) throws Exception {
        File target = safeCacheFile(fileName);
        if (target == null) return null;
        if (target.exists() && target.length() > 0) return target;

        String[] extra = EXTRA_WHEELS.get(fileName);
        URL url = new URL(extra != null ? extra[0] : CDN_BASE + fileName);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setConnectTimeout(20000);
        conn.setReadTimeout(120000);
        conn.setRequestProperty("User-Agent", "SaturnNotebook/2.6 (Android)");
        int code = conn.getResponseCode();
        if (code != 200) {
            Log.e(TAG, "CDN returned " + code + " for " + fileName);
            conn.disconnect();
            return null;
        }
        long expectedSize = conn.getContentLengthLong();
        String expectedSha = extra != null
                ? extra[1] : lockHashes().get(fileName);
        File tmp = new File(cacheDir(), fileName + ".tmp");
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        long written = 0;
        int lastPct = -1;
        try (InputStream in = conn.getInputStream();
             FileOutputStream out = new FileOutputStream(tmp)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                digest.update(buf, 0, n);
                written += n;
                if (expectedSize > 0) {
                    int pct = (int) (written * 100 / expectedSize);
                    if (pct >= lastPct + 5 || pct == 100) {
                        lastPct = pct;
                        reportDownloadProgress(fileName, pct);
                    }
                }
            }
            out.flush();
            out.getFD().sync();
        } catch (Exception e) {
            tmp.delete();  // interrupted download leaves nothing behind
            throw e;
        } finally {
            conn.disconnect();
        }
        if (expectedSize > 0 && written != expectedSize) {
            Log.e(TAG, "size mismatch for " + fileName + ": "
                    + written + " != " + expectedSize);
            tmp.delete();
            return null;
        }
        if (expectedSha != null) {
            String actualSha = toHex(digest.digest());
            if (!expectedSha.equals(actualSha)) {
                Log.e(TAG, "SHA-256 mismatch for " + fileName);
                tmp.delete();
                return null;
            }
        }
        if (!tmp.renameTo(target)) {
            // Same directory, so rename should be atomic; if the platform
            // refuses, fail rather than copy a possibly-partial file in.
            Log.e(TAG, "atomic rename failed for " + fileName);
            tmp.delete();
            return null;
        }
        reportDownloadProgress(fileName, 100);
        Log.i(TAG, "downloaded & cached " + fileName
                + " (" + target.length() + " bytes, sha256 "
                + (expectedSha != null ? "verified" : "not in lock") + ")");
        return target;
    }

    /** Real per-file download progress for the UI (hook is optional). */
    private void reportDownloadProgress(String fileName, int pct) {
        callJs("window.__onDownloadProgress && "
                + "window.__onDownloadProgress("
                + jsString(fileName) + "," + pct + ")");
    }

    private String mimeFor(String name) {
        String n = name.toLowerCase();
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".js")) return "text/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".wasm")) return "application/wasm";
        if (n.endsWith(".zip") || n.endsWith(".whl")) return "application/zip";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".mjs")) return "text/javascript";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".woff2")) return "font/woff2";
        if (n.endsWith(".woff")) return "font/woff";
        if (n.endsWith(".ttf")) return "font/ttf";
        return "application/octet-stream";
    }

    // ------------------------------------------------------------------ chrome

    private class NotebookChrome extends WebChromeClient {
        /** Python input() arrives here as a JS prompt(). */
        @Override
        public boolean onJsPrompt(WebView view, String url, String message,
                                  String defaultValue, JsPromptResult result) {
            final EditText input = new EditText(MainActivity.this);
            input.setSingleLine(false);
            new AlertDialog.Builder(MainActivity.this)
                    .setTitle("إدخال")
                    .setMessage(message == null || message.isEmpty()
                            ? "أدخل القيمة ثم اضغط «موافق»" : message)
                    .setView(input)
                    .setCancelable(false)
                    .setPositiveButton("موافق", (d, w) ->
                            result.confirm(input.getText().toString()))
                    .setNegativeButton("إلغاء", (d, w) -> result.cancel())
                    .show();
            return true;
        }

        @Override
        public boolean onConsoleMessage(android.webkit.ConsoleMessage msg) {
            Log.d(TAG, "JS: " + msg.message() + " @" + msg.lineNumber());
            return true;
        }
    }

    // ------------------------------------------------------------------ bridge

    public class Bridge {

        @JavascriptInterface
        public void openNotebook() {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                    "application/x-ipynb+json", "application/json", "text/plain", "*/*"});
            runOnUiThread(() -> startActivityForResult(intent, REQ_OPEN));
        }

        @JavascriptInterface
        public void saveNotebook(String content, String suggestedName) {
            pendingSaveContent = content;
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/json");
            intent.putExtra(Intent.EXTRA_TITLE,
                    safeSuggestedName(suggestedName, "notebook.ipynb"));
            runOnUiThread(() -> startActivityForResult(intent, REQ_SAVE));
        }

        /** JSON array of cached package file names, e.g. ["numpy-....whl"]. */
        @JavascriptInterface
        public String listCached() {
            File[] files = cacheDir().listFiles();
            StringBuilder sb = new StringBuilder("[");
            boolean first = true;
            if (files != null) {
                for (File f : files) {
                    String n = f.getName();
                    if (n.endsWith(".tmp") || n.endsWith(".part")) continue;
                    if (!first) sb.append(',');
                    first = false;
                    sb.append('"').append(f.getName()).append('"');
                }
            }
            return sb.append(']').toString();
        }

        @JavascriptInterface
        public boolean deleteCached(String fileName) {
            File f = safeCacheFile(fileName);
            if (f == null) return false;
            return !f.exists() || f.delete();
        }

        /** Pick a data file (CSV/Excel/...) to load into Python's /data. */
        @JavascriptInterface
        public void openDataFile() {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            runOnUiThread(() -> startActivityForResult(intent, REQ_OPEN_DATA));
        }

        /** Save a binary result file (e.g. a cleaned .xlsx) chosen by user. */
        @JavascriptInterface
        public void saveBinaryFile(String base64, String suggestedName, String mime) {
            if (base64 != null
                    && base64.length() > MAX_FILE_BYTES * 4 / 3 + 1024) {
                callJs("window.__onFileTooBig && window.__onFileTooBig()");
                callJs("window.__onFileExported(false)");
                return;
            }
            try {
                pendingSaveBytes = Base64.decode(base64, Base64.DEFAULT);
            } catch (Exception e) {
                pendingSaveBytes = null;
            }
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(mime == null || mime.isEmpty()
                    ? "application/octet-stream" : mime);
            intent.putExtra(Intent.EXTRA_TITLE,
                    safeSuggestedName(suggestedName, "output.xlsx"));
            runOnUiThread(() -> startActivityForResult(intent, REQ_SAVE_BINARY));
        }

        @JavascriptInterface
        public void submitInput(String id, String value) {
            InputWaiter w = pendingInputs.get(id);
            if (w != null) {
                w.value = value;
                w.latch.countDown();
            }
        }

        @JavascriptInterface
        public void cancelInput(String id) {
            InputWaiter w = pendingInputs.get(id);
            if (w != null) {
                w.cancelled = true;
                w.latch.countDown();
            }
        }

        @JavascriptInterface
        public void cancelAllInputs() {
            cancelAllInputsInternal();
        }

        /** Page finished init (autosave restored): flush pending file. */
        @JavascriptInterface
        public void notifyReady() {
            pageReady = true;
            String b64 = pendingOpenB64;
            String name = pendingOpenName;
            pendingOpenB64 = null;
            pendingOpenName = null;
            if (b64 != null) {
                callJs("window.__onNotebookOpened('" + b64 + "',"
                        + jsString(name) + ")");
            }
        }

        @JavascriptInterface
        public boolean copyToClipboard(String text) {
            try {
                android.content.ClipboardManager cm =
                        (android.content.ClipboardManager)
                                getSystemService(CLIPBOARD_SERVICE);
                if (cm == null) return false;
                runOnUiThread(() -> cm.setPrimaryClip(
                        android.content.ClipData.newPlainText(
                                "Saturn Notebook", text)));
                return true;
            } catch (Exception e) {
                Log.e(TAG, "clipboard failed", e);
                return false;
            }
        }

        @JavascriptInterface
        public void toast(String message) {
            runOnUiThread(() ->
                    Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show());
        }
    }

    // ------------------------------------------------------------- file picker

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            if (requestCode == REQ_OPEN) callJs("window.__onNotebookOpened(null,null)");
            if (requestCode == REQ_SAVE) {
                pendingSaveContent = null;
                callJs("window.__onNotebookSaved(false)");
            }
            if (requestCode == REQ_OPEN_DATA) callJs("window.__onDataFileOpened(null,null)");
            if (requestCode == REQ_SAVE_BINARY) {
                pendingSaveBytes = null;
                callJs("window.__onFileExported(false)");
            }
            return;
        }
        Uri uri = data.getData();
        if (requestCode == REQ_OPEN_DATA) {
            new Thread(() -> {
                try (InputStream in = getContentResolver().openInputStream(uri)) {
                    byte[] fileBytes = readCapped(in);
                    if (fileBytes == null) {
                        callJs("window.__onFileTooBig && window.__onFileTooBig()");
                        return;
                    }
                    String b64 = Base64.encodeToString(fileBytes, Base64.NO_WRAP);
                    callJs("window.__onDataFileOpened('" + b64 + "',"
                            + jsString(displayName(uri)) + ")");
                } catch (Exception e) {
                    Log.e(TAG, "data open failed", e);
                    callJs("window.__onDataFileOpened(null,null)");
                }
            }).start();
        } else if (requestCode == REQ_SAVE_BINARY) {
            new Thread(() -> {
                boolean ok = false;
                try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    if (out != null && pendingSaveBytes != null) {
                        out.write(pendingSaveBytes);
                        ok = true;
                    }
                } catch (Exception e) {
                    Log.e(TAG, "binary save failed", e);
                } finally {
                    pendingSaveBytes = null;
                }
                callJs("window.__onFileExported(" + ok + ")");
            }).start();
        } else if (requestCode == REQ_OPEN) {
            new Thread(() -> {
                try (InputStream in = getContentResolver().openInputStream(uri)) {
                    byte[] fileBytes = readCapped(in);
                    if (fileBytes == null) {
                        callJs("window.__onFileTooBig && window.__onFileTooBig()");
                        return;
                    }
                    String b64 = Base64.encodeToString(fileBytes, Base64.NO_WRAP);
                    String name = displayName(uri);
                    callJs("window.__onNotebookOpened('" + b64 + "',"
                            + jsString(name) + ")");
                } catch (Exception e) {
                    Log.e(TAG, "open failed", e);
                    callJs("window.__onNotebookOpened(null,null)");
                }
            }).start();
        } else if (requestCode == REQ_SAVE) {
            new Thread(() -> {
                boolean ok = false;
                try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    if (out != null && pendingSaveContent != null) {
                        out.write(pendingSaveContent.getBytes(StandardCharsets.UTF_8));
                        ok = true;
                    }
                } catch (Exception e) {
                    Log.e(TAG, "save failed", e);
                } finally {
                    pendingSaveContent = null;
                }
                callJs("window.__onNotebookSaved(" + ok + ")");
            }).start();
        }
    }

    /** Strips path separators/traversal from a suggested save name. */
    private String safeSuggestedName(String name, String fallback) {
        if (name == null) return fallback;
        String clean = name.replace("/", "_").replace("\\", "_")
                .replace("..", "_").trim();
        return clean.isEmpty() || clean.equals(".") ? fallback : clean;
    }

    private String displayName(Uri uri) {
        String name = null;
        try (android.database.Cursor c = getContentResolver().query(
                uri, new String[]{android.provider.OpenableColumns.DISPLAY_NAME},
                null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) { }
        return name == null ? "notebook.ipynb" : name;
    }

    private String jsString(String s) {
        if (s == null) return "null";
        return "'" + s.replace("\\", "\\\\").replace("'", "\\'")
                .replace("\n", "\\n").replace("\r", "") + "'";
    }

    private void callJs(String script) {
        runOnUiThread(() -> {
            if (webView != null && !isFinishing() && !isDestroyed())
                webView.evaluateJavascript(script, null);
        });
    }
}
