# GoVue Native Shell app

The shared Rust UI lives in `app/`. The `runtime/` crate connects it to
`govue-core` and the Android and iOS hosts.

The shared controls use `nsh-longbridge` on NSH 0.9.0. Keep app-specific
composition in `app/src/ui.rs`; its theme tokens also supply the existing
`Palette`. See [the control design notes](app/DESIGN.md) for interaction,
touch targets, and motion. Both hosts register the same component library.
Sign-in sessions use `nsh-oauth2`, sharing uses `nsh-extra`'s `share` feature,
and system switches use `nsh-system-controls`. Both hosts register these modules;
the Android release script also packages the system controls' Java library.
The app pins the [upstream OAuth fix](https://github.com/native-shell/nsh-oauth2/pull/12)
that disables Android and iOS platform defaults. Switch back to crates.io once
a release includes it. For both `aarch64-linux-android` and `aarch64-apple-ios`,
check that `cargo tree --manifest-path native-shell/app/Cargo.toml --locked
--edges normal,build --target TARGET` contains no `nsh-js` or `quickjs-*` packages.

Build the standalone Android app with GoVue's Nix Android toolchain and Gradle
9.4.1. Cargo supplies the Android host Java sources from the locked Native Shell
package. Set `NSH_SOURCE` to build against a compatible local checkout, or
`GRADLE` to use a specific Gradle executable.
The locked NSH 0.9.0 Java sources are copied into the build directory and patched
to guard `PrecomputedText` on API 26–27. A local `NSH_SOURCE` supplies its own
compatible host sources instead.

```sh
npm --prefix native-shell ci
nix develop path:. --command bash native-shell/android/build-release.sh
```

The ARM64 release APK is in `native-shell/android/build/outputs/apk/release`.
The default application ID is `io.github.kaminarios.govue`. Supply the original
Android distribution signing key through `GOVUE_ANDROID_KEYSTORE`,
`GOVUE_ANDROID_STORE_PASSWORD`, `GOVUE_ANDROID_KEY_ALIAS`, and
`GOVUE_ANDROID_KEY_PASSWORD` for an in-place upgrade. A build without a key
produces an unsigned APK. Set `GOVUE_PREVIEW=1` for a debug-signed release APK
with the separate `io.github.kaminarios.govue.nsh` identity.

The page bundler preserves identical generated files so unchanged builds reuse
the Rust artifacts. Source changes still require a native link.

Android release builds expose fixed `GoVue startup:` Perfetto sections for
Activity setup, host services, Native Shell initialization, the Rust root and
workspace, and WebView construction and configuration. One-time milestones follow the
active browser through bridge readiness, contentful paint, visual-state
confirmation, and launch-cover removal. The asynchronous
`GoVue startup: activity to content drawn` span ends after the first draw with
the cover removed, when the Activity also calls `reportFullyDrawn()`. An error
screen can complete launch too; look for `GoVue startup: browser error`.
Activity destruction before completion closes the span with a distinct marker.
The span starts at `onCreate`, so use Android's system startup metrics in the
same recording to include process creation before that point.

An authenticated contentful-paint notification or the page-finished callback
requests a native visual-state callback. The cover is removed only after that
callback confirms the current WebView and document generation.
Concurrent readiness signals share one pending visual-state request, which is
discarded on navigation. Where supported, the WebView profile receives HTTP/3
hints for the fixed YouTube origins to reduce connection setup latency.

Detailed browser markers separate the main-resource request, navigation progress,
bridge submission, renderer-side script execution, paint-observer support,
observer installation and delivery, page animation frames, and the selected
readiness path. `cover waiting for contentful paint` followed by
`readiness from page finished` identifies the page-load fallback. Bridge script
markers are recorded when their authenticated messages reach the native host.

When a recorder is active, the page also supplies Navigation Timing counters.
Counters ending in `us` contain microseconds: fetch/request/response/DOM/load/paint
times are relative to the page's navigation origin; DNS/connect/TLS counters are
durations. Their trace position is when native receives the measurement, not when
the measured page event happened. Zero or unavailable measurements are omitted.
Only fixed event names and finite, bounded numeric values are accepted after the
normal main-frame, native-origin, current-document, and token checks. Page
diagnostic recording stops at startup completion; no URLs or resource names are
recorded.

To record a cold launch on a connected Android 10+ device, install the ARM64
release APK, then run these commands in `nix develop path:.` from the repo root.
Use `adb -s SERIAL` for each command when multiple devices are connected.

```sh
pkg=io.github.kaminarios.govue.nsh # use io.github.kaminarios.govue for distribution
mkdir -p .cache/startup
adb shell am force-stop "$pkg"
adb shell perfetto --background-wait --txt -c - \
  -o /data/misc/perfetto-traces/govue-startup.pftrace < scripts/app-startup.pbtxt
adb shell am start -W -n "$pkg/com.longbridge.nsh.GoVueActivity"
sleep 16
adb pull /data/misc/perfetto-traces/govue-startup.pftrace .cache/startup/
adb shell rm /data/misc/perfetto-traces/govue-startup.pftrace
```

Open `.cache/startup/govue-startup.pftrace` at <https://ui.perfetto.dev> and
search for `GoVue startup:`. The config includes scheduling, WebView, GC, and
Binder events alongside the existing `GoVue core op:` sections so you can
separate CPU work from waits. Increase `duration_ms` and the wait if content
does not appear within 15 seconds. For a warm resume, send the app Home and
relaunch without force-stopping; an existing Activity does not repeat the
creation-to-content span. No URLs, page contents, tokens, or user data are
included in GoVue's labels. The Rust sections are no-ops on iOS.

For repeated emulator measurements, build a preview release with `npm run android`,
boot an unlocked dedicated emulator, and run this from the repository root in the
Nix shell:

```sh
npm run profile:startup -- --serial=emulator-5554 \
  --apk=native-shell/android/build/outputs/apk/release/GoVueNativeShell-release.apk \
  --label=baseline --runs=8 --processor=/path/to/trace_processor_shell
```

The runner accepts emulator serials only, installs the APK, verifies its installed
SHA-256, performs two warmups, and force-stops the preview app before each capture.
It saves traces, settled screenshots, phase timings, environment metadata, rejected
attempts, and medians under `.cache/startup/emulator/LABEL/`. Use a new label for
every batch. An isolated
`io.github.kaminarios.govue.startuptrace` build is also supported with `--package`;
`--adb-port` selects a private ADB server. The processor defaults to
`.cache/trace_processor_shell` or `GOVUE_TRACE_PROCESSOR`.

By default the runner preserves browser data and measures a cold process with warm
storage caches. `--fresh=true` clears only the selected preview/test package before
each measured launch, including its login. Captures with browser errors, Activity
pauses, repeated creation, no browser navigation, or no content draw within 12
seconds are rejected and retained for inspection. Inspect screenshots and trace
phases as well as medians.
Run the original APK again after each candidate to detect cache or network drift,
and avoid builds during capture. Record emulator ABI, WebView version, and graphics
mode when comparing results; ARM translation and software rendering do not predict
physical-device launch times.

See the [emulator investigation results](../docs/android-startup-investigation.md)
for measured experiments and the cache/network variation found in control runs.

On Apple Silicon with Xcode, build the iPhone or iPad simulator release with
the same standalone page-bundler dependencies.

```sh
npm --prefix native-shell ci
GOVUE_PREVIEW=1 bash native-shell/ios/build-release.sh simulator
```

The simulator bundle is at
`native-shell/ios/build/iphonesimulator/GoVue.app`. The iOS host uses the
shared Rust browser, player controls, captions, and Chat screens. The retained
WKWebView plays online videos by default. With native playback selected,
AVPlayer plays the HLS source planned by GoVue's Rust core.
`Core::ios()` resolves the original `Application Support/LingoPlay/transcripts`
directory within the app sandbox.
Use `bash native-shell/ios/build-release.sh device` for the unsigned device
bundle under `native-shell/ios/build/iphoneos/GoVue.app`. Sign it with the
existing GoVue team and provisioning profile for device upgrades.

On Android, construct `Core::android()` in the Native Shell app root. It uses
GoVue’s existing app-private `files/transcripts` directory. Android retains that
sandbox when the APK uses the existing app ID and signing key.
`Core::execute` and `Core::ai` run on Native Shell workers. Subscribe before
starting an operation that publishes updates, then reload the affected state
from Rust when its channel changes.

The Android browser uses AndroidX WebKit. Register
`io.github.kaminarios.govue.shell.BrowserTab` on `NshView` before starting the
Rust app. Give each retained tab a `BrowserTab` with its initial URL and last
document generation. Feed its view the current media options and keep it
mounted while a GoVue screen covers it.

`BrowserEvent::Navigation` supplies the URL, generation, and history state.
`PageMessage` supplies the native origin and document. Check the owning tab,
active video, and pending request before applying messages to Rust state.
`BrowserTab::inject` targets a single document generation. The app handles
external links and errors using the corresponding browser events.

On Android, `WatchPlayback` subscribes to playback in the active YouTube
document. The web subscription has its own generation. PiP and the Android
media session use `media_video()` and `media_status()` to control either
player. The native surface, extractor and stream menu continue to use
`video()` and `status()` exclusively. In web PiP the same WebView stays
active, with the video filling the window until PiP exits. Android scales
the page to fit the floating window because YouTube can repeatedly pause
a player laid out at the window's small dimensions. The in-app mini-player
uses the same sizing and video-only presentation. The suspended watch tab
retains playback while the selected tab handles browsing and captions.
Other inactive tabs pause. Navigation within the watch tab and player
handoffs retire the subscription.

To check Android playback on a device, play a signed-in watch page and
press Back. Confirm that the mini-player keeps advancing while the page
underneath scrolls. Drag it, expand it and check playback continuity.
Press Home. Confirm the video keeps advancing in PiP, pause and resume it,
then expand the window and check the original watch page. Repeat with
picture-in-picture disabled and background playback enabled. Audio should
continue on Home and respond to the system media controls. With both
settings off, leaving the app should pause playback.

Create one `CaptionPage` beside `Core` in the app root and pass it to each tab
view. Select the active tab with `CaptionPage::select`. The adapter delivers
Rust extraction requests through GoVue's caption script after the document is
ready. It releases that document's registration when the active tab changes.

Register `CaptionOverlay` with `NshView` and mount `caption_overlay` over the
player surface. Use `player_caption_frame` for the displayed cue and
`media_settings.subtitleStyle` for its appearance. Pass the overlay's layout
event into the next `player_caption_frame` request so the Rust player can page
long cues at the correct time.

The Android video surface uses Media3 `media3-exoplayer`,
`media3-exoplayer-dash`, and `media3-exoplayer-hls` 1.9.1. Register
`io.github.kaminarios.govue.shell.VideoPlayer` with `NshView`. Set
`android:networkSecurityConfig="@xml/govue_network_security"` in the app
manifest so the Rust media proxy can use loopback HTTP.

Keep the Rust `VideoPlayer` view mounted over the page player bounds. Pass
watch-tab messages through `PageVideoLayout::receive` and feed their scaled
frame to `VideoPlayer::embedded_view`. That view follows page movement and
visibility changes. Prepare a source with
`PlaybackSource::prepare_android` and send playback commands with the
generation returned by `VideoPlayer::replace`. Use status positions for
captions and player controls. The player releases its previous loopback
routes after the native replacement is applied.

On Android, `WatchPlayback` connects the retained browser and player. Give
it the watch tab, persisted settings, and foreground state. Pass the tab's
browser events to `receive` and mount `view` in the browser's workspace.
The controller probes the page position before taking over, scopes
extraction to the active document, and keeps the source when navigating
within the same video.

`WatchSubtitles` uses the watch video, saved subtitle track and style, and
the native playback position. Mount its view above the video surface.
Switching tracks cancels the previous extraction and clears its cue.

`TranscriptReader` keeps the existing Rust reader session alive while a
panel is closed, and releases it when the active video changes. It exposes
the same cached data, track comparison, search, and export operations.

Register `io.github.kaminarios.govue.shell.PlayerRuntime` with the Android
`NshView` before calling `runRustApp`. Construct the Rust `PlayerRuntime` in the
player component and mount its hidden `view()`. Pass the pending media request
ID to `evaluate`, then cancel that request when its video or document changes.
Rust manages the queue, timeouts, cancellation, and request IDs. Each
evaluation gets a fresh local WebView and returns the `n` and `sig` strings.

Register `io.github.kaminarios.govue.shell.TokenRuntime` with the same
host. Mount one Rust `TokenRuntime` beside `Core` to handle the shared
extractor's verification tasks. Each request retains its own local WebView
from snapshot through mint. The interpreter runs without network access,
cookies, or a native JavaScript interface.

From GoVue’s Nix Android environment, check the runtime crate.

```sh
npm run page:build
cargo clippy --locked --manifest-path native-shell/runtime/Cargo.toml \
  --target aarch64-linux-android -- -D warnings
```
