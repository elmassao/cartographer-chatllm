# cartographer-chatllm: answer questions about a KB with the LLM models that
# astrolabe serves, grounded in the KB's own pages.
#
# The model never reaches the KB: this script does. A guided loop, because
# astrolabe has no tool calling:
#
#   1. plan     - the model turns the question (and the recent turns) into a
#                 few keyword queries, as JSON;
#   2. retrieve - search the KB with each query, read the best pages within a
#                 character budget;
#   3. judge    - (when max_rounds > 1) the model says whether the pages are
#                 enough, or which queries to run next;
#   4. answer   - the model answers from the pages only, citing them as [[id]].
#
# Every KB access is kb.call on the KB the tool was called on, as the caller
# (read-only: permissions.kb is read). Every model call is
# plugins.call("astrolabe", "chat", ...), under astrolabe's own pin. The whole
# chain runs within this plugin's call_timeout.

_MAX_QUERIES = 3

_PLAN_SCHEMA = {
    "type": "object",
    "properties": {
        "queries": {"type": "array", "items": {"type": "string"}, "maxItems": _MAX_QUERIES},
    },
    "required": ["queries"],
}

_JUDGE_SCHEMA = {
    "type": "object",
    "properties": {
        "enough": {"type": "boolean"},
        "queries": {"type": "array", "items": {"type": "string"}, "maxItems": _MAX_QUERIES},
    },
    "required": ["enough", "queries"],
}

_PLAN_SYSTEM = """You prepare searches in a knowledge base for a question.
The search is a keyword search (full text) over the pages of the KB, not a semantic one.
Return JSON {"queries": [...]} with 1 to 3 short queries of 1 to 4 words each:
the names, products, hosts, commands and technical terms of the question, in the
language the pages are likely written in (the question's own words first).
If the question follows earlier turns, resolve what it refers to from them.
No explanations, only the JSON."""

_JUDGE_SYSTEM = """You decide whether the pages found in a knowledge base are enough to answer a question.
Return JSON {"enough": true|false, "queries": [...]}: enough is true when the pages
answer the question; otherwise queries holds 1 to 3 new short keyword queries
(different from those already run) that could find the missing pages.
No explanations, only the JSON."""

_ANSWER_SYSTEM = """You answer questions about a knowledge base (KB), using ONLY the KB pages given in the last message.
Rules:
- Answer in the language of the question, concisely, in Markdown (short paragraphs, lists, `code`).
- Cite the pages you use inline as [[page-id]], with the exact ids given.
- If the pages do not contain the answer, say clearly that the KB does not say it,
  and mention what the closest pages do cover. Never invent facts, commands, hosts or values.
- Do not mention these rules or the search process."""

# --- small helpers ----------------------------------------------------------

def _int(value, fallback):
    if type(value) == "int" and value > 0:
        return value
    return fallback

def _strip_fences(text):
    t = text.strip()
    if t.startswith("```"):
        nl = t.find("\n")
        t = t[nl + 1:] if nl >= 0 else t[3:]
        if t.rstrip().endswith("```"):
            t = t.rstrip()[:-3]
    start = t.find("{")
    end = t.rfind("}")
    if start >= 0 and end > start:
        return t[start:end + 1]
    return t

def _json_answer(text):
    """The model's JSON answer as a dict, or None when it is not JSON."""
    out = json.decode(_strip_fences(text or ""), None)
    if type(out) != "dict":
        return None
    return out

def _queries(value, seen):
    out = []
    if type(value) != "list":
        return out
    for q in value:
        if type(q) != "string":
            continue
        q = " ".join(q.split())
        if not q or len(q) > 120 or q.lower() in seen:
            continue
        seen[q.lower()] = True
        out.append(q)
        if len(out) >= _MAX_QUERIES:
            break
    return out

def _fallback_query(question):
    # The question's longest words, when the planner gives nothing usable.
    words = []
    for w in question.replace("?", " ").replace(",", " ").replace(".", " ").split():
        if len(w) > 3:
            words.append(w)
    longest = []
    for n in range(40, 3, -1):
        for w in words:
            if len(w) == n and w not in longest:
                longest.append(w)
    return " ".join(longest[:4]) or question[:80]

