import {
  ARTIFACT_PROMPT_CONVERSATION_PATTERN,
  ARTIFACT_PROMPT_MAX_LENGTH,
  ARTIFACT_PROMPT_TYPE,
  ARTIFACT_REQUEST_TYPE,
  ARTIFACT_REQUEST_TIMEOUT_MS,
  ARTIFACT_RESPONSE_TYPE,
  ARTIFACT_WHOAMI_TYPE,
  ARTIFACT_DATA_TYPE,
  ARTIFACT_SNAPSHOT_MISS_TYPE,
  ARTIFACT_SNAPSHOT_EXPLORE_TYPE,
  ARTIFACT_SNAPSHOT_EXPLORED_TYPE,
  ARTIFACT_SNAPSHOT_PROGRESS_TYPE,
  SNAPSHOT_EXPLORE_LIMIT_MS,
  ARTIFACT_STORAGE_TYPE,
  ARTIFACT_STORAGE_NAME_PREFIX,
  ARTIFACT_CONVERSATION_TYPE,
  ARTIFACT_CONVERSATION_EVENT_TYPE,
} from "api-server-api";
import { artifactApiMethodSchema } from "agent-runtime-api";

const METHODS = artifactApiMethodSchema.options;

const PAGE_DATA_FACADE = `
  const bytesOf = (data) => {
    if (data.encoding !== "base64") return new TextEncoder().encode(data.body);
    const raw = atob(data.body);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return bytes;
  };
  const piece = (name) => {
    if (typeof name !== "string" || name.length === 0)
      return Promise.reject(new Error("Provide a piece name, such as \\"sections/intro.md\\"."));
    return call(
      { type: ${JSON.stringify(ARTIFACT_DATA_TYPE)}, op: "get", name },
      (data) => ({ contentType: data.contentType, encoding: data.encoding, body: data.body }),
    );
  };
  const text = (data) => data.encoding === "base64" ? new TextDecoder().decode(bytesOf(data)) : data.body;
  const data = Object.freeze({
    get: (name) => piece(name).then(text),
    json: (name) => piece(name).then((d) => JSON.parse(text(d))),
    url: (name) => piece(name).then((d) => URL.createObjectURL(new Blob([bytesOf(d)], { type: d.contentType }))),
    list: (prefix) => call(
      { type: ${JSON.stringify(ARTIFACT_DATA_TYPE)}, op: "list", prefix: typeof prefix === "string" ? prefix : "" },
      (d) => d.names,
    ),
  });
`;

const PAGE_CALL = `
  const pending = new Map();
  let nextId = 0;
  let lastActivity = 0;
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== window.parent || !data || data.type !== ${JSON.stringify(ARTIFACT_RESPONSE_TYPE)}) return;
    const entry = pending.get(data.id);
    if (!entry) return;
    lastActivity = performance.now();
    pending.delete(data.id);
    clearTimeout(entry.timer);
    if (data.ok) entry.resolve(entry.pick(data));
    else entry.reject(Object.assign(new Error("Artifact API request failed: " + data.reason), { reason: data.reason }));
  });
  const call = (message, pick) => {
    const id = ++nextId + "-" + Math.random().toString(36).slice(2);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Object.assign(new Error("Artifact API request failed: timeout"), { reason: "timeout" }));
      }, ${ARTIFACT_REQUEST_TIMEOUT_MS});
      pending.set(id, { resolve, reject, timer, pick });
      lastActivity = performance.now();
      window.parent.postMessage(Object.assign({ id }, message), "*");
    });
  };
`;

const CONVERSATION_NAME_CHECK = `
  const conversationName = (name) => {
    if (typeof name !== "string" || !${ARTIFACT_PROMPT_CONVERSATION_PATTERN}.test(name))
      throw new Error("Provide the conversation as 1 to 64 letters, digits, dots, underscores or hyphens.");
    return name;
  };
  const freshConversationName = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  };
`;

