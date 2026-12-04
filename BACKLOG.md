# Backlog

## 1. Live `Show chat` re-open bug (`player.js` / `comments.js`)

- **Symptom:** Closing Top Chat and clicking the extension's `Show chat` pill opens an empty 600px chat frame with YouTube's native `Show chat` pill still visible at the bottom; after opening/closing the `Ask` panel, clicking the native `Show chat` button can collapse the frame again.
- **Root cause (verified in Chrome on `4t4AQ15yj1M`):**
  - `ytd-live-chat-frame.setCollapsedState(false)` is a no-op on current YouTube builds (`chat.collapsed` stays `true`, `collapsed`/`hide-chat-frame` remain on the element, `#chatframe` stays `about:blank`).
  - `player.js` calls `setCollapsedState(false)` first and emits `ytlite-chat-opened` without verifying `chat.collapsed === false`.
  - `comments.js`'s `applyChatOpenedState()` skips `#show-hide-button` and manually calls `removeAttribute` on `collapsed`, `hidden`, and `hide-chat-frame`, visually expanding an empty frame while desyncing Polymer state.
- **Fix:** Prefer `chat.onShowHideChat()` when collapsed (or verify `chat.collapsed === false` and fall through to `onShowHideChat()` / `#show-hide-button button`), and stop manually stripping `collapsed`/`hidden`/`hide-chat-frame` in `comments.js`.

## 2. Cold-reload `/watch?v=...` live stream layout shift

- **Symptom:** Reloading a live stream on `/watch?v=...` renders centered initially, then shifts left once live status is detected while `#chatframe` takes ~3s to hydrate.
- **Note:** `/watch` URLs do not identify live status before `document_start`; investigate faster signal hydration or keeping sidebar hidden until `#chatframe` renders if desired.