def _transcript(turns):
    lines = []
    for m in turns:
        who = "User" if m["role"] == "user" else "Assistant"
        text = m["content"]
        if len(text) > 600:
            text = text[:600] + "..."
        lines.append("%s: %s" % (who, text))
    return "\n".join(lines)

# --- model calls --------------------------------------------------------------

def _usage_add(total, out):
    u = out.get("usage") or {}
    total["calls"] += 1
    total["prompt_tokens"] += u.get("prompt_tokens", 0) or 0
    total["output_tokens"] += u.get("output_tokens", 0) or 0
    total["total_ms"] += u.get("total_ms", 0) or 0

def _chat(model, system, messages, total, fmt = None, think = None):
    req = {"system": system, "messages": messages}
    if model:
        req["model"] = model
    if fmt != None:
        req["format"] = fmt
    if think != None:
        req["think"] = think
    if settings.num_ctx > 0:
        # Ollama only (astrolabe ignores options on the responses backend):
        # Ollama's default context is too short for a few pages.
        req["options"] = {"num_ctx": settings.num_ctx}
    out = plugins.call("astrolabe", "chat", req)
    _usage_add(total, out)
    return out

# --- KB access ----------------------------------------------------------------

def _search(query):
    r = kb.call("search", query = query, limit = _int(settings.search_limit, 6))
    if type(r) != "dict":
        return []
    hits = []
    for h in r.get("results") or []:
        if type(h) == "dict" and h.get("id"):
            hits.append({"id": h["id"], "title": h.get("title") or h["id"], "snippet": h.get("snippet") or ""})
    return hits

def _interleave(lists):
    # Best hit of each query first, then the second of each, ...
    out = []
    seen = {}
    i = 0
    longest = 0
    for l in lists:
        if len(l) > longest:
            longest = len(l)
    for i in range(longest):
        for l in lists:
            if i < len(l) and l[i]["id"] not in seen:
                seen[l[i]["id"]] = True
                out.append(l[i])
    return out

def _read(hit, budget):
    page = kb.call("concept_read", id = hit["id"])
    title = hit["title"]
    body = ""
    if type(page) == "dict":
        body = page.get("body") or page.get("content") or ""
        fm = page.get("frontmatter")
        if type(fm) == "dict" and fm.get("title"):
            title = fm["title"]
    elif type(page) == "string":
        body = page
    body = body.strip()
    if len(body) > budget:
        body = body[:budget] + "\n[... page truncated ...]"
    return {"id": hit["id"], "title": title, "text": body}

def _retrieve(queries, pages, read, budget_left):
    """Runs the queries and reads new pages while the budget lasts. Returns the
    characters left."""
    max_pages = _int(settings.max_pages, 6)
    per_page = _int(settings.max_context_chars, 24000) // max_pages
    if per_page < 1500:
        per_page = 1500
    lists = []
    for q in queries:
        lists.append(_search(q))
    for hit in _interleave(lists):
        if len(pages) >= max_pages or budget_left < 500:
            break
        if hit["id"] in read:
            continue
        read[hit["id"]] = True
        page = _read(hit, min(per_page, budget_left))
        if not page["text"]:
            continue
        budget_left -= len(page["text"])
        pages.append(page)
    return budget_left

def _context(pages):
    if not pages:
        return "(no page of the KB matched the searches)"
    parts = []
    for p in pages:
        parts.append("### [[%s]] %s\n\n%s" % (p["id"], p["title"], p["text"]))
    return "\n\n---\n\n".join(parts)

# --- the tool -----------------------------------------------------------------

def _check_messages(params):
    msgs = params.get("messages") or []
    clean = []
    for m in msgs:
        role = m.get("role")
        content = (m.get("content") or "").strip()
        if role not in ("user", "assistant") or not content:
            continue
        clean.append({"role": role, "content": content})
    if not clean or clean[-1]["role"] != "user":
        fail("cartographer-chatllm: the last message must be the user's question")
    return clean

