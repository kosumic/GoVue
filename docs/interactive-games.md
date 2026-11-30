# Interactive chat games

The assistant can call `create_interactive_game` to create a playable HTML card
in its reply. There is no registry of game types. The model supplies HTML, CSS,
presentation JavaScript, and declarative rules interpreted by Rust.

For a new game, the assistant is instructed to explain its approach before
generating it and use `update_plan` for work with several steps. The checklist
updates in place, and short progress messages remain in the conversation.
Simple questions and small follow-ups can skip planning. Updates depend on the
selected model; an initial reasoning or network wait may still occur.

**Generating exercise…** means the model is still writing the tool arguments;
**Validating exercise…** means the host is checking and saving the game.
Stopping or failing a response preserves unfinished plan steps. Completing a
response never automatically checks them off.

Open a card with **Play game**, or **Continue game** after making progress. Only
one card runs at a time. Expand it for more space; closing, expanding, or reloading
an interface preserves its Rust state. Game audio pauses the main video and stops
when the interface closes or the app enters the background.

## Practice saved games

Open **Practice** from the conversation sidebar to review saved games as swipeable
activities. **Review all** starts a finite session; **Continue** resumes the saved
queue. Drag anywhere on the card left for **Forgot** and right for **Know**, or
use the matching buttons. The card follows your finger; releasing a short drag
springs it back. Horizontal drags starting on game content or buttons move the
card, while taps and vertical scrolling stay with the generated game.
**Undo** restores the previous swipe and rating.
Games control their own answer reveals and interactions.

Use the pencil beside a library entry or in the card header to rename an
activity. Names are trimmed, limited to 120 characters on one line, and shared
with chat. Renaming preserves the activity's answers, source, review queue and
ratings.

The assistant can use `list_interactive_games` to search saved names or source
titles across chats, including deleted chats. Results are paginated with
`offset` and `limit` (default 20, maximum 50); `nextOffset` identifies another
page. `read_interactive_game` accepts a returned `gameId` and provides its
current name, original definition and rules, captions, source, state, rating
and recent actions. Reading does not start a session or change progress.

New games are saved to the independent native Practice library. Existing chat
games are imported when opening Practice, and retained when deleting their chat.
Game state is shared between chat and Practice. Closing or restarting the app
preserves the queue, ratings, and activity state. **Restart activity** resets its
rules to their initial state. The results screen offers forgotten activities or
another session. Reviews do not automatically send messages to the assistant.

Games with an original video show **Open original**, including a timestamp when
available. The optional tool field `sourceCueId` selects a validated caption for
this link, even for activities without audio; otherwise the first selected audio
caption supplies the timestamp. Source identity and caption timing are frozen
with the game. Source links reuse the app's video tab and preserve Practice
progress for returning.

In both chat and Practice, the native activity surface automatically displays
each selected caption with **Listen** and **Open original** buttons. Generated
HTML does not need to implement these controls. The source caption is also
included in the audio selection when it has a valid bounded range, even if
`cueIds` is empty. Captions without such a range keep their source link. These
defaults apply to vocabulary and grammar examples without a special user prompt.

## Definition

The tool accepts `title`, `html` (a body fragment), `css`, `script`, `rules` (a
JSON-encoded string), `cueIds` (an array), and optional `sourceCueId`. At most 24
distinct audio captions may be selected, including the source caption.
Transcript context labels each
caption `cue-N`, where N is its zero-based normalized caption index. Selected
caption text and timing are copied into the saved game, independently of the
bounded transcript cache.

Use semantic buttons, visible labels, and the theme variables `--background`,
`--ink`, `--muted`, `--accent`, and `--raised`. The inline activity is 400px high.
Caption controls share that space; generated content scrolls within its remaining
viewport. The native controls show timestamps rather than caption text to avoid
revealing exercise answers. Use `textContent` for caption and user text.

```js
game.onState(state => {
  document.querySelector('#answer').textContent = state.selected.join(' ');
});
document.querySelector('#choice').onclick = async () => {
  try { await game.dispatch('choose', { id: 'choice-1' }); }
  catch (error) { document.querySelector('#error').textContent = error.message; }
};
document.querySelector('#listen').onclick = async () => {
  try { await game.playAudio({ cueId: 'cue-42' }); }
  catch (error) { document.querySelector('#error').textContent = error.message; }
};
```

