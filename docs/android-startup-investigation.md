# Android startup investigation — 2026-11-30

Tested the ARM64 release APK on a dedicated Android 36 x86-64 emulator using ARM
translation, SwiftShader, and WebView 133.0.6943.137. This provider did not support
the existing HTTP/3 connection hints. These timings do not predict phone timings.
The phone and its browser data were untouched.

Each batch used two warmups followed by cold processes with browser data preserved.
The installed APK's SHA-256 was verified. No builds ran during these captures.
There were 45 accepted launches in the batches below; lifecycle-interrupted or
incomplete captures were retained separately and excluded.

| APK / experiment, in capture order | Runs | Median navigation start | Median uncovered content draw |
| --- | ---: | ---: | ---: |
| Original | 6 | 1.028 s | 4.050 s |
| Async provider initialization | 6 | 1.022 s | 3.979 s |
| In-memory initial tab snapshot | 6 | 0.955 s | 4.105 s |
| Static browser scripts in APK assets | 6 | 1.038 s | 2.703 s |
| Original, repeated | 6 | 1.010 s | 2.658 s |
| Prepare first WebView after first window draw | 6 | 0.982 s | 3.701 s |
| Original, repeated | 3 | 0.954 s | 2.621 s |
| Prepare first WebView immediately after starting Rust | 6 | 0.992 s | 2.667 s |

All times start at Activity creation, excluding process creation before `onCreate`.
These were exploratory batches rather than randomized comparisons. Cache, network,
page, and emulator scheduling variation prevent attributing total-time differences
to a candidate. In particular, the apparent asset improvement disappeared when
the original APK was repeated. All five experiments were reverted.

Preparing the first WebView eliminated its roughly 0.11 s construction cost at
browser mount, but moved work earlier. The last candidate delayed first window
draw to 0.513 s versus 0.405 s in the preceding original batch, without advancing
navigation. Removing a step's local duration did not remove it from startup.

In the final original batch, the median interval from navigation to uncovered
content was 1.671 s. Main-document connection/response time, page execution, paint,
and visual confirmation remain on that path. Resource loading and execution can
overlap; the milestone intervals are not a list of wholly serial operations.
Keep the existing contentful-paint/page-finished and visual-state readiness checks;
advancing the cover alone can expose a blank page.

The retained change is the emulator runner documented in
[native-shell/README.md](../native-shell/README.md). It saves APK identity,
environment metadata, traces, phase timings, rejected attempts, and settled
screenshots. Repeat the original APK after candidates and inspect the page itself
before accepting timing changes. Local capture batches are under
`.cache/startup/emulator/private-*`.

Validation: `npm run check` passed, release builds passed, and the runner's emulator
and package guards were verified without contacting ADB. The final runner was also
exercised against the emulator with screenshot capture enabled.

## Deferring inactive feature requests

A subsequent experiment deferred downloads and queue display snapshots until the
browser's first native event, and loaded the Settings catalog when its screen
opened. A separate activation request kept background downloads starting promptly.

| APK, in capture order | Valid runs | Median navigation start | Median uncovered content draw |
| --- | ---: | ---: | ---: |
| Original before | 6 | 1.047 s | 3.576 s |
| Deferred display requests | 6 | 1.045 s | 2.737 s |
| Original after | 6 | 1.066 s | 2.777 s |

Traces confirmed that deferred display work followed navigation, and lock
contention decreased. Navigation did not advance measurably. The original APK's
repeat batch approached the candidate's content time, so these captures do not
establish an overall improvement. The experiment was reverted, including the
activation operation. Local batches use the `deferred-*` labels.

Three locked-screen attempts before the first control batch were rejected. The
runner now wakes the emulator and requests keyguard dismissal before warmups.

## Release optimization experiment