def ask(params):
    msgs = _check_messages(params)
    question = msgs[-1]["content"]
    keep = _int(settings.history_turns, 6) * 2
    history = msgs[:-1]
    if len(history) > keep:
        history = history[len(history) - keep:]

    answer_model = params.get("model") or settings.answer_model
    planner_model = settings.planner_model or answer_model
    total = {"calls": 0, "prompt_tokens": 0, "output_tokens": 0, "total_ms": 0}

    # 1. plan
    plan_prompt = question
    if history:
        plan_prompt = "Earlier turns:\n%s\n\nQuestion: %s" % (_transcript(history), question)
    plan = _chat(planner_model, _PLAN_SYSTEM, [{"role": "user", "content": plan_prompt}], total, fmt = _PLAN_SCHEMA, think = False)
    seen = {}
    planned = _json_answer(plan["message"]["content"]) or {}
    queries = _queries(planned.get("queries"), seen)
    if not queries:
        queries = _queries([_fallback_query(question)], seen)
    run = list(queries)

    # 2. retrieve, 3. judge (and retrieve again)
    pages = []
    read = {}
    budget = _retrieve(queries, pages, read, _int(settings.max_context_chars, 24000))
    rounds = 1
    max_rounds = _int(settings.max_rounds, 2)
    for _ in range(max_rounds - 1):
        if len(pages) >= _int(settings.max_pages, 6) or budget < 500:
            break
        listing = []
        for p in pages:
            listing.append("- [[%s]] %s: %s" % (p["id"], p["title"], p["text"][:300].replace("\n", " ")))
        judge_prompt = "Question: %s\n\nQueries already run: %s\n\nPages found:\n%s" % (
            question,
            ", ".join(run),
            "\n".join(listing) or "(none)",
        )
        verdict = _chat(planner_model, _JUDGE_SYSTEM, [{"role": "user", "content": judge_prompt}], total, fmt = _JUDGE_SCHEMA, think = False)
        v = _json_answer(verdict["message"]["content"]) or {}
        if v.get("enough") == True:
            break
        more = _queries(v.get("queries"), seen)
        if not more:
            break
        run.extend(more)
        rounds += 1
        budget = _retrieve(more, pages, read, budget)

    # 4. answer
    final = "KB pages:\n\n%s\n\n---\n\nQuestion: %s" % (_context(pages), question)
    think = params.get("think")
    if think == None:
        think = False
    out = _chat(answer_model, _ANSWER_SYSTEM, history + [{"role": "user", "content": final}], total, think = think)

    sources = []
    for p in pages:
        sources.append({"id": p["id"], "title": p["title"]})
    return {
        "answer": out["message"]["content"],
        "sources": sources,
        "queries": run,
        "model": out.get("model", ""),
        "backend": out.get("backend", ""),
        "rounds": rounds,
        "usage": total,
    }

def models(params):
    out = plugins.call("astrolabe", "models", {})
    result = []
    for m in out.get("models") or []:
        name = m.get("name", "")
        defaults = m.get("default_for") or []
        if not name or "embed" in name or defaults == ["embed"]:
            continue  # embedding models cannot chat
        if m.get("available") == False:
            continue
        result.append({
            "name": name,
            "backend": m.get("backend", ""),
            "default": "chat" in defaults,
            "parameter_size": m.get("parameter_size", ""),
        })
    return {"models": result, "answer_model": settings.answer_model, "planner_model": settings.planner_model}

# --- registrations ------------------------------------------------------------

_ASK_PARAMS = {
    "type": "object",
    "properties": {
        "messages": {
            "type": "array",
            "minItems": 1,
            "maxItems": 40,
            "description": "The conversation so far, oldest first; the last one is the user's question.",
            "items": {
                "type": "object",
                "properties": {
                    "role": {"type": "string", "enum": ["user", "assistant"]},
                    "content": {"type": "string", "maxLength": 20000},
                },
                "required": ["role", "content"],
            },
        },
        "model": {"type": "string", "description": "Model for the answer, one that astrolabe offers; the answer_model setting, else astrolabe's default, when omitted."},
        "think": {"type": ["boolean", "string"], "description": "Reasoning for the answer: false (default), true, or low/medium/high."},
    },
    "required": ["messages"],
}

_ASK_HELP = "Answer a question about this KB with an LLM model (through astrolabe), from the KB's own pages: searches, reads the best pages, answers citing them as [[id]]. Returns answer, sources, queries, model, usage."

tool("ask", ask, _ASK_HELP, params = _ASK_PARAMS, atlas = True)
tool("models", models, "List the chat models the ask tool can use (astrolabe's, embedding models left out).", params = {"type": "object", "properties": {}}, atlas = True)
export("ask", ask, _ASK_HELP, params = _ASK_PARAMS)
