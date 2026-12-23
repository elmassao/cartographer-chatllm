# Changelog

## Deprecated (2026-12-23)

- The plugin is deprecated and the repository archived; 0.2.0 is the last version.

## 0.2.0 (2026-12-17)

- The page speaks the Atlas page protocol v2 of Cartographer 0.33.0: it posts `cartographer:ready`, calls with
  `{id, tool, args}`, reads `{id, result}` / `{id, error: {message}}` and follows theme changes sent on the port.
- A long conversation is trimmed (oldest turns first) to fit the 64 KiB message limit.
- Needs Cartographer `>=0.33.0`.

## 0.1.0 (2026-12-15)

- First version: `ask` and `models` tools (atlas page), `ask` export, the chat page in the Atlas.
- Guided retrieval loop: plan keyword queries, search and read pages within a budget, judge and search again, answer
  citing `[[id]]`.
- Needs astrolabe `>=0.3.0 <1.0.0` pinned on the same KBs, and the Atlas plugin page family for the page.