The native app is a separate Cargo workspace, so the root workspace's release
settings did not apply. The tested release profile used one codegen unit, ThinLTO,
and optimization level 3. The experiment explicitly selected only `cdylib`
using [Cargo's crate-type override](https://doc.rust-lang.org/cargo/commands/cargo-rustc.html).
The manifest retains `rlib` for the iOS launcher. The combined output
caused LTO to be omitted; this behavior is documented in the
[upstream issue](https://github.com/rust-lang/rust/issues/51009). The final compiler
command was checked for `--crate-type cdylib` and `-C lto=thin` before measurement.

| Artifact | Original bytes | Optimized bytes | Reduction |
| --- | ---: | ---: | ---: |
| Stripped ARM64 native library | 71,898,064 | 62,334,640 | 13.3% |
| Isolated test APK | 102,286,844 | 92,718,588 | 9.4% |

The first profile build still emitted both library types and only applied the
codegen-unit change; it is not presented as a ThinLTO measurement. The corrected
APK and the normal preview release script produced byte-identical native libraries.
The optimized APK displayed the expected home page, opened Chat, and returned to
the retained browser with Back. iOS was not built in this investigation.

Release linking is expensive. The page bundler also rewrote identical generated
JavaScript files, invalidating Rust's `include_str!` dependencies on every build.
It now preserves files whose contents match. Black-box checks verified creation of
missing outputs, unchanged bytes and timestamps on repeat builds, and regeneration
after a changed input. A repeated normal release build then reused Rust artifacts
in 0.31 s and completed Gradle successfully without recompilation. Source edits
still incur the optimized link.

| APK, in capture order | Valid runs | Median navigation start | Median uncovered content draw |
| --- | ---: | ---: | ---: |
| Original before | 6 | 1.010 s | 2.656 s |
| One codegen unit + actual ThinLTO | 6 | 1.176 s | 3.122 s |
| Original after | 6 | 1.054 s | 3.721 s |

The optimized build delayed navigation by 122–166 ms relative to both controls.
Overall content times again varied with the page/network path. The release profile
and crate-type change were reverted despite their binary-size benefit. The bundler
cache fix was retained. Local comparison batches use the `lto-*` labels.

## Connection warmup using a static document

A separate, JavaScript-disabled WebView loaded a static document containing only
a fixed YouTube preconnect hint after the first window draw. It used the original
Rust binary, left the real browser's document/token binding intact, and was closed
before the cover was removed. Traces confirmed the hint document loaded before
the real navigation.

| APK, in capture order | Valid runs | Median navigation start | Median uncovered content draw |
| --- | ---: | ---: | ---: |
| Original before (last LTO control) | 6 | 1.054 s | 3.721 s |
| Static-document warmup | 6 | 1.052 s | 3.015 s |
| Original after | 6 | 1.109 s | 3.364 s |

The real navigation still reported connection establishment in all six candidate
captures: 469–717 ms, including TLS. This did not demonstrate connection reuse.
Its median connection time was 554 ms, between the controls' reported medians of
418 ms and 720 ms. Server response waits stayed around 273–277 ms across batches.
The page-time differences therefore do not establish a preconnect improvement.
The additional WebView and Activity changes were reverted. Local batches use
`preconnect-*` labels, alongside the preceding `lto-control-after` batch.

The retained changes from these investigations are the repeatable emulator
profiler and the page-bundler cache fix. No startup ordering, readiness, compiler
profile, background download, or extra-WebView experiment is included in the final
app. Timings are exploratory emulator measurements; physical-device performance
has not been established by these trials.

Final validation passed with the original app/compiler settings restored: the
normal ARM64 preview release script built successfully, and an unchanged repeat
reused Rust artifacts in 0.48 s and completed Gradle in 972 ms. Repository checks,
browser tests, lint, CLI guard checks, and bundler regeneration checks passed. The
dedicated emulator and private ADB server were stopped. The three later trials
added 48 accepted cold launches; the rejected locked-screen attempts remain in
their capture batch for inspection.
