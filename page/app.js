// cartographer-chatllm: the chat page. It runs sandboxed on an opaque origin:
// no network, no storage, no access to the Atlas. It talks to the Atlas only
// over the MessagePort of the "cartographer:init" message (Atlas page
// protocol v2: the page posts "cartographer:ready", the Atlas answers once),
// and through it calls the plugin's own atlas=True tools (ask, models) on the
// KB the Atlas has open. The conversation lives in this page's memory only.
"use strict";

(function () {
  // --- texts -----------------------------------------------------------------
  const IT = (navigator.language || "").toLowerCase().startsWith("it");
  const T = IT
    ? {
        model: "Modello",
        think: "Ragionamento",
        reset: "Nuova chat",
        emptyTitle: "Chiedi alla KB",
        emptyText: "Le risposte vengono dalle pagine di questa KB, cercate e lette dal plugin, e le citano.",
        placeholder: "Fai una domanda… (Invio per inviare, Maiusc+Invio per andare a capo)",
        send: "Invia",
        waiting: "Cerco nella KB e preparo la risposta…",
        sources: "Fonti",
        noSources: "Nessuna pagina trovata",
        retry: "Riprova",
        busy: "Il server sta già eseguendo un'altra chiamata di plugin: riprova fra poco.",
        defaultModel: "predefinito",
        noPort: "In attesa dell'Atlas…",
        queries: "ricerche",
        rounds: "giri",
      }
    : {
        model: "Model",
        think: "Reasoning",
        reset: "New chat",
        emptyTitle: "Ask the KB",
        emptyText: "Answers come from the pages of this KB, searched and read by the plugin, and cite them.",
        placeholder: "Ask a question… (Enter to send, Shift+Enter for a new line)",
        send: "Send",
        waiting: "Searching the KB and preparing the answer…",
        sources: "Sources",
        noSources: "No page found",
        retry: "Retry",
        busy: "The server is running another plugin call: retry in a moment.",
        defaultModel: "default",
        noPort: "Waiting for the Atlas…",
        queries: "searches",
        rounds: "rounds",
      };

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  $("model-label").textContent = T.model;
  $("think-label").textContent = T.think;
  $("reset").textContent = T.reset;
  $("empty-title").textContent = T.emptyTitle;
  $("empty-text").textContent = T.emptyText;
  $("input").placeholder = T.placeholder;
  $("send").textContent = T.send;
  $("kb-label").textContent = T.noPort;
  document.documentElement.lang = IT ? "it" : "en";

  // --- the port to the Atlas ---------------------------------------------------
  let port = null;
  let nextId = 1;
  const pending = new Map();

  function call(tool, args) {
    return new Promise((resolve, reject) => {
      if (!port) return reject(new Error(T.noPort));
      const id = nextId++;
      pending.set(id, { resolve, reject });
      port.postMessage({ id, tool, args: args || {} });
    });
  }

  function setTheme(theme) {
    if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
  }

  // A tool's result is its text: ours return dicts, so JSON.
  async function callJSON(tool, args) {
    const text = await call(tool, args);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(text || "empty answer");
    }
  }

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.type !== "cartographer:init" || port || !event.ports || !event.ports[0]) return;
    port = event.ports[0];
    port.onmessage = ({ data: msg }) => {
      if (!msg) return;
      if (msg.type === "cartographer:theme") return setTheme(msg.theme);
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error.message || "call failed")) : p.resolve(msg.result);
    };
    setTheme(data.theme);
    $("kb-label").textContent = data.kb || "?";
    $("status-dot").className = "dot dot--ok";
    $("input").disabled = false;
    $("send").disabled = false;
    $("input").focus();
    loadModels();
  });

  // --- models ------------------------------------------------------------------
  async function loadModels() {
    const select = $("model");
    select.textContent = "";
    const def = el("option", "", T.defaultModel);
    def.value = "";
    select.appendChild(def);
    try {
      const out = await callJSON("models", {});
      const groups = {};
      for (const m of out.models || []) {
        const g = m.backend || "other";
        if (!groups[g]) {
          groups[g] = el("optgroup");
          groups[g].label = g;
          select.appendChild(groups[g]);
        }
        const o = el("option", "", m.name + (m.parameter_size ? " · " + m.parameter_size : ""));
        o.value = m.name;
        groups[g].appendChild(o);
        if (m.default && !out.answer_model) def.textContent = T.defaultModel + " (" + m.name + ")";
      }
      if (out.answer_model) def.textContent = T.defaultModel + " (" + out.answer_model + ")";
    } catch (err) {
      def.textContent = T.defaultModel;
      console.warn("models:", err.message);
    }
  }

  // --- markdown, drawn as DOM only (never innerHTML) ----------------------------
  const INLINE = /(`[^`\n]+`)|(\[\[[^\]\n]+\]\])|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\([^)\s]+\))|(\*[^*\n]+\*)/;

  function inline(parent, text) {
    let rest = text;
    while (rest) {
      const m = INLINE.exec(rest);
      if (!m) {
        parent.appendChild(document.createTextNode(rest));
        break;
      }
      if (m.index > 0) parent.appendChild(document.createTextNode(rest.slice(0, m.index)));
      const tok = m[0];
      if (m[1]) parent.appendChild(el("code", "", tok.slice(1, -1)));
      else if (m[2]) {
        const inner = tok.slice(2, -2);
        const id = inner.split("|")[0].trim();
        const chip = el("span", "ref", id);
        chip.title = inner.includes("|") ? inner.split("|")[1] : id;
        parent.appendChild(chip);
      } else if (m[3]) {
        const b = el("strong");
        inline(b, tok.slice(2, -2));
        parent.appendChild(b);
      } else if (m[4]) {
        // A link cannot be followed from the sandbox: its text, then the URL.
        const close = tok.indexOf("](");
        parent.appendChild(document.createTextNode(tok.slice(1, close) + " (" + tok.slice(close + 2, -1) + ")"));
      } else if (m[5]) {
        const i = el("em");
        inline(i, tok.slice(1, -1));
        parent.appendChild(i);
      }
      rest = rest.slice(m.index + tok.length);
    }
  }

  function markdown(text) {
    const root = el("div");
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    let i = 0;
    let para = [];
    const flush = () => {
      if (!para.length) return;
      const p = el("p");
      para.forEach((l, k) => {
        if (k) p.appendChild(el("br"));
        inline(p, l);
      });
      root.appendChild(p);
      para = [];
    };
    while (i < lines.length) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        flush();
        const code = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
        i++;
        const pre = el("pre");
        pre.appendChild(el("code", "", code.join("\n")));
        root.appendChild(pre);
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        flush();
        const n = el(h[1].length <= 2 ? "h3" : "h4");
        inline(n, h[2]);
        root.appendChild(n);
        i++;
        continue;
      }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        flush();
        const ordered = /^\s*\d+[.)]\s+/.test(line);
        const list = el(ordered ? "ol" : "ul");
        while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
          const li = el("li");
          inline(li, lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ""));
          list.appendChild(li);
          i++;
        }
        root.appendChild(list);
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line)) {
        // Tables stay as aligned text.
        flush();
        const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
        const pre = el("pre");
        pre.appendChild(el("code", "", rows.join("\n")));
        root.appendChild(pre);
        continue;
      }
      if (!line.trim()) {
        flush();
        i++;
        continue;
      }
      para.push(line);
      i++;
    }
    flush();
    return root;
  }

  // --- the conversation ----------------------------------------------------------
  const log = $("log");
  let messages = []; // {role, content}
  let busy = false;

  function scroll() {
    log.scrollTop = log.scrollHeight;
  }

  function hideEmpty() {
    const e = $("empty");
    if (e) e.style.display = "none";
  }

  function addUser(text) {
    hideEmpty();
    log.appendChild(el("div", "msg msg--user", text));
    scroll();
  }

  function addAnswer(out, ms) {
    const box = el("div", "msg msg--bot");
    box.appendChild(markdown(out.answer));
    const src = el("div", "sources");
    src.appendChild(el("span", "sources__label", T.sources));
    if (!out.sources || !out.sources.length) src.appendChild(el("span", "source", T.noSources));
    for (const s of out.sources || []) {
      const chip = el("span", "source");
      chip.title = s.title;
      chip.appendChild(el("span", "source__id", s.id));
      if (s.title && s.title !== s.id) chip.appendChild(document.createTextNode(" · " + s.title));
      src.appendChild(chip);
    }
    box.appendChild(src);
    const u = out.usage || {};
    const parts = [out.model || "?"];
    if (out.backend) parts[0] += " (" + out.backend + ")";
    parts.push((ms / 1000).toFixed(1) + " s");
    if (u.prompt_tokens || u.output_tokens) parts.push((u.prompt_tokens || 0) + "→" + (u.output_tokens || 0) + " tok");
    if (out.queries && out.queries.length) parts.push(T.queries + ": " + out.queries.join(" · "));
    if (out.rounds > 1) parts.push(out.rounds + " " + T.rounds);
    box.appendChild(el("div", "meta", parts.join(" · ")));
    log.appendChild(box);
    scroll();
  }

  function addError(message, retry) {
    const box = el("div", "msg msg--bot msg--error");
    const text = /busy/i.test(message) ? T.busy + " (" + message + ")" : message;
    box.appendChild(el("p", "", text));
    const btn = el("button", "btn btn--ghost btn--small", T.retry);
    btn.type = "button";
    btn.addEventListener("click", () => {
      box.remove();
      retry();
    });
    box.appendChild(btn);
    log.appendChild(box);
    scroll();
  }

  function setBusy(on) {
    busy = on;
    $("send").disabled = on || !port;
    $("status-dot").className = "dot " + (on ? "dot--busy" : port ? "dot--ok" : "");
  }

  // A port message is at most 64 KiB: drop the oldest turns until the call
  // fits, keeping the last question (cut, if it alone is too long).
  const MAX_BYTES = 56 * 1024;
  const size = (x) => new TextEncoder().encode(JSON.stringify(x)).length;
  function fit(list) {
    const out = list.slice();
    while (out.length > 1 && size(out) > MAX_BYTES) out.shift();
    if (size(out) > MAX_BYTES) {
      const last = out[out.length - 1];
      out[out.length - 1] = { role: last.role, content: last.content.slice(0, MAX_BYTES / 4) };
    }
    return out;
  }

  async function ask() {
    setBusy(true);
    const wait = el("div", "pending");
    wait.appendChild(el("span", "spinner"));
    const label = el("span", "", T.waiting);
    wait.appendChild(label);
    log.appendChild(wait);
    scroll();
    const started = Date.now();
    const timer = setInterval(() => {
      label.textContent = T.waiting + " " + Math.round((Date.now() - started) / 1000) + " s";
    }, 1000);
    const args = { messages: fit(messages.slice(-40)) };
    const model = $("model").value;
    if (model) args.model = model;
    if ($("think").checked) args.think = true;
    try {
      const out = await callJSON("ask", args);
      messages.push({ role: "assistant", content: String(out.answer || "") });
      addAnswer(out, Date.now() - started);
    } catch (err) {
      addError(err.message || String(err), ask);
    } finally {
      clearInterval(timer);
      wait.remove();
      setBusy(false);
    }
  }

  function submit() {
    const input = $("input");
    const text = input.value.trim();
    if (!text || busy || !port) return;
    input.value = "";
    messages.push({ role: "user", content: text });
    addUser(text);
    ask();
  }

  // A button, not a form: the sandbox has no allow-forms, so a form never submits.
  $("send").addEventListener("click", submit);
  $("input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  $("reset").addEventListener("click", () => {
    if (busy) return;
    messages = [];
    for (const n of Array.from(log.querySelectorAll(".msg, .pending"))) n.remove();
    const e = $("empty");
    if (e) e.style.display = "";
    $("input").focus();
  });

  // Protocol v2: the page starts the handshake once its listener is installed.
  window.parent.postMessage({ type: "cartographer:ready", version: 2 }, "*");
})();
