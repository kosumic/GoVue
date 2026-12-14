# Standalone YouTube extraction

Rust owns YouTube configuration parsing, player requests, caption-track selection,
caption URLs, token protocol requests, validation, normalization and caches.
`extract_start`, `extract_poll`, `extract_token` and `extract_release` expose a
bounded asynchronous job so network waits never hold the shared core lock.
Playback, captions and download resolution use this boundary. Playback and
downloads start independently of the browsing renderer. Native playback can
use the signed-in watch page after a guest rejection. Protected original
captions can use the existing active YouTube page as a byte transport; no hidden
YouTube page is created.

Android and iOS provide bounded HTTPS byte adapters with redirects, automatic
cookie storage and disk caching disabled. Rust keeps the extraction's guest
cookies only in memory, scoped to YouTube requests. It downloads a watch document
as data to obtain the current visitor/client context, then requests a VISIONOS player response. Client
parameters follow yt-dlp's YouTube extractor at commit `8973412`. Direct formats
feed the existing Rust media validator, proxy and download transfer engine.
Native adapters continue to provide MP4 remuxing and OS file publication.

Protected captions use a BotGuard challenge fetched and verified by Rust. A
separate local renderer executes the challenge and mints a video-bound token
using BgUtils. Its local HTML uses a YouTube base origin for attestation without
loading a page. Its CSP disables network and external resources, and its cookie
API is blocked. It receives neither caption text nor signed media/caption URLs, and returns only snapshot
and token strings correlated with the active extraction task. It never loads a
YouTube document. Player signature code must continue to use PlayerRuntime;
the token renderer is not a general player-code evaluator.

On iOS, WebKit reports the local HTML's YouTube base URL as its initial
navigation. The renderer permits that first top-level local load, then rejects
subsequent HTTPS navigation, including navigation to the same base URL. A
replacement renderer gets a fresh initial-load allowance.

The original React Native build’s Pixel verification extracted 11 streams and two caption tracks from the
public video `jNQXAC9IVRw`, played it through Expo Video, downloaded a 309,288-byte
audio file using the Rust transfer engine, and parsed six English caption lines.
The download probe used a separate temporary store. An iPad mini live check
also extracted six English caption lines from that video after fixing the
verification renderer's initial local navigation. iOS playback and downloads
were not covered by that transcript check.

Player responses and signed catalogs remain in a bounded memory cache for 90
seconds (three videos). Only normalized transcripts enter the existing native
transcript cache. Cancelling or changing videos discards pending UI results and
releases the Rust job; in-flight HTTPS calls finish within their bounded timeout.
A browsing-renderer failure does not cancel independent extraction.