const PAGE_CONVERSATIONS = `
${CONVERSATION_NAME_CHECK}
  const conversationEvents = ["message", "step", "queue", "state"];
  const conversations = new Map();
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== window.parent || !data || data.type !== ${JSON.stringify(ARTIFACT_CONVERSATION_EVENT_TYPE)}) return;
    const held = conversations.get(data.conversation);
    const handlers = held && held.open ? held.handlers.get(data.kind) : undefined;
    if (!handlers) return;
    const payload = data[data.kind];
    for (const handler of [...handlers]) {
      try { handler(payload); } catch (error) { setTimeout(() => { throw error; }); }
    }
  });
  const conversation = (name) => {
    const known = conversations.get(conversationName(name));
    if (known) return known.api;
    const held = { open: false, handlers: new Map(conversationEvents.map((kind) => [kind, new Set()])) };
    const ask = (op, fields, pick) =>
      call(Object.assign({ type: ${JSON.stringify(ARTIFACT_CONVERSATION_TYPE)}, op, conversation: name }, fields), pick);
    held.api = Object.freeze({
      name,
      open: () => ask("open", {}, (data) => {
        held.open = true;
        return { messages: data.messages, steps: data.steps, queue: data.queue, state: data.state, older: data.older };
      }),
      send(text) {
        if (typeof text !== "string" || !text.trim() || text.length > ${ARTIFACT_PROMPT_MAX_LENGTH})
          throw new Error("Provide a nonempty message of at most ${ARTIFACT_PROMPT_MAX_LENGTH} characters.");
        return ask("send", { text }, (data) => ({ promptId: data.promptId, queued: data.queued }));
      },
      history(before) {
        if (before === null) return Promise.resolve({ messages: [], steps: [], older: null });
        if (typeof before !== "string" || !before)
          throw new Error("Provide the older cursor that open or history gave.");
        return ask("history", { before }, (data) => ({ messages: data.messages, steps: data.steps, older: data.older }));
      },
      stop: () => ask("stop", {}, () => undefined),
      close() {
        held.open = false;
        return ask("close", {}, () => undefined);
      },
      on(kind, handler) {
        if (!held.handlers.has(kind)) throw new Error("Use one of these events: " + conversationEvents.join(", ") + ".");
        if (typeof handler !== "function") throw new Error("Provide the handler as a function.");
        held.handlers.get(kind).add(handler);
      },
      off(kind, handler) {
        const handlers = held.handlers.get(kind);
        if (handlers) handlers.delete(handler);
      },
    });
    conversations.set(name, held);
    return held.api;
  };
  const newConversation = () => conversation(freshConversationName());
  const conversationList = () =>
    call({ type: ${JSON.stringify(ARTIFACT_CONVERSATION_TYPE)}, op: "list" }, (data) => data.conversations);
`;

export const PAGE_STORAGE_FALLBACK = `<script>(() => {
  try { window.localStorage.getItem("platform-storage-probe"); return; } catch {}
  const prefix = ${JSON.stringify(ARTIFACT_STORAGE_NAME_PREFIX)};
  let kept = {};
  if (typeof window.name === "string" && window.name.startsWith(prefix)) {
    try { kept = JSON.parse(window.name.slice(prefix.length)) || {}; } catch {}
    window.name = "";
  }
  let timer;
  const keep = (items) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      window.parent.postMessage({ type: ${JSON.stringify(ARTIFACT_STORAGE_TYPE)}, items: Object.fromEntries(items) }, "*");
    }, 150);
  };
  const memory = (initial, onChange) => {
    const items = new Map(Object.entries(initial).filter(([, v]) => typeof v === "string"));
    const changed = () => onChange && onChange(items);
    return {
      get length() { return items.size; },
      key: (i) => [...items.keys()][i] ?? null,
      getItem: (k) => (items.has(String(k)) ? items.get(String(k)) : null),
      setItem: (k, v) => { items.set(String(k), String(v)); changed(); },
      removeItem: (k) => { items.delete(String(k)); changed(); },
      clear: () => { items.clear(); changed(); },
    };
  };
  try { Object.defineProperty(window, "localStorage", { value: memory(kept, keep), configurable: true }); } catch {}
  try { Object.defineProperty(window, "sessionStorage", { value: memory({}, null), configurable: true }); } catch {}
})();</script>`;

