# How it works

## The pieces

```
Atlas (browser)                       Meridian (server)
┌──────────────────────────┐          ┌──────────────────────────────────────────┐
│ PluginPage (Atlas code)  │  POST    │ /api/ui/v1/kbs/<kb>/plugins/<p>/call     │
│   relay ◄── MessagePort ─┼────────► │   → cartographer_chatllm_ask (caller's   │
│   iframe sandbox         │          │     principal, audit, read-only)         │
│   page/ (this plugin)    │          │       ├─ kb.call search / concept_read   │
└──────────────────────────┘          │       └─ plugins.call astrolabe chat ──► Ollama / Responses
                                      └──────────────────────────────────────────┘
```

- **The page** (`page/index.html`, `app.js`, `style.css`) is served with `Content-Security-Policy: sandbox
  allow-scripts; connect-src 'none'; ...`: an opaque origin, no network, no storage, no access to the Atlas. It posts
  `{type: "cartographer:ready", version: 2}` to the Atlas, gets a `MessagePort` in the `cartographer:init` answer
  (with the KB and the theme) and sends `{id, tool, args}` over it; the Atlas relays each call to the server with its
  own session and answers `{id, result}` or `{id, error: {message}}`. Theme changes arrive on the same port as
  `{type: "cartographer:theme", theme}`. A message is at most 64 KiB, so the page drops the oldest turns of a long
  conversation before sending it.
- **The tools** `ask` and `models` are registered `atlas=True` (read-only): the only ones the page can reach. The relay
  runs them as the signed-in user's ordinary tool call.
- **The models** are astrolabe's: every model call is `plugins.call("astrolabe", "chat", ...)`, under astrolabe's own
  pin and permissions.

## The guided loop of `ask`

astrolabe has no tool calling, so the script drives retrieval and the model only writes text or JSON:

1. **Plan.** The planner model gets the question (with the recent turns, to resolve "and that one?") and returns
   `{"queries": [...]}`: 1 to 3 short keyword queries, as JSON (`format` = a JSON schema, `think: false`). If the answer
   is not usable JSON, the question's longest words become the query.
2. **Retrieve.** Each query runs through the KB's `search`; hits are interleaved by rank (best of each query first),
   deduplicated, and read with `concept_read` until `max_pages` or `max_context_chars` (each page gets an equal share;
   longer bodies are truncated).
3. **Judge** (when `max_rounds` > 1 and there is budget left). The planner sees the titles and the start of each page
   read and returns `{"enough": bool, "queries": [...]}`; new queries run one more retrieval round.
4. **Answer.** The answer model gets a fixed system prompt (answer only from the pages, cite `[[id]]`, say when the KB
   does not say it, answer in the question's language), the recent turns, and the pages with the question. The pages
   handed over are the `sources` of the result.

A question costs 2 or 3 model calls. With a large local model the planner calls dominate: set `planner_model` to a
small model to make each question quicker.

## Errors

Starlark has no `try`: an error of astrolabe (endpoint down, unknown model, timeout) fails the whole call, and the page
shows its message with a Retry button. A `busy` error means another plugin call held the server's single plugin slot
for longer than this plugin's `call_timeout`.
