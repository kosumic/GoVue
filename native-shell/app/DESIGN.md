# Shared native controls

## Web video startup

The watch page shows the selected video's thumbnail inside the player while
the first frame loads. A white ring turns once per second over a dimmed image
in both themes. Reduced motion keeps the ring still. The cover accepts no
input and disappears immediately on the first frame, error, or navigation.
Buffering and seeking after startup use YouTube's own controls.

## Learning card caption controls

The native card surface owns a bounded, scrollable caption footer in chat and
Practice. Each referenced caption shows its timestamp, Listen, and Open
original. The footer does not reveal caption text, which could spoil listening
exercises. Generated game content keeps its own viewport; the footer uses the
existing theme and shared buttons. Rust owns caption validation, playback,
source navigation, and cancellation. Buttons retain semantic names and keyboard
activation; timestamp labels wrap at phone widths.

| Change | Motion and feedback | Reduced motion |
| --- | --- | --- |
| Listen/Open original press, hover, focus | Shared ghost button wash, ring, and press scale, existing 150ms duration | Immediate feedback, no scale |
| Audio preparing/playing/error | Existing caption audio status and Stop control; immediate status updates reflect playback | Same status updates |
| Card opens, closes, expands, or swipes away | Existing card lifecycle; footer mounts with the card and audio stops on disposal | Existing reduced-motion behavior |
| Caption footer scroll | Direct native scrolling; no extra animation | Direct scrolling |

There is no new selection animation or continuous visualizer. Verify controls,
label wrapping, footer bounds, and light/dark appearance on Android first.

Verification on 2026-11-30: `npm run check`, native formatting, Android release
Clippy with warnings denied, and ARM64 release compilation/packaging passed.
The physical Pixel 9 Pro rejected the preview update with
`INSTALL_FAILED_UPDATE_INCOMPATIBLE` because its installed preview has a
different signing certificate. That installation was preserved. The new footer's
radius, typography, spacing, alignment, light/dark colors, hover/pressed states,
motion, keyboard, accessibility, and playback remain unverified on device; build
checks do not establish those visual or interaction results. iOS was not run.

GoVue targets Android and iOS. Shared controls live in `src/ui.rs` and use
`nsh-longbridge` over NSH's semantic controls. Keep the existing neutral video
browser palette, system type, Lucide-style SVG paths, and compact toolbars.
Theme colors and control geometry are defined centrally; Longbridge derives
hover, pressed, focus, disabled, and checked states from those tokens.

Buttons use the ghost variant for toolbar commands. Icon buttons have accessible
names. Use touch targets of at least 48dp on Android and 44pt on iOS, including
hit slop in existing compact toolbars. Settings and download switches are
controlled by their existing state owners; their whole labeled row toggles them.
Sliders expose their bounded values to keyboard and accessibility input as well
as touch. Do not wrap an interactive switch in another pressable.

## Motion inventory for the component migration

The About panel uses the identity, sections, resource links and license entry
from `nsh-about`. Resource rows use the component’s theme-driven press and
focus feedback. Its color transition honors reduced motion. GoVue owns back
navigation, the share sheet, update status and diagnostics.
The wallet Tip Jar opens with the native accordion transition and honors
reduced motion. Selecting a token and network updates its recipient, QR code
and copy feedback together.

Android verification covered the About layout in light and dark. Text fit
the resource rows, the share action stayed beside the repository link, and
the wallet choices and copy button fit the phone width. On a Pixel 9 Pro,
both QR codes decoded to their displayed recipients. Switching networks
cleared the copy status, both copy buttons requested a clipboard write, and
the license entry opened the offline catalog. The dark review prompted a
light backing for the black app mark. Its appearance in the final Android
build still needs a device recheck. Keyboard, hover, reduced-motion
timing and iOS were outside this device run.

| Surface/change | Tool and tokens | Reduced motion |
| --- | --- | --- |
| Shared toolbar button press/release | Longbridge press scale and color transitions, `duration` (150ms), derived `duration-fast` | No scale; immediate state feedback |
| Button hover/focus/disabled | Longbridge token-derived wash, ring, and opacity | Immediate state feedback |
| Extension and download setting toggled | Longbridge switch track color and thumb transform, `duration` | Thumb and color change immediately |
| Haptic strength and subtitle size dragged | Longbridge slider follows the gesture directly; existing state owns the value | Direct positioning, no extra motion |
| Slider keyboard/accessibility change | Longbridge slider and focus ring; bounded stepped value | Immediate value update |

Existing page navigation, panels, changing playback glyphs, streaming replies,
and browser/player surfaces retain their current lifecycles. This migration
does not add page transitions or new asynchronous/loading states. Verify the
controls in light and dark, including disabled actions and reduced motion, on
Android first and then iOS when an Apple build host is available.

## Transcript safe area

The transcript's opaque surface and lower scroll viewport cover the bottom
gesture area occupied by the retained browser. Safe-area space belongs to the
list's scrollable content, so the viewport has no fixed empty band cutting off
captions above the gesture bar. Only the lowest language pane receives that
content padding. Fullscreen and PiP use their existing zero inset. Insets follow
layout directly, including rotation; this correction adds no animated transition
or motion token.

Verify a mid-caption scroll position at the physical bottom edge as well as the
final caption. The lower list's viewport reaches the window bottom; its safe
padding scrolls with the final row.
The user confirmed the corrected bottom edge on the physical Pixel 9 Pro after
installing the updated release.

Verified the ARM64 release on the connected Pixel 9 Pro on 2026-11-30.
The dark loading and loaded surfaces cover the gesture area. Both languages
scroll independently; the final English caption remains fully readable above
the gesture bar. A partially visible next row at a pane edge is scrollable
content, not lost text.

Radius, spacing, and alignment retain the existing controls. The heading now
uses the existing single-line truncation treatment at narrow widths. Color
comes from the existing background token. Refresh, loading/disabled actions,
and manual scrolling were exercised; hover does not apply to this touch check.
Inset changes follow layout directly and add no motion. Light appearance,
full keyboard/screen-reader operation, and iOS were not exercised in this check.

## Verification

Reviewed the ARM64 preview release on an Android 36 Pixel 9 Pro emulator on
2026-11-30. The Extensions interface exercised the shared buttons, switches,
and slider. Screenshots are local build artifacts under `../android/build/`.

| Finishing group | Evidence |
| --- | --- |
| Radius | Reviewed button, switch, and slider silhouettes in light and dark |
| Typography | Labels and descriptions remain readable at 100% and 130% text size |
| Spacing and alignment | Shared label and track lanes; toolbar frames measured at 48dp; slider fill and thumb align |
| Color and surfaces | Light and YouTube-selected dark appearance use the same semantic tokens as the surrounding app |
| Hover | Not applicable to this mobile touch review |
| Pressed and other states | Toolbar activation, checked/unchecked switch rendering, whole-row toggling, and slider dragging exercised |
| Motion | Switch interaction exercised with Android animations disabled; slider tracks the drag directly; precise animation timing not measured |
| Accessibility and keyboard | Named button, switch, and seek-bar roles and switch checked state confirmed in the native accessibility tree; controls report focusable; full keyboard-only and TalkBack runs remain unverified |
| Navigation | Reset confirmation opens and cancels; Back reveals the retained browsing page |

`npm run check`, formatting, Android Clippy with warnings denied for the app
and runtime, and the Android release build passed. iOS and the individual
download-confirmation and subtitle-editor workflows were not exercised in this
environment; their controls share the reviewed UI layer and compile in the
Android release.