`onState` calls back immediately and on every subsequent host update. `dispatch`
resolves to the saved state. `playAudio` replaces any pending or playing clip
and resolves when playback starts. Keep audio cards enabled so another tap can
replace the current clip. Preparation failures reject the Promise; the host shows
any later playback failures. `game.cues` contains the selected captions as
`{ id, text, start, duration }`. Scripts render state and handle DOM interactions;
Rust owns durable transitions and scoring.

## Rules

```json
{
  "initialState": { "selected": [], "correct": false },
  "actions": [
    {
      "name": "choose",
      "when": { "op": "not", "args": [
        { "op": "contains", "args": [{ "state": "selected" }, { "input": "id" }] }
      ] },
      "updates": [{ "key": "selected", "value": {
        "op": "append", "args": [{ "state": "selected" }, { "input": "id" }]
      } }]
    },
    {
      "name": "check",
      "updates": [{ "key": "correct", "value": {
        "op": "eq", "args": [{ "state": "selected" }, { "literal": ["b", "a"] }]
      } }],
      "notify": true
    }
  ]
}
```

An expression is `{ "literal": value }`, `{ "state": "key" }`,
`{ "input": "key" }`, or `{ "op": operation, "args": [expressions] }`.
Keys address top-level fields; `get` reads deeper collections. Updates run in
order against the evolving state. `when` must evaluate to `true`.

| Operation | Arguments | Result |
| --- | --- | --- |
| `eq`, `lt`, `add` | Two values | Equality, numeric comparison, addition |
| `and`, `or`, `not` | Two booleans / one boolean | Boolean result |
| `length`, `last` | Collection / array | Length / final item |
| `get` | Collection, index or key | Item, or null when missing |
| `contains` | Array, value | Membership |
| `append`, `remove`, `concat` | Array, value or array | New array |
| `slice` | Array, start, exclusive end | New array |
| `if` | Condition, true branch, false branch | Lazily evaluated branch |

Use guards to validate choice IDs and prevent submitting incomplete answers. Give
repeated word tiles separate IDs. Include undo/reset actions and understandable
feedback. Unsupported mechanics need another generic Rust operation, rather than
a game-specific native component.

Actions are serialized, revision-checked, deduplicated by recent event ID, and saved
atomically in the independent game library. Recent events are kept in a bounded
history so repeated practice does not exhaust an activity. Audio requests are recorded as `audio_requested`.
`notify: true` queues an assistant response after any current response finishes.
Every new model turn includes the latest games' states, selected captions, and
recent action histories as untrusted reference data. The interacted game is
prioritized; older events are compacted when the context budget is reached.
The creation tool completes
immediately; user interaction never leaves a model tool call open.

## Audio and runtime boundaries

Opening an activity asynchronously prepares its declared caption audio in the
shared Rust cache. Preparation checks existing files first, shares pending work
with Play requests, and does not acquire playback routes or audio focus. The
interface shows preparing, ready, or retry status while remaining usable.
Playback starts when the game requests it. Swiping away or backgrounding cancels
obsolete preparation where possible and stops playback; completed files remain
cached and late results cannot update another card.

Rust selects indexed AAC audio,
downloads its initialization and caption-overlapping fMP4 segments using bounded
requests, and serves a local HLS clip to the native player. Subsequent plays use the
cached bytes, including after restart. Caption start/end offsets limit playback;
the cache includes the complete overlapping media segments. Current captions
provide line-level timing, so games should use short spoken phrases.

The cache is limited to 64 MB, each clip to 12 MB, and each caption to 30 seconds.
Active clip routes protect cached files from eviction. Routes use opaque random
IDs, bind to loopback, and are revoked after use. Signed addresses stay in memory.

Generated content runs in an opaque-origin iframe with `sandbox="allow-scripts"`
inside a dedicated WebView. The trusted outer document keeps its bridge session
private and validates the sending frame. Child-frame messaging globals are
hidden, and the native handler rejects messages without the current session.
CSP blocks external resources, media, connections, frames and workers; navigation,
file access, popups, cookie sharing and DOM storage are disabled. The generated
interface receives only game state, selected captions, and action/audio methods.
All bridge messages and rule expressions remain untrusted and bounded in Rust.
Documents, state, rules, event counts and expression evaluation have independent
size/depth/work limits. Game failures expose native close/reload controls.
