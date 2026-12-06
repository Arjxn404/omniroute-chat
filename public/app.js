// Browser side of OmniRoute Chat. Conversations are saved in localStorage.
const $ = (id) => document.getElementById(id);
const STORE_KEY = "omniroute-chat.v1";

let state = JSON.parse(localStorage.getItem(STORE_KEY) || "null") || {
  chats: [], activeId: null, model: "", temperature: 0.7, systemPrompt: null,
};
let busy = false;
let abortController = null;

const save = () => localStorage.setItem(STORE_KEY, JSON.stringify(state));
const activeChat = () => state.chats.find((c) => c.id === state.activeId);

function newChat() {
  const chat = { id: crypto.randomUUID(), title: "New chat", messages: [] };
  state.chats.unshift(chat);
  state.activeId = chat.id;
  save();
  render();
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Minimal formatting: fenced code blocks and inline code. Everything else is plain text.
function format(text) {
  return escapeHtml(text)
    .replace(/```[\w-]*\n?([\s\S]*?)```/g, (_, code) => `<pre><code>${code}</code></pre>`)
    .replace(/`([^`\n]+)`/g, "<code>$1</code>");
}

function renderMessage(m) {
  const div = document.createElement("div");
  div.className = `msg ${m.role}${m.error ? " error" : ""}`;
  const meta = m.role === "assistant" && m.model ? `<div class="meta">${escapeHtml(m.model)}</div>` : "";
  div.innerHTML = meta + format(m.content || (m.role === "assistant" ? "…" : ""));
  return div;
}

function render() {
  const list = $("chatList");
  list.innerHTML = "";
  for (const chat of state.chats) {
    const li = document.createElement("li");
    li.className = chat.id === state.activeId ? "active" : "";
    li.innerHTML = `<span>${escapeHtml(chat.title)}</span><button title="Delete">✕</button>`;
    li.onclick = () => { if (!busy) { state.activeId = chat.id; save(); render(); } };
    li.querySelector("button").onclick = (e) => {
      e.stopPropagation();
      if (busy) return;
      state.chats = state.chats.filter((c) => c.id !== chat.id);
      if (state.activeId === chat.id) state.activeId = state.chats[0]?.id || null;
      save(); render();
    };
    list.appendChild(li);
  }

  const box = $("messages");
  box.innerHTML = "";
  const chat = activeChat();
  if (!chat || !chat.messages.length) {
    box.innerHTML = '<div class="empty">Ask anything. Replies come through your OmniRoute gateway.</div>';
  } else {
    chat.messages.forEach((m) => box.appendChild(renderMessage(m)));
    box.scrollTop = box.scrollHeight;
  }
  $("send").textContent = busy ? "Stop" : "Send";
}

async function send(text) {
  if (!activeChat()) newChat();
  const chat = activeChat();
  chat.messages.push({ role: "user", content: text });
  if (chat.title === "New chat") chat.title = text.slice(0, 40);
  const reply = { role: "assistant", content: "", model: "" };
  chat.messages.push(reply);
  busy = true;
  save(); render();

  const box = $("messages");
  let replyEl = box.lastElementChild;
  abortController = new AbortController();

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: abortController.signal,
      body: JSON.stringify({
        model: state.model || undefined,
        temperature: Number(state.temperature),
        systemPrompt: state.systemPrompt ?? undefined,
        messages: chat.messages.slice(0, -1).filter((m) => !m.error),
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Request failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop();
      for (const ev of events) {
        const data = ev.replace(/^data:\s*/, "").trim();
        if (!data || data === "[DONE]") continue;
        const json = JSON.parse(data);
        if (json.error) throw new Error(json.error);
        if (json.model) reply.model = json.model;
        reply.content += json.delta || "";
        const fresh = renderMessage(reply);
        replyEl.replaceWith(fresh);
        replyEl = fresh;
        box.scrollTop = box.scrollHeight;
      }
    }
    if (!reply.content) reply.content = "(empty reply)";
  } catch (err) {
    if (err.name !== "AbortError") {
      reply.error = true;
      reply.content = (reply.content ? reply.content + "\n\n" : "") + "⚠ " + err.message;
    }
  } finally {
    busy = false;
    abortController = null;
    save(); render();
  }

}

async function loadConfig() {
  const cfg = await fetch("/api/config").then((r) => r.json()).catch(() => ({}));
  if (state.systemPrompt == null) state.systemPrompt = cfg.systemPrompt || "";
  $("systemPrompt").value = state.systemPrompt;
  $("model").placeholder = cfg.defaultModel || "auto";
  $("model").value = state.model;
  $("temperature").value = state.temperature;
  $("tempValue").textContent = state.temperature;

  const res = await fetch("/api/models").then((r) => r.json()).catch(() => ({ models: [] }));
  $("modelOptions").innerHTML = res.models.map((m) => `<option value="${escapeHtml(m)}">`).join("");
  $("modelStatus").textContent = res.models.length
    ? `${res.models.length} models available from OmniRoute`
    : res.error || "No model list; type a model name";
}

$("newChat").onclick = () => { if (!busy) newChat(); };
$("model").onchange = (e) => { state.model = e.target.value.trim(); save(); };
$("temperature").oninput = (e) => { state.temperature = e.target.value; $("tempValue").textContent = e.target.value; save(); };
$("systemPrompt").onchange = (e) => { state.systemPrompt = e.target.value; save(); };

$("composer").onsubmit = (e) => {
  e.preventDefault();
  if (busy) { abortController?.abort(); return; }
  const text = $("input").value.trim();
  if (!text) return;
  $("input").value = "";
  $("input").style.height = "auto";
  send(text);
};
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composer").requestSubmit(); }
});
$("input").addEventListener("input", (e) => {
  e.target.style.height = "auto";
  e.target.style.height = e.target.scrollHeight + "px";
});

render();
loadConfig();