export const ARTIFACT_BRIDGE_SHIM_BODY = `
window.platform = (() => {
${PAGE_CALL}
${PAGE_DATA_FACADE}
${PAGE_CONVERSATIONS}
  return Object.freeze({
    sendPrompt(prompt, options) {
      if (typeof prompt !== "string" || !prompt.trim() || prompt.trim().length > ${ARTIFACT_PROMPT_MAX_LENGTH})
        throw new Error("Provide a nonempty prompt of at most ${ARTIFACT_PROMPT_MAX_LENGTH} characters.");
      if (options !== undefined && (options === null || typeof options !== "object"))
        throw new Error("Provide the options as an object, such as { newSession: true }.");
      const named = options ? options.conversation : undefined;
      if (named !== undefined) conversationName(named);
      const message = { type: ${JSON.stringify(ARTIFACT_PROMPT_TYPE)}, prompt };
      if (options && options.newSession === true) message.newSession = true;
      if (named !== undefined) message.conversation = named;
      window.parent.postMessage(message, "*");
    },
    request({ method, path, body, contentType } = {}) {
      if (!${JSON.stringify(METHODS)}.includes(method))
        throw new Error("Use one of these methods: ${METHODS.join(", ")}.");
      if (typeof path !== "string" || !path.startsWith("/"))
        throw new Error('Provide a path that starts with "/".');
      if (body !== undefined && typeof body !== "string")
        throw new Error("Provide the body as a string.");
      return call(
        { type: ${JSON.stringify(ARTIFACT_REQUEST_TYPE)}, method, path, body, contentType },
        (data) => ({ status: data.status, contentType: data.contentType, body: data.body }),
      );
    },
    whoami() {
      return call({ type: ${JSON.stringify(ARTIFACT_WHOAMI_TYPE)} }, (data) => ({ role: data.role, email: data.email, sub: data.sub }));
    },
    conversation,
    newConversation,
    conversations: conversationList,
    data,
    live: true,
  });
})();
`;

export const ARTIFACT_BRIDGE_SHIM = `<script>${ARTIFACT_BRIDGE_SHIM_BODY}</script>`;

export const SNAPSHOT_BRIDGE_REFUSAL =
  "This is a snapshot of the page. It is not connected to the agent, so this does not work here.";

const SNAPSHOT_PIECE_ADDRESSES = `
  const addresses = window.__platformSnapshotPieces;
  const missing = (name) => Promise.reject(Object.assign(new Error("Artifact API request failed: not-found"), { reason: "not-found" }));
  const fetched = (name) => {
    if (!addresses || !Object.prototype.hasOwnProperty.call(addresses, name)) return missing(name);
    return fetch(addresses[name]).then((res) => res.ok ? res : Promise.reject(Object.assign(new Error("Artifact API request failed: unavailable"), { reason: "unavailable" })));
  };
  const pageData = !addresses ? data : Object.freeze({
    get: (name) => fetched(name).then((res) => res.text()),
    json: (name) => fetched(name).then((res) => res.json()),
    url: (name) => Object.prototype.hasOwnProperty.call(addresses, name) ? Promise.resolve(new URL(addresses[name], location.href).href) : missing(name),
    list: (prefix) => Promise.resolve(Object.keys(addresses).filter((n) => n.startsWith(typeof prefix === "string" ? prefix : "")).sort()),
  });
`;

