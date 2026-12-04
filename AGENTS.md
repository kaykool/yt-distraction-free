# AGENTS.md — YT Lite

- **Pre-merge Gate**: Run `bun run verify`; pass a `/live` URL when modifying live-chat, replay, or sidebar panel logic.
- **Signal Precedence**: Rank navigation `playerResponse` > `MAIN`-world flags (`data-ytlite-live`, `data-ytlite-replay`) > unflagged `conversationBar`/DOM. Never mark provisional signals `definitive = true` or let mismatched/missing `video-id` override URL state.
- **API & Cohesion**: Pass explicit options objects instead of overloaded booleans, and extract shared helpers across parallel handlers.
- **Audio-Only Rationale**: Suppress video via `144p` (`tiny`) + hidden `<video>` CSS rather than blocking media segments, which starves `#movie_player`'s buffer monitor.