For a caption track, Rust first asks a registered active
page for that exact track. A completed page caption request can be replayed
immediately. The page's video-bound subtitle proof can also request the selected
track's own signed URL, including ASR tracks hidden from the player's selectable
tracklist when uploaded captions exist. Signed query bytes are preserved; only
unsigned format, client and proof fields change. These addresses and proofs
stay in the active document. See yt-dlp's
[subtitle token guidance](https://github.com/yt-dlp/yt-dlp/wiki/PO-Token-Guide).
When no proof is available yet, the page lets YouTube reload captions with its
own verification and can open its transcript panel. This bounded, temporary
adapter returns only the requested caption track or the current video's
transcript response. Concurrent player and reader consumers share request hooks
and matching in-flight caption fetches; cancelling one preserves the others.
It restores its request hooks and the prior caption selection when
finished or cancelled. Rust validates the native message origin, video, track,
adapter and task identity. Origin validation accepts Android WebMessageListener’s
origin-only URL as well as a full document URL; the pending task and registered
adapter still bind the response to the current video. Rust parses the caption
bytes or transcript-panel segments and follows the existing normalization/cache path. Transcript-panel responses
must identify the requested language; another language is never saved as the
selected track. Raw responses and signed addresses remain transient.

The page and token tasks use separate notification channels, so caption data
never enters the network-disabled BotGuard renderer. If the active page is
missing, fails, or does not answer within 12 seconds, standalone extraction
continues. If the page becomes available while standalone verification is
running, an original-caption failure can try the page once more. A document
readiness event re-delivers pending tasks idempotently, and one caption-module
reload handles delayed player initialization.
Original uploaded and generated captions and machine translations use this
adapter. Translation tasks identify the source track separately and add only
the requested target language to its signed address. When caption selection is
needed, the page also asks YouTube's player for that target translation so the
player's own request can complete the task. It enables the caption loader while
native playback leaves the page player unstarted, then restores caption loading
and selection when finished. When normalized metadata for the selected track is
cached, Rust tries the page before requesting native player
metadata. For an uncached video, if guest metadata lookup returns
`LOGIN_REQUIRED`, Rust requests a list of tracks from the signed-in, playable
watch document. This list contains caption labels, languages and audio
associations without signed caption URLs. Rust selects a track and requests
its bytes through the same page adapter. Only the normalized transcript and
track descriptions are saved. Original caption bytes or
another translation cannot satisfy that task; transcript-panel responses are
used only for original tracks. Standalone extraction remains the fallback when
the guest player supplied metadata and the page cannot retrieve the selected track.

Caption and machine translation lists put the user's most frequently selected
languages first. Rust stores only language codes and selection counts in the
native sandbox, shared across videos and track types. Removing a language or
refreshing captions does not increase its count; ties retain YouTube's order.

The reader measures native text rows for each caption block. Rust validates
those rows against the displayed caption, including speaker dividers and ruby,
and maps their boundaries to word timestamps. Rows sharing a phrase timestamp
are distributed through that phrase; untimed rows use the caption interval.
Each pane follows its current visual row directly, leaving upcoming words in
view rather than waiting for the next caption block or an animated scroll.
Dragging suspends following and cancels pending alignment until following resumes.

Reader highlights consume a separate UI clock sampled from native media time
every 50 ms. Only words entering or leaving their source interval update; the
caption list follows line changes and ignores unrelated owner renders. Sampling
does not increase the player-control event rate or shift stored word timestamps.
Seeking, line pauses and exports continue to use the source timing.

Tapping a video card starts media extraction before the watch page renders.
Rust validates the source tab, document generation, origin and selected watch
URL before creating one preparation job per native store. Playback takes over
that same job, including work still in flight, rather than starting another
watch/player request. A different selection replaces the preparation; navigation
away cancels it. Explicit refreshes, failed preparations and preparations older
than 90 seconds start a new extraction. Preparation uses the same standalone
guest extractor and keeps all signed addresses in memory. Android traces expose
`GoVue extraction: prepare media`, `claim preparation` and `media` sections for
checking the handoff without recording addresses or session data.
Native playback starts from the selected watch URL after preferences load;
it does not wait for the web player's readiness event. That event still updates
the embedded surface and provides a fallback trigger without duplicating work.
Rust-accepted navigation selects the native video before the WebView URL
callback. Android also starts the same preparation job from a validated OS
watch link at startup; playback claims that work after navigation is
accepted. A late callback for the preceding URL cannot select the old video.
Playback extracts guest configuration from a bounded 64 KiB page prefix and
reuses that configuration and its guest cookies in memory for 90 seconds across
videos. A missing prefix context falls back to the full page. Transcript loading
still requests full web caption metadata when it was absent from the prefix;
that optional data no longer holds up video startup.

The Rust media transport follows at most four CDN redirects per bounded range,
validating each target as an HTTPS Google Video address. Adapters return the
Location header without following it themselves. A successful target stays in
the source's memory for later ranges, so a 302 does not repeatedly request the
original edge. Redirects preserve the byte bounds; 307/308 also preserve POST.
Android traces include HTTP status numbers and separate header/body phases,
plus player preparation and first-frame markers.
Android provides incremental HTTPS response handles. Rust requests at most
1 MiB at a time and validates the first 8 KiB before sending success headers;
the player can consume those bytes while the rest of that range arrives.
Every callback read is at most 64 KiB. Rust rejects truncated and oversized
bodies and closes the handle on completion, cancellation or failure. Platforms
without this optional adapter retain the initial 32 KiB range and growth to the
1 MiB cap.

Android Auto playback keeps a complete resolution ladder within the selected
codec. Its initial size limit uses the highest available height up to 480, or
the smallest available format. The source-correlated first-frame callback
removes that temporary limit so Auto can increase quality normally. Manual
quality selection remains pinned to the requested format. The initial playback
buffer threshold is 250 ms; normal forward buffering remains enabled.

Machine-translated captions first use the active page's session and video-bound
proof. If standalone fallback is needed and a verified request
returns 429 while the in-memory guest session is younger than 75 seconds, Rust
waits for the remaining session age and retries that request once, following the
[yt-dlp session-age workaround](https://github.com/yt-dlp/yt-dlp/pull/15709).
Original captions, cached transcripts and successful translation requests have
no artificial delay. This retry applies only to younger sessions. During the
wait, Rust supplies the reader with the remaining seconds so it displays the
YouTube limit and automatic retry countdown instead of a generic loading message.
Refreshing player metadata reuses the cached guest cookies and their age;
changing the visitor cookie resets that age.
The wait is cancellable and extraction jobs allow up to 180 seconds so the wait
does not consume the verification/network budget. Unmarked caption requests
that return 403 or 429 attempt verification once. If a verified translation
still returns 429, the reader reports the temporary limit and preserves the
original transcript for Retry. Guest cookies and age remain in memory only.

## Signed-in native playback

If the VISIONOS guest client returns `LOGIN_REQUIRED` after any configuration
refresh, the current playback attempt can ask the active watch document for
the same video. The page must be signed in and report that video as playable.
The page makes a same-origin TVHTML5 player request with its account index and
origin-bound authorization. It rejects redirects. Cookies, request headers and
visitor context stay in the document. The page sends selected stream fields,
video details, caption metadata and the public player version to Rust.

The host checks the active tab, document generation and native message origin.
Rust checks the pending attempt, video identity, playability and media hosts.
Navigation cancels the request. Only the active playback controller holds the
resulting catalog. It never seeds guest caches, downloads or speculative work.
The regular Rust playback planner and bounded-range proxy serve the native player.

For streams carrying an `n` challenge, Rust retrieves the matching public player
script from a fixed YouTube path without account headers. It retains only the
latest public revision in memory. The network-disabled
player renderer runs the bundled solver and returns a correlated signature.
Only matching challenges are replaced. Other signed query bytes are preserved.
The TV client and player variant follow yt-dlp at `66f1f42`. The bundled
`scripts/vendor/yt-solver.cjs` adapts its Unlicense EJS 0.9.0 solver with the
non-browser environment setup removed. The solver is separate from the page
bridge and the token renderer.

Streams that require an unsupported signature or DRM remain unavailable.
YouTube can also accept the initial indexes and reject later audio and video
ranges with HTTP 403. GoVue limits automatic recovery on signed-in streams
to one refresh until playback resumes. The viewer can retry or explicitly
choose the web player. Caption requests work independently of native playback.

When restoring reader preferences, every cached document uses the track catalog
that resolved those preferences. Cached languages saved under older catalogs
cannot leave an invisible selected track that disables the translation menu.
Page requests for cached translations use their own source document's metadata.