const SNAPSHOT_CHECK = `
  let exploring = false;
  const report = (miss) => window.parent.postMessage({ type: ${JSON.stringify(ARTIFACT_SNAPSHOT_MISS_TYPE)}, miss }, "*");
  window.addEventListener("error", (event) => {
    const refused = event.error;
    if (refused && (refused.reason === "snapshot" || refused.reason === "not-found")) return;
    report({ kind: "page-error", message: String(event.message || "error").slice(0, 512) });
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    if (reason && reason.reason === "snapshot") return;
    if (reason && reason.reason === "not-found") return;
    report({ kind: "page-error", message: String((reason && reason.message) || reason).slice(0, 512) });
  });
  const clickables = () => Array.from(document.querySelectorAll('button, [role="tab"], [role="button"], summary, a[href^="#"], [onclick], input[type="checkbox"], input[type="radio"], select'));
  const pause = (ms) => new Promise((resolve) => {
    const end = performance.now() + ms;
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      if (performance.now() >= end) { channel.port1.close(); resolve(); }
      else channel.port2.postMessage(0);
    };
    channel.port2.postMessage(0);
  });
  window.addEventListener("message", async (event) => {
    if (event.source !== window.parent || !event.data || event.data.type !== ${JSON.stringify(ARTIFACT_SNAPSHOT_EXPLORE_TYPE)}) return;
    exploring = true;
    const seen = new Set();
    const until = Date.now() + ${SNAPSHOT_EXPLORE_LIMIT_MS};
    const progress = (done, total) => window.parent.postMessage({ type: ${JSON.stringify(ARTIFACT_SNAPSHOT_PROGRESS_TYPE)}, done, total }, "*");
    const settle = async (maxMs) => {
      const deadline = Math.min(Date.now() + maxMs, until);
      do { await pause(16); }
      while (Date.now() < deadline && (pending.size > 0 || performance.now() - lastActivity < 100));
    };
    await settle(1500);
    const signature = (el) => [
      el.tagName,
      el.type || "",
      el.getAttribute("role") || "",
      el.getAttribute("href") || "",
      el.getAttribute("name") || "",
      el.id || "",
      (el.getAttribute("aria-label") || (el.labels && el.labels[0] && el.labels[0].textContent) || el.textContent || el.value || "").trim().slice(0, 80),
    ].join("|");
    const keyed = () => {
      const byKey = new Map();
      const occurrences = new Map();
      for (const el of clickables()) {
        const base = signature(el);
        const n = (occurrences.get(base) || 0) + 1;
        occurrences.set(base, n);
        byKey.set(base + "#" + n, el);
      }
      return byKey;
    };
    for (let level = 0; level < 8 && Date.now() < until; level += 1) {
      const fresh = [];
      for (const [key, el] of keyed()) {
        if (seen.has(key)) continue;
        seen.add(key);
        fresh.push([key, el]);
      }
      if (fresh.length === 0) break;
      let done = 0;
      for (const [key, first] of fresh) {
        if (Date.now() >= until) break;
        done += 1;
        const el = first.isConnected ? first : keyed().get(key);
        if (!el) continue;
        try { el.click(); } catch {}
        progress(seen.size - fresh.length + done, seen.size);
      }
      await settle(1500);
    }
    exploring = false;
    window.parent.postMessage({ type: ${JSON.stringify(ARTIFACT_SNAPSHOT_EXPLORED_TYPE)} }, "*");
  });
`;

function snapshotShimBody(check: boolean): string {
  return `
window.platform = (() => {
${PAGE_CALL}
${PAGE_DATA_FACADE}
${check ? SNAPSHOT_CHECK : "  const exploring = false;\n  const report = () => {};"}
${SNAPSHOT_PIECE_ADDRESSES}
${CONVERSATION_NAME_CHECK}
  const message = ${JSON.stringify(SNAPSHOT_BRIDGE_REFUSAL)};
  let notice = null;
  let hideTimer;
  const refuse = () => {
    const byPerson = navigator.userActivation ? navigator.userActivation.isActive : false;
    if (byPerson && document.body) {
      if (!notice) {
        notice = document.createElement("div");
        notice.setAttribute("role", "status");
        notice.style.cssText = "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483647;max-width:calc(100% - 32px);padding:8px 14px;border-radius:6px;background:#161616;color:#fafaf9;font:13px/1.4 system-ui,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.3)";
      }
      notice.textContent = message;
      document.body.append(notice);
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => notice.remove(), 5000);
    }
    return Object.assign(new Error("Artifact API request failed: snapshot. " + message), { reason: "snapshot" });
  };
  const phase = () => (navigator.userActivation && navigator.userActivation.isActive) || exploring ? "click" : "loading";
  const refusedConversation = (name) => {
    conversationName(name);
    const refused = () => Promise.reject(refuse());
    return Object.freeze({ name, open: refused, send: refused, history: refused, stop: refused, close: refused, on() {}, off() {} });
  };
  return Object.freeze({
    sendPrompt() {
      throw refuse();
    },
    request(input) {
      report({ kind: "agent-request", phase: phase(), method: String((input && input.method) || ""), path: String((input && input.path) || "").slice(0, 512) });
      return Promise.reject(refuse());
    },
    whoami() {
      return Promise.resolve({ role: "public", email: null, sub: null });
    },
    conversation: refusedConversation,
    newConversation: () => refusedConversation(freshConversationName()),
    conversations() {
      return Promise.reject(refuse());
    },
    data: pageData,
    live: false,
  });
})();
`;
}

export const ARTIFACT_SNAPSHOT_BRIDGE_SHIM_BODY = snapshotShimBody(false);
export const ARTIFACT_SNAPSHOT_CHECK_SHIM_BODY = snapshotShimBody(true);

export const ARTIFACT_SNAPSHOT_BRIDGE_SHIM = `<script>${ARTIFACT_SNAPSHOT_BRIDGE_SHIM_BODY}</script>`;
export const ARTIFACT_SNAPSHOT_CHECK_SHIM = `<script>${ARTIFACT_SNAPSHOT_CHECK_SHIM_BODY}</script>`;
