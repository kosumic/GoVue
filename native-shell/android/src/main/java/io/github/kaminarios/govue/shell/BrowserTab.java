package io.github.kaminarios.govue.shell;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Bitmap;
import android.media.AudioManager;
import android.net.Uri;
import android.os.CancellationSignal;
import android.os.Trace;
import android.view.MotionEvent;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.annotation.OptIn;
import androidx.webkit.PrefetchException;
import androidx.webkit.Profile;
import androidx.webkit.ScriptHandler;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import androidx.webkit.WebViewOutcomeReceiver;

import com.longbridge.nsh.NshComponent;
import com.longbridge.nsh.NshComponentContext;
import com.longbridge.nsh.NshView;

import org.json.JSONObject;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** A mounted YouTube tab hosting GoVue's shared page scripts. */
public final class BrowserTab implements NshComponent {
    private static final Set<String> ORIGINS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "https://youtube.com", "https://www.youtube.com",
            "https://m.youtube.com", "https://music.youtube.com")));
    private static final String BRIDGE = "GoVueAndroidPage";
    private static final String FIRST_CONTENT = "first-contentful-paint";
    private static final String STARTUP_MESSAGE = "startup:";
    private static final Map<String, String> STARTUP_MARKS = Map.ofEntries(
            Map.entry("bridge-begin", "GoVue startup: page bridge script begin"),
            Map.entry("bridge-end", "GoVue startup: page bridge script end"),
            Map.entry("configuration-begin", "GoVue startup: page configuration begin"),
            Map.entry("configuration-end", "GoVue startup: page configuration end"),
            Map.entry("paint-supported", "GoVue startup: paint observer supported"),
            Map.entry("paint-unsupported", "GoVue startup: paint observer unsupported"),
            Map.entry("paint-observer-installed", "GoVue startup: paint observer installed"),
            Map.entry("paint-observer-delivered", "GoVue startup: paint observer delivered"),
            Map.entry("navigation-timing-unavailable", "GoVue startup: navigation timing unavailable"),
            Map.entry("diagnostics-error", "GoVue startup: page diagnostics failed"),
            Map.entry("document-interactive", "GoVue startup: page document interactive"),
            Map.entry("document-complete", "GoVue startup: page document complete"),
            Map.entry("page-animation-frame", "GoVue startup: page animation frame"),
            Map.entry("protocol-h3", "GoVue startup: navigation protocol HTTP3"),
            Map.entry("protocol-h2", "GoVue startup: navigation protocol HTTP2"),
            Map.entry("protocol-http1", "GoVue startup: navigation protocol HTTP1"));
    private static final Map<String, String> STARTUP_TIMINGS = Map.ofEntries(
            Map.entry("fetch-start-ms", "GoVue startup: page fetch start us"),
            Map.entry("dns-ms", "GoVue startup: page DNS duration us"),
            Map.entry("connect-ms", "GoVue startup: page connect duration us"),
            Map.entry("tls-ms", "GoVue startup: page TLS duration us"),
            Map.entry("request-start-ms", "GoVue startup: page request start us"),
            Map.entry("response-start-ms", "GoVue startup: page response start us"),
            Map.entry("response-end-ms", "GoVue startup: page response end us"),
            Map.entry("dom-interactive-ms", "GoVue startup: page DOM interactive us"),
            Map.entry("dom-content-loaded-ms", "GoVue startup: page DOM content loaded us"),
            Map.entry("load-end-ms", "GoVue startup: page load end us"),
            Map.entry("paint-first-ms", "GoVue startup: page first paint us"),
            Map.entry("paint-fcp-ms", "GoVue startup: page contentful paint us"));
    private static final int INTERNAL = 1;
    private static final int EXTERNAL = 2;
    private static final int MAX_MESSAGE = 8_100_000;

    private final NshComponentContext context;
    private final StartupTrace startup;
    private final FrameLayout container;
    private PlaybackWebView web;
    private ScriptHandler documentStart;
    private String address;
    private String documentStartAddress;
    private String bootstrap;
    private String pageBridge;
    private String configuration;
    private String token;
    private boolean bridgeReady;
    private long generation;
    private boolean active;
    private boolean mini;
    private boolean loading;
    private boolean failed;
    private boolean contentPainted;
    private boolean painted;
    private long visualGeneration = -1;
    private CancellationSignal prefetch;
    private String prefetchedAddress;

    public static void register(NshView view, StartupTrace startup) {
        view.registerComponent("govue/browser-tab", context -> new BrowserTab(context, startup));
    }

    private static native int urlPolicy(String address);
    private static native String browserUserAgent(String agent);

    private BrowserTab(NshComponentContext context, StartupTrace startup) {
        this.context = context;
        this.startup = startup;
        startup.mark("GoVue startup: browser component mount");
        container = new FrameLayout(context.getContext()) {
            @Override
            protected void onMeasure(int widthSpec, int heightSpec) {
                super.onMeasure(widthSpec, heightSpec);
                if (web == null) return;
                int width = getMeasuredWidth(), height = getMeasuredHeight();
                float scale = 1f;
                // YouTube repeatedly pauses playback in a tiny viewport. Lay
                // out the existing page at phone size, then fit it into PiP.
                if (active && web.owner != 0 && width > 0 && height > 0
                        && (mini || getContext() instanceof Activity activity && activity.isInPictureInPictureMode())) {
                    float shortSide = 400f * getResources().getDisplayMetrics().density;
                    scale = Math.max(1f, Math.min(4f, shortSide / Math.min(width, height)));
                    if (scale > 1f) {
                        web.measure(MeasureSpec.makeMeasureSpec(Math.round(width * scale), MeasureSpec.EXACTLY),
                                MeasureSpec.makeMeasureSpec(Math.round(height * scale), MeasureSpec.EXACTLY));
                    }
                }
                web.setScaleX(1f / scale);
                web.setScaleY(1f / scale);
            }

            @Override
            public boolean dispatchTouchEvent(MotionEvent event) {
                return active && !mini && super.dispatchTouchEvent(event);
            }
        };
    }

    @Override
    public FrameLayout view() {
        return container;
    }

    @Override
    public void setProp(String name, Object value) {
        if (!(value instanceof Map<?, ?> input)) return;
        if (name.equals("source") && address == null
                && input.get("url") instanceof String url
                && input.get("generation") instanceof Number revision
                && input.get("bootstrap") instanceof String startupScript
                && input.get("pageBridge") instanceof String pageScript) {
            address = url;
            generation = revision.longValue();
            bootstrap = startupScript;
            pageBridge = pageScript;
            startIfReady();
        }
        if (name.equals("options") && input.get("script") instanceof String script) {
            boolean visibilityChanged = active != Boolean.TRUE.equals(input.get("active"));
            boolean scriptChanged = !script.equals(configuration);
            active = Boolean.TRUE.equals(input.get("active"));
            boolean compact = Boolean.TRUE.equals(input.get("mini"));
            if (mini != compact) {
                mini = compact;
                container.requestLayout();
            }
            configuration = script;
            container.setAlpha(active ? 1 : 0);
            container.setImportantForAccessibility(active && !mini ? FrameLayout.IMPORTANT_FOR_ACCESSIBILITY_AUTO
                    : FrameLayout.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            if (web == null) {
                startIfReady();
            } else {
                if (scriptChanged) {
                    installDocumentStart();
                    evaluate(configuration);
                }
                if (visibilityChanged) {
                    evaluate(visibilityScript());
                    web.updatePlaybackVisibility();
                    reportFirstPaint();
                }
            }
        }
    }

    private void startIfReady() {
        if (web == null && !failed && address != null && configuration != null) {
            open(address);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    private void open(String url) {
        if (urlPolicy(url) != INTERNAL) return;
        try (var ignored = StartupTrace.section("GoVue startup: WebView create")) {
            web = new PlaybackWebView();
        }
        try (var ignored = StartupTrace.section("GoVue startup: WebView configure")) {
            preferHttp3();
            WebSettings settings = web.getSettings();
            String agent = browserUserAgent(settings.getUserAgentString());
            if (agent != null && !agent.isEmpty()) settings.setUserAgentString(agent);
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setTextZoom(100);
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setSupportMultipleWindows(false);
            settings.setGeolocationEnabled(false);
            settings.setAllowFileAccess(false);
            settings.setAllowFileAccessFromFileURLs(false);
            settings.setAllowUniversalAccessFromFileURLs(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                closeWebView();
                failed = true;
                emitError("Update Android System WebView to load this page.", true);
                return;
            }
            WebViewCompat.addWebMessageListener(web, BRIDGE, ORIGINS, (view, message, origin, main, reply) -> {
                if (view != web || !main || token == null || message.getType() != WebMessageCompat.TYPE_STRING
                        || !address.equals(view.getUrl())) return;
                String pageOrigin = allowedOrigin(origin);
                if (pageOrigin.isEmpty() || !pageOrigin.equals(allowedOrigin(Uri.parse(address)))) return;
                String data = message.getData();
                if (data == null || data.length() > MAX_MESSAGE + token.length() + 1) return;
                String prefix = token + ':';
                if (!data.startsWith(prefix)) return;
                String raw = data.substring(prefix.length());
                if (raw.startsWith(STARTUP_MESSAGE)) {
                    recordStartup(raw.substring(STARTUP_MESSAGE.length()));
                    return;
                }
                if (FIRST_CONTENT.equals(raw)) {
                    if (active) startup.mark("GoVue startup: browser contentful paint");
                    contentPainted = true;
                    reportFirstPaint();
                    return;
                }
                Map<String, Object> fields = new LinkedHashMap<>();
                fields.put("document", document());
                fields.put("origin", pageOrigin);
                fields.put("raw", raw);
                emit("pageMessage", fields);
            });
            web.setWebViewClient(startup.isRecording() ? new Client() {
                @Override
                public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    if (request.isForMainFrame()) startup.mark("GoVue startup: main resource request dispatched");
                    return null;
                }
            } : new Client());
            web.setWebChromeClient(new WebChromeClient() {
                @Override
                public Bitmap getDefaultVideoPoster() {
                    // Leave YouTube's loading UI visible without WebView's oversized play icon.
                    return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
                }

                @Override
                public void onProgressChanged(WebView view, int progress) {
                    if (view != web) return;
                    if (active) {
                        if (progress >= 25) startup.mark("GoVue startup: browser progress 25");
                        if (progress >= 50) startup.mark("GoVue startup: browser progress 50");
                        if (progress >= 75) startup.mark("GoVue startup: browser progress 75");
                        if (progress == 100) startup.mark("GoVue startup: browser progress 100");
                    }
                    emit("progress", Collections.singletonMap("fraction", progress / 100.0));
                }
            });
            installDocumentStart();
            container.addView(web, new FrameLayout.LayoutParams(-1, -1));
            loading = true;
        }
        if (active) startup.mark("GoVue startup: browser load URL");
        try (var ignored = StartupTrace.section("GoVue startup: WebView load URL dispatch")) {
            web.loadUrl(url);
        }
    }

    private void installDocumentStart() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            startup.mark("GoVue startup: document start injection unsupported");
            return;
        }
        if (documentStart != null) documentStart.remove();
        documentStart = WebViewCompat.addDocumentStartJavaScript(web, bootstrap + '\n' + configuration, ORIGINS);
        startup.mark("GoVue startup: document start script registered");
    }

    @OptIn(markerClass = Profile.ExperimentalAddQuicHints.class)
    private void preferHttp3() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.ADD_QUIC_HINTS_V1)) {
            startup.mark("GoVue startup: HTTP3 hint unsupported");
            return;
        }
        try (var ignored = StartupTrace.section("GoVue startup: HTTP3 connection hint")) {
            WebViewCompat.getProfile(web).addQuicHints(ORIGINS);
        }
    }

    private void recordStartup(String raw) {
        if (!active || !startup.isRecording() || raw.length() > 256) return;
        try {
            JSONObject event = new JSONObject(raw);
            String name = event.optString("name");
            String marker = STARTUP_MARKS.get(name);
            if (marker != null) startup.mark(marker);
            String timing = STARTUP_TIMINGS.get(name);
            if (timing != null && event.opt("value") instanceof Number value) {
                startup.timing(timing, value.doubleValue());
            }
        } catch (org.json.JSONException ignored) {
            // Page diagnostics use only fixed labels and bounded numeric values.
        }
    }

    private static String allowedOrigin(Uri url) {
        String origin = "https://" + url.getHost();
        return "https".equals(url.getScheme()) && url.getUserInfo() == null
                && (url.getPort() == -1 || url.getPort() == 443) && ORIGINS.contains(origin) ? origin : "";
    }

    // Window visibility and tab selection are different. Keep the one playing
    // watch document running on Home/lock, but never keep a discarded tab alive.
    private final class PlaybackWebView extends WebView {
        private long owner;
        private boolean background;
        private boolean hidden;

        PlaybackWebView() {
            super(BrowserTab.this.context.getContext());
            setPivotX(0);
            setPivotY(0);
        }

        void observe(long next, String video, boolean allowBackground) {
            boolean changed = owner != next || background != allowBackground;
            owner = next;
            background = allowBackground;
            if (owner == 0) {
                evaluate("window.__govueWeb?.stop();");
            } else {
                evaluate("window.__govueWeb?.watch(" + owner + "," + JSONObject.quote(video) + ");");
            }
            if (changed) {
                container.requestLayout();
                updatePlaybackVisibility();
            }
        }

        private boolean canContinue() {
            return active && owner != 0 && background;
        }

        void updatePlaybackVisibility() {
            boolean keep = canContinue();
            setRendererPriorityPolicy(keep ? RENDERER_PRIORITY_IMPORTANT : RENDERER_PRIORITY_BOUND, !keep);
            super.onWindowVisibilityChanged(keep ? VISIBLE : getWindowVisibility());
            publishWindowState();
        }

        @Override
        protected void onWindowVisibilityChanged(int visibility) {
            super.onWindowVisibilityChanged(canContinue() ? VISIBLE : visibility);
            if (web == this) publishWindowState();
        }

        private void publishWindowState() {
            boolean wasHidden = hidden;
            hidden = getWindowVisibility() != VISIBLE;
            removeCallbacks(checkInterruption);
            if (owner == 0) return;
            evaluate("window.__govueWeb?.visibility(" + owner + "," + hidden + "," + canContinue() + ");");
            // A single transition check, never a loop which fights media buttons.
            if (!wasHidden && hidden && canContinue()) postDelayed(checkInterruption, 2500);
        }

        private final Runnable checkInterruption = () -> {
            if (web != this || !hidden || !canContinue()) return;
            AudioManager audio = getContext().getSystemService(AudioManager.class);
            if (audio != null && audio.getMode() == AudioManager.MODE_NORMAL && !audio.isMusicActive()) {
                evaluate("window.__govueWeb?.recover(" + owner + ");");
            }
        };
    }

    private String visibilityScript() {
        return "window.dispatchEvent(new CustomEvent('tabVisibilityChanged',{detail:{active:" + active + "}}));"
                + (active ? "" : "document.querySelectorAll('video,audio').forEach(v=>v.pause());");
    }

    private void bindDocument() {
        if (failed || token != null || !address.equals(web.getUrl()) || allowedOrigin(Uri.parse(address)).isEmpty()) return;
        token = UUID.randomUUID().toString();
        String binding = token;
        String quotedToken = JSONObject.quote(token);
        boolean recording = startup.isRecording();
        String tracing = recording
                ? "const reported=new Set();const trace=(name,value)=>{if(reported.has(name))return;"
                    + "reported.add(name);endpoint.postMessage(token+':startup:'+JSON.stringify({name,value}));};"
                : "const trace=()=>{};";
        String firstPaintObserver = painted ? "" : "window.__govueBrowser?.observeFirstContent?.(() => "
                + "endpoint.postMessage(token + ':" + FIRST_CONTENT + "'), trace);";
        startup.mark("GoVue startup: bridge evaluation submitted");
        // A message queued by a replaced document carries that document's token.
        web.evaluateJavascript("(() => { if(location.href !== " + JSONObject.quote(address) + ") return false;"
                + " const token = " + quotedToken + ";"
                + " const endpoint = window." + BRIDGE + ";"
                + " if (!endpoint) return false;"
                + tracing + "trace('bridge-begin');"
                + " window.__govuePageTransport = {"
                + " postMessage: raw => endpoint.postMessage(token + ':' + raw),"
                + " matches: stamp => stamp === token };\n" + pageBridge
                + "\ntrace('bridge-end');trace('configuration-begin');\n" + configuration
                + "\ntrace('configuration-end');\n"
                + "window.__govueBrowser?.setDocumentGeneration(" + generation + ");" + visibilityScript()
                + firstPaintObserver
                + (recording ? "try{window.__govueBrowser?.traceStartup?.(trace);}catch{trace('diagnostics-error');}" : "")
                + " return true; })();", result -> {
                    if (!binding.equals(token)) return;
                    bridgeReady = "true".equals(result);
                    startup.mark(bridgeReady ? "GoVue startup: bridge evaluation completed"
                            : "GoVue startup: bridge evaluation rejected");
                    if (bridgeReady) emitReady();
                    else token = null;
                });
    }

    private void evaluate(String script) {
        if (web == null || token == null) return;
        web.evaluateJavascript("if (location.href === " + JSONObject.quote(address)
                + " && window.__govuePageTransport?.matches(" + JSONObject.quote(token) + ")) {\n"
                + script + "\n}", null);
    }

    private Map<String, Object> document() {
        Map<String, Object> fields = new LinkedHashMap<>();
        fields.put("url", address);
        fields.put("generation", generation);
        fields.put("canGoBack", web.canGoBack());
        return fields;
    }

    private void emit(String kind, Map<String, ?> fields) {
        Map<String, Object> event = new LinkedHashMap<>(fields);
        event.put("kind", kind);
        context.emit("browser", event);
    }

    private void emitNavigation() {
        Map<String, Object> fields = new LinkedHashMap<>();
        fields.put("document", document());
        fields.put("loading", loading);
        emit("navigation", fields);
    }

    private void emitReady() {
        if (active) startup.mark("GoVue startup: browser bridge ready");
        if (active && "/watch".equals(Uri.parse(address).getPath())) {
            Trace.beginSection("GoVue browser: watch bridge ready");
            Trace.endSection();
        }
        emit("ready", Collections.singletonMap("document", document()));
    }

    private void reportFirstPaint() {
        if (!active || failed || painted) return;
        if (loading && !contentPainted) {
            startup.mark("GoVue startup: cover waiting for contentful paint");
            return;
        }
        WebView current = web;
        if (visualGeneration == generation) {
            startup.mark("GoVue startup: visual state already pending");
            return;
        }
        startup.mark(contentPainted ? "GoVue startup: readiness from contentful paint"
                : "GoVue startup: readiness from page finished");
        visualGeneration = generation;
        startup.mark("GoVue startup: visual state requested");
        // Confirm the queued frame before removing the launch cover, even with resources still loading.
        current.postVisualStateCallback(generation, new WebView.VisualStateCallback() {
            @Override
            public void onComplete(long revision) {
                if (current == web && revision == visualGeneration) visualGeneration = -1;
                if (current == web && active && revision == generation && !failed && !painted) {
                    painted = true;
                    startup.mark("GoVue startup: browser visual state ready");
                    emit("painted", Collections.singletonMap("document", document()));
                }
            }
        });
    }

    private void emitError(String message, boolean terminated) {
        if (active) startup.mark("GoVue startup: browser error");
        Map<String, Object> fields = new LinkedHashMap<>();
        fields.put("message", message);
        fields.put("terminated", terminated);
        emit("error", fields);
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (view != web) return true;
            String url = request.getUrl().toString();
            if (url.equals("about:blank")) return false;
            int policy = urlPolicy(url);
            if (policy == EXTERNAL && request.isForMainFrame()) {
                emit("externalUrl", Collections.singletonMap("url", url));
            }
            return policy != INTERNAL;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (view != web) return;
            if (active) startup.mark("GoVue startup: browser page started");
            token = null;
            bridgeReady = false;
            failed = false;
            loading = true;
            contentPainted = false;
            visualGeneration = -1;
            documentStartAddress = url;
            updateAddress(url);
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
                    && !allowedOrigin(Uri.parse(url)).isEmpty()) {
                view.evaluateJavascript(bootstrap + '\n' + configuration, null);
            }
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
            if (view == web && url != null && !url.equals(address)) {
                updateAddress(url);
                evaluate("window.__govueCaptions?.cancelAll();"
                        + "window.__govueBrowser?.setDocumentGeneration(" + generation + ");");
                if (!loading && bridgeReady) emitReady();
            }
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            if (view == web && (url.equals(address) || url.equals(documentStartAddress))) {
                if (active) startup.mark("GoVue startup: browser page commit visible");
                bindDocument();
            }
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (view != web || failed || !(url.equals(address) || url.equals(documentStartAddress))) return;
            if (active) startup.mark("GoVue startup: browser page finished");
            loading = false;
            bindDocument();
            emitNavigation();
            if (bridgeReady || allowedOrigin(Uri.parse(address)).isEmpty()) emitReady();
            reportFirstPaint();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (view != web || !request.isForMainFrame() || !address.equals(request.getUrl().toString())) return;
            token = null;
            bridgeReady = false;
            failed = true;
            loading = false;
            emitError(error.getDescription().toString(), false);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view == web) {
                failed = true;
                loading = false;
                closeWebView();
                emitError("The browser stopped. Reload this page to continue.", true);
            }
            return true;
        }
    }

    private void updateAddress(String url) {
        if (web != null && web.owner != 0) web.observe(0, "", false);
        address = url;
        generation = Math.max(generation + 1, System.currentTimeMillis());
        if (urlPolicy(url) == INTERNAL) emitNavigation();
    }

    @OptIn(markerClass = Profile.ExperimentalUrlPrefetch.class)
    private void prefetchWatch(String url) {
        if (web == null || !active || url.equals(prefetchedAddress) || urlPolicy(url) != INTERNAL) return;
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.PROFILE_URL_PREFETCH)) {
            Trace.beginSection("GoVue browser: watch prefetch unavailable");
            Trace.endSection();
            return;
        }
        Uri target = Uri.parse(url);
        String origin = allowedOrigin(target);
        if (origin.isEmpty() || !origin.equals(allowedOrigin(Uri.parse(address)))
                || !"/watch".equals(target.getPath())) return;
        String video = target.getQueryParameter("v");
        if (video == null || !video.matches("[A-Za-z0-9_-]{11}")) return;
        if (prefetch != null) prefetch.cancel();
        prefetch = new CancellationSignal();
        prefetchedAddress = url;
        Trace.beginSection("GoVue browser: prefetch watch");
        try {
            WebViewCompat.getProfile(web).prefetchUrlAsync(url, prefetch, Runnable::run,
                    new WebViewOutcomeReceiver<Void, PrefetchException>() {
                        @Override
                        public void onResult(Void result) {
                            Trace.beginSection("GoVue browser: watch prefetched");
                            Trace.endSection();
                        }

                        @Override
                        public void onError(PrefetchException error) {
                            Trace.beginSection("GoVue browser: watch prefetch failed");
                            Trace.endSection();
                        }
                    });
        } catch (UnsupportedOperationException ignored) {
            // Older WebView providers can leave the watch URL to ordinary navigation.
        } finally {
            Trace.endSection();
        }
    }

    @Override
    public void command(String name, Object args) {
        if (bootstrap == null || configuration == null) return;
        if (name.equals("navigate") && args instanceof String url && urlPolicy(url) == INTERNAL) {
            if (web == null) open(url);
            else web.loadUrl(url);
        } else if (name.equals("reload") && address != null) {
            if (web == null) open(address);
            else web.reload();
        } else if (name.equals("clearCache") && web != null) {
            web.clearCache(true);
        } else if (name.equals("prefetchWatch") && args instanceof Map<?, ?> input
                && input.get("generation") instanceof Number revision && revision.longValue() == generation
                && input.get("url") instanceof String url) {
            prefetchWatch(url);
        } else if (name.equals("back") && web != null && web.canGoBack()) {
            web.goBack();
        } else if (name.equals("webPlayback") && web != null && args instanceof Map<?, ?> input
                && input.get("generation") instanceof Number revision && revision.longValue() == generation
                && address != null && address.equals(input.get("url"))
                && input.get("owner") instanceof Number owner
                && input.get("video") instanceof String video && video.matches("[A-Za-z0-9_-]{11}")) {
            web.observe(owner.longValue(), video, Boolean.TRUE.equals(input.get("background")));
        } else if (name.equals("inject") && args instanceof Map<?, ?> input
                && input.get("generation") instanceof Number revision && revision.longValue() == generation
                && address != null && address.equals(input.get("url"))
                && input.get("script") instanceof String script) {
            evaluate(script);
        }
    }

    private void closeWebView() {
        if (prefetch != null) prefetch.cancel();
        prefetch = null;
        prefetchedAddress = null;
        if (web == null) return;
        web.removeCallbacks(web.checkInterruption);
        WebView previous = web;
        web = null;
        token = null;
        bridgeReady = false;
        visualGeneration = -1;
        documentStart = null;
        container.removeView(previous);
        previous.destroy();
    }

    @Override
    public void destroy() {
        closeWebView();
    }
}
