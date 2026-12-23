# cartographer-chatllm

> **Deprecated (2026-12-23).** This plugin is no longer maintained and the repository is archived. It still works on
> Cartographer 0.33 with astrolabe 0.3 or 0.4, but it will get no fixes or new features. If you need its retrieval loop,
> prompts or chat page, copy them into your own plugin (MIT license).

Chat with a Cartographer KB from the Atlas, with the LLM models that the
**astrolabe** plugin serves (local Ollama models, and optionally OpenAI Responses models).
Answers come from the KB's own pages: the plugin searches the KB, reads the best pages and has the model answer from
them only, citing each page as `[[id]]`.

> The chat page uses the Atlas *plugin page* (`page/`, `tool(..., atlas=True)`, pin key `atlas_page`, protocol v2),
> which arrives with Cartographer 0.33.0.

## Requirements

- Cartographer 0.33.0 or later (server scripts and the Atlas plugin page).
- **astrolabe** `>=0.3.0 <1.0.0`, pinned on the **same KBs**: this plugin has no network access of its own and reaches
  the models only through `plugins.call("astrolabe", ...)`. The server refuses to start when the dependency is not
  pinned in range.

## What it adds

| Kind | Name | Does |
|---|---|---|
| tool (atlas page) | `cartographer_chatllm_ask` | Answers a question about the KB it is called on, from its pages. |
| tool (atlas page) | `cartographer_chatllm_models` | Lists the chat models the page can pick (astrolabe's, embedding models left out). |
| export | `ask` | The same as the tool, for other server plugins (`plugins.call("cartographer-chatllm", "ask", {...})`). |
| atlas page | `page/` | The chat, in the Atlas's Extensions group. |

`ask` takes `messages` (`[{role: user|assistant, content}]`, the last one the user's question), and optionally `model`
and `think`. It returns `{answer, sources: [{id, title}], queries, model, backend, rounds, usage}`. How it works:
[docs/how-it-works.md](docs/how-it-works.md).

## Server setup

```sh
cartographer plugin vendor <git-url-or-folder> --to /srv/cartographer/plugins --side server
cartographer plugin vendor <git-url-or-folder> --to /srv/cartographer/plugins --side atlas
```

```yaml
plugins:
  astrolabe:
    digest: <...>
    kbs: [kb-a]
    # ... astrolabe's own keys (allow_private_hosts, call_timeout, settings)
  cartographer-chatllm:
    digest: <printed by plugin vendor>
    kbs: [kb-a]            # the KBs it answers about; astrolabe must be pinned on them too
    call_timeout: 5m       # the whole chain (searches, 2-3 model calls) runs within it
    atlas_page: true       # serve the chat page in the Atlas
    settings:
      planner_model: gemma4:12b   # optional: a small model for the searches makes each question quicker
```

Restart the server. The page appears in the Atlas under Extensions → Chat LLM and works on the KB picked in the top
bar.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `max_rounds` | `2` | Search rounds at most; with 2 the model judges the first pages and may ask for more searches once. |
| `search_limit` | `6` | Results read from each search. |
| `max_pages` | `6` | Pages handed to the model at most. |
| `max_context_chars` | `24000` | Characters of page text handed to the model, shared among the pages. |
| `history_turns` | `6` | Earlier question-answer pairs sent with a new question. |
| `num_ctx` | `16384` | Context window asked of Ollama models; 0 leaves Ollama's default (too short). |
| `answer_model` | `""` | Model of the answer when the page names none; empty is astrolabe's default. |
| `planner_model` | `""` | Model that writes the searches and judges the pages; empty is the answer's model. |

## Limits

- **One plugin call at a time per server process**: while a question is being answered, other plugin calls (an agent
  calling astrolabe, another chat) wait, and fail `busy` past their `call_timeout`.
- **No streaming**: the answer arrives whole; the page shows the elapsed time meanwhile.
- **The conversation lives in the page's memory**: the page runs sandboxed on an opaque origin, which has no storage,
  so a reload or a change of KB starts a new chat.
- **Citations are not links**: the page cannot ask the Atlas to open a page yet; ids are shown as labels.
- **Keyword search**: retrieval uses the KB's `search` tool (full text). The planner writes keyword queries for it.
- One KB per call: a server tool reaches only the KB it is called on.

## License

MIT
