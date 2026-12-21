const $ = (s) => document.querySelector(s),
  el = (tag, text, cls) => {
    const e = document.createElement(tag);
    e.textContent = text || "";
    if (cls) e.className = cls;
    return e;
  };
const btn = (text, fn) => {
  const b = el("button", text);
  b.onclick = fn;
  return b;
};
const mobile = () => innerWidth <= 800;
const feed = $("#feed"),
  input = $("#input"),
  project = $("#project"),
  model = $("#model"),
  effort = $("#effort"),
  state = $("#state");
let rows = [],
  id = "",
  archived = false,
  cursor,
  older,
  running = [],
  models = [],
  files = [],
  busy = false,
  pins = JSON.parse(localStorage.pins || "[]");
const dialog = $("#login");
dialog.oncancel = (e) => e.preventDefault();
function requireLogin() {
  document.body.classList.add("checking");
  if (!dialog.open) dialog.showModal();
}
const outbox = [];
let ready = false,
  liveTurn = "";
async function api(op, data = {}) {
  const r = await fetch("/desktop/api", {
    method: "POST",
    headers: { "x-desktop": "1" },
    body: JSON.stringify({ op, ...data }),
    signal: AbortSignal.timeout(
      op === "send"
        ? 15000
        : op === "updateCLI"
          ? 230000
          : op === "installApp"
            ? 145000
            : 60000,
    ),
  });
  if (r.status === 401) {
    requireLogin();
    throw Error("请登录");
  }
  const result = await r.json().catch(() => null);
  if (r.ok && result !== null) return result;
  if (result?.error && r.status < 500) throw Error(result.error);
  throw new TypeError("服务暂时不可用，请稍后重试");
}
async function sendWithReceipt(data) {
  try {
    return await api("send", data);
  } catch (error) {
    if (!["TypeError", "TimeoutError", "AbortError"].includes(error.name))
      throw error;
    // The POST may have succeeded even if the browser lost its response.
    $("#delivery").textContent = "正在核对发送结果…";
    const { id, requestId } = data;
    const receipt = await api("delivery", { id, requestId });
    if (!receipt?.turn && !receipt?.waitForIdle) throw error;
    return receipt;
  }
}
$("form").onsubmit = async (e) => {
  e.preventDefault();
  const button = $("form button");
  button.disabled = true;
  try {
    const r = await fetch("/auth", {
      method: "POST",
      body: JSON.stringify({ password: $("form input").value }),
    });
    if ((await r.json()).ok) location.reload();
    else
      $("form p").textContent =
        r.status === 429
          ? "尝试次数过多，请稍后重试"
          : "网页密码错误，请重新输入";
  } catch {
    $("form p").textContent = "登录未完成，请检查网络后再试";
  } finally {
    button.disabled = false;
  }
};
window.onunhandledrejection = (e) => {
  status();
  state.textContent = e.reason.message;
  controls();
};
const systemTheme = matchMedia("(prefers-color-scheme:dark)");
function appearance() {
  document.body.classList.toggle(
    "dark",
    localStorage.theme === "dark" ||
      (!["light", "dark"].includes(localStorage.theme) && systemTheme.matches),
  );
  const font = localStorage.chatFont,
    width = localStorage.chatWidth;
  document.body.dataset.font = ["small", "large"].includes(font)
    ? font
    : "normal";
  document.body.dataset.width = ["narrow", "wide"].includes(width)
    ? width
    : "normal";
}
appearance();
systemTheme.addEventListener("change", appearance);
function preference(root, label, key, items, value, change) {
  const row = el("label", "", "prefRow"),
    select = el("select");
  select.id = key;
  for (const [id, name] of items) select.add(new Option(name, id));
  select.value = value;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
  select.onchange = () => change(select.value);
  row.append(el("span", label), select);
  root.append(row);
  return select;
}
$("#theme").onclick = () => {
  const r = panel("个性化");
  r.className = "preferences";
  const fields = [
    [
      "外观",
      "theme",
      [
        ["system", "跟随系统"],
        ["light", "浅色"],
        ["dark", "深色"],
      ],
      "system",
    ],
    [
      "聊天字号",
      "chatFont",
      [
        ["small", "小 · 14 px"],
        ["normal", "标准 · 15 px"],
        ["large", "大 · 18 px"],
      ],
      "normal",
    ],
    [
      "聊天宽度",
      "chatWidth",
      [
        ["narrow", "紧凑 · 640 px"],
        ["normal", "标准 · 798 px"],
        ["wide", "宽屏 · 1080 px"],
      ],
      "normal",
    ],
  ];
  for (const [name, key, opts, def] of fields)
    preference(r, name, "pref-" + key, opts, localStorage[key] || def, (v) => {
      localStorage[key] = v;
      appearance();
    });
  const preview = el("div", "文字预览 · 你好，Codex！", "sampleText");
  r.append(
    preview,
    el("p", "修改立即生效，保存在当前浏览器。小屏幕会自动适应可用宽度。"),
    btn("恢复默认外观", () => {
      for (const [, key] of fields) localStorage.removeItem(key);
      appearance();
      $("#theme").click();
    }),
  );
};
async function toggleNotifications() {
  if (!("Notification" in window)) return "此浏览器不支持通知";
  if (
    Notification.permission === "granted" &&
    localStorage.notifications !== "off"
  ) {
    localStorage.notifications = "off";
    return "已关闭通知";
  }
  const allowed = await Notification.requestPermission();
  localStorage.notifications = allowed === "granted" ? "on" : "off";
  return allowed === "granted"
    ? "已开启通知"
    : "未获授权，请检查浏览器的通知权限";
}
function settingsPanel() {
  const r = panel("设置");
  r.className = "preferences";
  if (ready) {
    r.append(el("h3", "新对话默认值"));
    const options = [...project.options].map((o) => [
      o.value,
      o.value === "/home/node" ? "主目录" : o.value.slice(11),
    ]);
    const folder = preference(
      r,
      "项目",
      "defaultFolder",
      options,
      localStorage.defaultFolder || project.value,
      () => {},
    );
    const base = models.find((m) => m.isDefault) || models[0];
    const chosen = preference(
      r,
      "模型",
      "defaultModel",
      models.map((m) => [m.model, m.displayName]),
      localStorage.defaultModel || base.model,
      () => reasoning(),
    );
    const strength = preference(
      r,
      "推理强度",
      "defaultEffort",
      [],
      "",
      () => {},
    );
    function reasoning() {
      const m = models.find((x) => x.model === chosen.value);
      strength.replaceChildren();
      for (const { reasoningEffort: v } of m.supportedReasoningEfforts)
        strength.add(
          new Option(
            {
              minimal: "极低",
              low: "低",
              medium: "中",
              high: "高",
              xhigh: "超高",
              max: "最高",
              none: "关闭",
            }[v] || v,
            v,
          ),
        );
      strength.value =
        localStorage["defaultEffort:" + m.model] || m.defaultReasoningEffort;
      if (strength.selectedIndex < 0) strength.selectedIndex = 0;
      strength.disabled = !strength.length;
    }
    reasoning();
    const feedback = el("p", "保存在当前浏览器，已有对话保留原设置。");
    feedback.role = "status";
    const save = btn("保存默认值", () => {
      localStorage.defaultFolder = folder.value;
      localStorage.defaultModel = chosen.value;
      localStorage["defaultEffort:" + chosen.value] = strength.value;
      sessionStorage.removeItem("chatPickers:");
      if (!id && !busy) {
        pickers.load();
        project.value = folder.value;
        project.onchange();
      }
      feedback.textContent = "已保存，新对话将使用这些设置。";
    });
    save.id = "savePreferences";
    r.append(save, feedback);
  }
  const notice = el("p");
  const toggle = btn("", async () => {
    notice.textContent = await toggleNotifications();
    label();
  });
  function label() {
    toggle.textContent =
      "完成通知 · " +
      ("Notification" in window &&
      Notification.permission === "granted" &&
      localStorage.notifications !== "off"
        ? "已开启"
        : "已关闭");
  }
  label();
  const predictions = btn("", () => {
    localStorage.predictions =
      localStorage.predictions === "off" ? "on" : "off";
    dismissPrediction();
    predictionLabel();
  });
  predictions.id = "togglePredictions";
  function predictionLabel() {
    const on = localStorage.predictions !== "off";
    predictions.setAttribute("aria-pressed", String(on));
    predictions.textContent = "输入框预测 · " + (on ? "已开启" : "已关闭");
  }
  predictionLabel();
  r.append(
    el("h3", "工作台"),
    predictions,
    el(
      "p",
      "回复后可用最近一轮文字生成下一句建议。每次预测额外使用一次模型请求，不会自动发送。",
    ),
    toggle,
    notice,
    btn("MCP 服务", () => $("#mcp").click()),
    btn("插件与连接", () => $("#plugins").click()),
    btn($("#cliVersion").textContent, showVersions),
  );
  if (profileData.terminal) {
    const a = el("a", "打开终端 ↗");
    a.href = "/";
    a.target = "_blank";
    a.rel = "noopener";
    r.append(a);
  }
}
$("#menu").onclick = () => document.body.classList.toggle("fold");
if (mobile()) document.body.classList.add("fold");
$("main").addEventListener("click", (e) => {
  if (mobile() && !e.target.closest("#menu"))
    document.body.classList.add("fold");
});
const archiveIcon = () => $("#archive svg").cloneNode(true);
$("#archiveCurrent").prepend(archiveIcon());
let listVersion = 0,
  changingArchive = "",
  undoTimer;
function groupKey(thread) {
  return pins.includes(thread.id) ? "置顶" : thread.cwd;
}
function draw() {
  const root = $("#list");
  root.replaceChildren();
  const groups = new Map();
  for (const r of rows) {
    const key = groupKey(r);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  for (const [k, rs] of [...groups].sort(
    ([a], [b]) => Number(b === "置顶") - Number(a === "置顶"),
  )) {
    const group = btn(
      k === "/home/node" ? "主目录" : k.split("/").pop(),
      () => {
        collapsed.has(k) ? collapsed.delete(k) : collapsed.add(k);
        draw();
      },
    );
    group.className = "group";
    group.ariaExpanded = String(!collapsed.has(k));
    group.prepend($("#folder").content.cloneNode(true));
    root.append(group);
    if (collapsed.has(k)) continue;
    for (const r of rs) {
      const row = el("div", "", "thread");
      const active = running.includes(r.id);
      const b = btn((active ? "● " : "") + r.name, () => openThread(r));
      b.title = r.name;
      b.classList.toggle("chosen", r.id === id);
      row.append(b);
      if (!archived && !active) {
        const action = btn("", () => changeArchive(r.id, false));
        action.className = "quickArchive";
        action.title = "归档对话";
        action.ariaLabel = "归档 " + r.name;
        action.append(archiveIcon());
        action.disabled = !!changingArchive || (busy && r.id === id);
        row.append(action);
      }
      root.append(row);
    }
  }
  if (cursor) root.append(btn("加载更多", () => list(true)));
  else if (archived && !rows.length)
    root.append(el("small", "暂无已归档对话", "empty"));
}
async function list(more = false) {
  const version = ++listVersion,
    r = await api("list", { cursor: more ? cursor : null, archived });
  if (version !== listVersion) return;
  const merged = new Map((more ? rows : []).map((row) => [row.id, row]));
  for (const row of r.rows) merged.set(row.id, row);
  rows = [...merged.values()];
  cursor = r.cursor;
  running = r.running;
  draw();
  controls();
}
function promoteThread(directory) {
  // A list request started before the send receipt may still have the old order.
  ++listVersion;
  const current = rows.find((r) => r.id === id) || {
    id,
    name: $("#title").textContent,
    cwd: directory,
  };
  selectedThread = current;
  rows = [current, ...rows.filter((r) => r.id !== id)];
  collapsed.delete(groupKey(current));
  const root = $("#list");
  const before = root.querySelector(".chosen")?.getBoundingClientRect().top;
  draw();
  const chosen = root.querySelector(".chosen");
  const bounds = root.getBoundingClientRect();
  const rect = chosen.getBoundingClientRect();
  if (rect.top < bounds.top || rect.bottom > bounds.bottom)
    root.scrollTop = Math.max(0, root.scrollTop + rect.top - bounds.top - 37);
  if (before !== chosen.getBoundingClientRect().top)
    enter(chosen.parentElement, 16);
}
function setArchiveMode(value) {
  ++listVersion;
  archived = value;
  rows = [];
  cursor = null;
  $("#archive span").textContent = $("#archive").title = value
    ? "返回对话"
    : "已归档";
  $("#archive").classList.toggle("chosen", value);
  $("#listLabel").textContent = value ? "已归档对话" : "项目";
  $("#choose").hidden = value;
  $("#list").scrollTop = 0;
}
$("#archive").onclick = () => {
  if (busy || !ready) return;
  setArchiveMode(!archived);
  openThread();
  list();
};
$("#returnToChats").onclick = () => $("#archive").click();
function copy(text) {
  return btn("复制", async (e) => {
    await navigator.clipboard.writeText(text);
    const button = e.currentTarget || e.target;
    button.textContent = "已复制";
    setTimeout(() => (button.textContent = "复制"), 1400);
  });
}
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
function enter(node, offset = 6) {
  if (reduced.matches || document.hidden) return;
  node.animate(
    [
      { opacity: 0.35, transform: "translateY(" + offset + "px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 190, easing: "cubic-bezier(.2,.75,.3,1)" },
  );
}
const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
let stream,
  streamKey = "",
  phaseStart = 0,
  phase = "",
  pollTimer,
  pollVersion = 0;
function nearEnd() {
  return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 100;
}
function status(label = "") {
  if (phase === label && state.classList.contains("working") === !!label)
    return;
  phase = label;
  state.classList.toggle("working", !!label);
  if (!label) {
    state.replaceChildren();
    phaseStart = 0;
    return;
  }
  phaseStart ||= Date.now();
  const current = state.querySelector(".phase");
  if (current) current.textContent = label;
  else
    state.replaceChildren(
      el("span", label, "phase"),
      el("span", "0 秒", "clock"),
    );
}
setInterval(() => {
  const clock = $("#state .clock");
  if (clock)
    clock.textContent = Math.floor((Date.now() - phaseStart) / 1000) + " 秒";
}, 500);
function watch(turn) {
  const current = id,
    key = current + "/" + turn;
  if (streamKey === key) return;
  stream?.abort();
  const controller = (stream = new AbortController());
  streamKey = key;
  (async () => {
    try {
      const r = await fetch("/desktop/api", {
        method: "POST",
        headers: { "x-desktop": "1" },
        body: JSON.stringify({
          op: "stream",
          id: current,
          turn,
          incremental: true,
        }),
        signal: controller.signal,
      });
      if (!r.ok) return;
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done || current !== id || stream !== controller) break;
        buf += value;
        const parts = buf.split("\n");
        buf = parts.pop();
        for (const line of parts) {
          const data = JSON.parse(line);
          receive(data);
        }
      }
    } catch {
    } finally {
      if (stream === controller) {
        streamKey = "";
        if (current === id) schedule(120);
      }
    }
  })();
}
function schedule(ms) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, ms);
}

// Rewrite only Markdown links to generated files before sanitizing the HTML.
function answerMarkdown(text) {
  return marked.parse(text, {
    walkTokens(token) {
      const prefix = "sandbox:/mnt/data/";
      if (token.type !== "link" || !token.href.startsWith(prefix)) return;
      try {
        const name = decodeURIComponent(token.href.slice(prefix.length));
        if (name && !name.startsWith(".") && !/[\/\\\x00-\x1f\x7f]/.test(name))
          token.href = "/desktop/download?name=" + encodeURIComponent(name);
      } catch {
        // Leave malformed URLs to DOMPurify.
      }
    },
  });
}
// A request stays mounted while text arrives, including between pointerdown
// and click. Async questions belong to an assistant message, while a tool
// prompt has a server request id and must receive a structured reply.
const questionCards = new Map();
function questionCard(key, questions, submit) {
  const existing = questionCards.get(key);
  if (existing) return existing;
  const card = el("div", "", "question-card");
  questionCards.set(key, card);
  const notice = el("small");
  notice.setAttribute("role", "status");
  const confirm = btn("提交回答", async () => {
    if (confirm.disabled || !complete()) return;
    lock(true);
    notice.textContent = "提交中…";
    try {
      await submit(values.slice());
      notice.textContent = "已提交";
      confirm.hidden = true;
      for (const input of card.querySelectorAll('input[type="password"]'))
        input.value = "";
      values.fill("");
    } catch (error) {
      notice.textContent = error.message;
      lock(false);
    }
  });
  const values = questions.map(() => "");
  const complete = () => values.every((v) => v.trim());
  function lock(busy) {
    for (const control of card.querySelectorAll("button,input"))
      control.disabled = busy;
    confirm.disabled = busy || !complete();
  }
  questions.forEach((q, n) => {
    const group = el("fieldset");
    group.append(el("legend", q.question || q.title || q.header));
    const input = el("input");
    input.type = q.isSecret ? "password" : "text";
    input.autocomplete = "off";
    input.placeholder = q.options?.length ? "或填写其他答案" : "填写答案";
    input.setAttribute("aria-label", input.placeholder);
    const buttons = [];
    function choose(value, selected) {
      values[n] = value;
      for (const b of buttons)
        b.setAttribute("aria-pressed", String(b === selected));
      if (selected) input.value = "";
      confirm.disabled = !complete();
    }
    for (const option of q.options || []) {
      const label = typeof option === "string" ? option : option.label;
      const b = btn(label, () => choose(label, b));
      b.setAttribute("aria-pressed", "false");
      if (option.description) b.append(el("small", option.description));
      buttons.push(b);
      group.append(b);
    }
    input.oninput = () => choose(input.value);
    group.append(input);
    card.append(group);
  });
  const actions = el("div", "", "question-actions");
  actions.append(notice, confirm);
  card.append(actions);
  lock(false);
  return card;
}
function asyncQuestions(item) {
  const thread = id;
  return questionCard(
    JSON.stringify(["async", id, item.id]),
    item.questions,
    async (values) => {
      if (thread !== id || !ready || archived || busy)
        throw Error("请在当前对话可发送时重试");
      const text = item.questions
        .map((q, n) => q.title + "\n" + values[n])
        .join("\n\n");
      // Use the normal steering/receipt path without consuming a composer draft.
      await new Promise((resolve, reject) => {
        outbox.push({
          original: text,
          files: [],
          cwd: cwd(),
          model: model.value,
          effort: effort.value,
          requestId: crypto.randomUUID(),
          question: { resolve, reject },
        });
        updateQueue();
        drain();
      });
    },
  );
}
function renderRequests(requests) {
  const root = $("#requests"),
    wanted = new Set();
  for (const request of requests) {
    const key = JSON.stringify(["request", id, request.turn, request.id]);
    wanted.add(key);
    if ([...root.children].some((child) => child.dataset.request === key))
      continue;
    let card;
    if (request.kind === "input") {
      card = questionCard(key, request.questions, (values) =>
        api("answer", {
          id: request.id,
          thread: request.thread,
          turn: request.turn,
          values,
        }),
      );
    } else {
      card = el("div");
      const error = el("small");
      card.append(el("pre", request.label));
      for (const decision of ["accept", "decline"]) {
        card.append(
          btn(decision === "accept" ? "允许一次" : "拒绝", async () => {
            for (const b of card.querySelectorAll("button")) b.disabled = true;
            try {
              await api("approve", { id: request.id, decision });
              error.textContent = "已提交";
            } catch (e) {
              error.textContent = e.message;
              for (const b of card.querySelectorAll("button"))
                b.disabled = false;
            }
          }),
        );
      }
      card.append(error);
    }
    card.dataset.request = key;
    root.append(card);
  }
  for (const child of [...root.children])
    if (!wanted.has(child.dataset.request)) {
      questionCards.delete(child.dataset.request);
      child.remove();
    }
}

function formatAnswer(a, text, highlight = true) {
  a.innerHTML = DOMPurify.sanitize(answerMarkdown(text || ""), {
    ALLOWED_TAGS:
      "p br h1 h2 h3 h4 h5 h6 pre code a ul ol li strong em table tr td th tbody thead hr blockquote del".split(
        " ",
      ),
    ALLOWED_ATTR: ["href", "class"],
  });
  a.querySelectorAll("a").forEach((l) => {
    l.target = "_blank";
    l.rel = "noopener noreferrer";
  });
  a.querySelectorAll("pre code").forEach((c) => {
    if (highlight && c.textContent.length < 30000) hljs.highlightElement(c);
    c.parentNode.prepend(copy(c.textContent));
  });
}
function render(root, turns) {
  root.replaceChildren();
  for (const t of turns) {
    for (const i of t.items) {
      if (i.type === "userMessage") {
        const text = i.content
          .filter(
            (c) =>
              !["skill", "mention"].includes(c.type) &&
              !c.text?.startsWith("<browser_device>"),
          )
          .map((c) => c.text ?? "[图片]")
          .join("\n");
        if (
          text.startsWith("# AGENTS.md") ||
          text.startsWith("<environment_context>")
        ) {
          const d = el("details");
          d.append(el("summary", "工作区上下文"), el("pre", text));
          root.append(d);
        } else root.append(el("div", text, "user"));
        root.lastElementChild.dataset.item = i.id;
      } else if (i.type === "agentMessage") {
        const a = el("div", "", "answer");
        a.dataset.item = i.id;
        formatAnswer(a, i.text);
        a.append(copy(i.text));
        root.append(a);
        if (i.questions?.length && !archived) root.append(asyncQuestions(i));
      } else if (i.type !== "reasoning") {
        const d = el("details");
        d.append(
          el(
            "summary",
            (i.status === "inProgress" ? "◌ " : "› ") +
              (i.command || i.tool || i.type),
          ),
          el("pre", i.aggregatedOutput || JSON.stringify(i, null, 2)),
        );
        root.append(d);
      }
    }
    if (t.error) {
      const reason = {
        rateLimitExceeded: "Codex 请求过于频繁，请稍后再试。",
        unauthorized: "Codex 登录已失效，请在终端重新登录。",
        contextWindowExceeded: "对话过长，请新建对话后再试。",
      }[t.error.codexErrorInfo];
      if (t.error.codexErrorInfo === "usageLimitExceeded")
        root.append(quotaWarning(t.error.limits));
      else root.append(el("div", reason || "Codex 未完成这次任务。"));
      const details = el("details");
      details.append(el("summary", "错误详情"), el("pre", t.error.message));
      root.append(details);
      const message = t.items.findLast((i) => i.type === "userMessage");
      if (
        message &&
        !archived &&
        message.content.every((c) => c.type === "text")
      ) {
        root.append(
          btn("放回输入框", () => {
            const text = message.content
              .filter((c) => !c.text?.startsWith("<browser_device>"))
              .map((c) => c.text)
              .join("\n");
            input.value = [input.value, text].filter(Boolean).join("\n");
            input.oninput();
            input.focus();
          }),
        );
      }
    }
  }
}
let turns = [];
const expected = new Map();
function controls() {
  const active = running.includes(id);
  $("#stop").hidden = !active;
  $("#send").ariaLabel = $("#send").title = busy
    ? "加入发送队列"
    : active
      ? "补充消息"
      : "发送";
  input.placeholder = active
    ? "补充要求，按发送加入当前任务"
    : "向 Codex 提问或描述任务";
  $("#send").disabled = !ready || (!!id && changingArchive === id);
  $("#add").disabled = !ready;
  $("#archive").disabled = busy;
  $("#archiveCurrent").hidden = !id || archived;
  $("#archiveCurrent").disabled = busy || active || !!changingArchive;
  $("#archiveCurrent").title = active ? "任务结束后可归档" : "归档当前对话";
  $("#archiveIntro").hidden = !archived || !!id;
  $("#composer").hidden = archived;
  $("#restore").hidden = !archived || !id;
  $("#restore").disabled = $("#undoArchive").disabled = !!changingArchive;
}
async function changeArchive(target, restore) {
  if (
    !target ||
    changingArchive ||
    (busy && target === id) ||
    running.includes(target)
  )
    return;
  changingArchive = target;
  controls();
  const notice = $("#archiveNotice");
  try {
    await api(restore ? "unarchive" : "archive", { id: target });
    ++listVersion;
    rows = rows.filter((r) => r.id !== target);
    clearTimeout(undoTimer);
    notice.hidden = restore;
    if (!restore) {
      $("#undoArchive").onclick = () => changeArchive(target, true);
      undoTimer = setTimeout(() => (notice.hidden = true), 8000);
    }
    if (target === id) {
      if (restore) {
        setArchiveMode(false);
        $("aside").hidden = true;
      } else await openThread();
    }
  } finally {
    changingArchive = "";
    controls();
    draw();
  }
  if (restore && target === id) input.focus();
  if (!busy) await list();
}
$("#archiveCurrent").onclick = () => changeArchive(id, false);
$("#restore").onclick = () => changeArchive(id, true);
let currentLive,
  currentRequests = [],
  frameId;
const liveItems = new Map();
// Limit the smoothing queue to a few frames. A slow frame or a final
// message always catches up, without replaying the answer from the start.
function appendVisible(entry, text) {
  entry.node.appendData(text);
  // Keep the unfinished paragraph as one text node. Format only closed
  // blocks while streaming, then parse the full Markdown on item completion.
  if (!text.includes("\n")) return;
  const pending = entry.node.data;
  const end = pending.lastIndexOf("\n\n");
  if (end < 0) return;
  const block = pending.slice(0, end + 2);
  if ((block.match(/^ {0,3}(?:```|~~~)/gm) || []).length % 2 !== 0) return;
  const fragment = el("div");
  formatAnswer(fragment, block, false);
  entry.node.parentNode.before(...fragment.childNodes);
  entry.node.deleteData(0, end + 2);
}
function flushText() {
  frameId = 0;
  const follow = nearEnd();
  let pending = false;
  for (const entry of liveItems.values()) {
    if (!entry.queue?.length) continue;
    const count =
      reduced.matches || document.hidden || performance.now() - entry.since > 95
        ? entry.queue.length
        : Math.max(1, Math.ceil(entry.queue.length / 3));
    appendVisible(entry, entry.queue.splice(0, count).join(""));
    if (entry.queue.length) pending = true;
  }
  if (follow) feed.scrollTop = feed.scrollHeight;
  if (pending) frameId = requestAnimationFrame(flushText);
}
function clearLive(keepTurn) {
  cancelAnimationFrame(frameId);
  frameId = 0;
  currentLive = undefined;
  currentRequests = [];
  liveItems.clear();
  for (const node of [...$("#live").children])
    if (!keepTurn || node.dataset.previewTurn !== keepTurn) node.remove();
  renderRequests([]);
}
function updateItem(item) {
  if (item.type === "reasoning") return;
  if (item.type === "userMessage") {
    const pending = [...$("#live").querySelectorAll("[data-preview]")].find(
      (n) =>
        n.dataset.preview === item.clientId ||
        n.textContent === item.content?.[0]?.text,
    );
    if (
      pending &&
      pending.textContent === item.content?.[0]?.text &&
      item.content.length === 1
    ) {
      delete pending.dataset.preview;
      delete pending.dataset.previewTurn;
      pending.dataset.item = item.id;
      const root = el("div", "", "live-item");
      pending.before(root);
      root.append(pending);
      liveItems.set(item.id, { root });
      return;
    }
    pending?.remove();
  }
  let entry = liveItems.get(item.id);
  if (!entry) {
    const root = el("div", "", "live-item");
    $("#live").append(root);
    entry = { root };
    liveItems.set(item.id, entry);
  }
  const open = entry.root.querySelector("details")?.open;
  entry.queue = null;
  entry.node = null;
  render(entry.root, [{ id: currentLive.id, items: [item] }]);
  if (open && entry.root.querySelector("details"))
    entry.root.querySelector("details").open = true;
}
function appendText(itemId, delta) {
  const item = (currentLive.items[itemId] ??= {
    id: itemId,
    type: "agentMessage",
    text: "",
  });
  if (!liveItems.has(itemId)) updateItem(item);
  const entry = liveItems.get(itemId);
  if (!entry.queue) {
    const a = entry.root.querySelector(".answer");
    if (!a) return;
    const p = el("p", "", "stream-text");
    entry.node = document.createTextNode("");
    p.append(entry.node);
    a.replaceChildren(p, copy(""));
    appendVisible(entry, item.text || "");
    entry.queue = [];
  }
  item.text += delta;
  if (!entry.queue.length) entry.since = performance.now();
  if (delta.length > 500 || reduced.matches || document.hidden) {
    const follow = nearEnd();
    appendVisible(entry, entry.queue.join("") + delta);
    entry.queue.length = 0;
    if (follow) feed.scrollTop = feed.scrollHeight;
  } else {
    for (const part of segments.segment(delta)) entry.queue.push(part.segment);
    if (!frameId) frameId = requestAnimationFrame(flushText);
  }
}
function updatePhase() {
  if (!currentLive) return;
  const last = Object.values(currentLive.items).at(-1);
  status(
    currentRequests.length
      ? "等待确认"
      : last?.type === "agentMessage" && last.text
        ? "正在回复"
        : last?.type === "commandExecution" && last.status === "inProgress"
          ? "正在执行命令"
          : last?.type === "mcpToolCall" && last.status === "inProgress"
            ? "正在使用工具"
            : "正在思考",
  );
}
function receive(data) {
  if (data.live) return live(data);
  if (!currentLive || data.ping || data.refresh) return;
  if (typeof data.delta === "string") {
    const first = !currentLive.items[data.itemId]?.text;
    appendText(data.itemId, data.delta);
    if (first) updatePhase();
    return;
  }
  const follow = nearEnd();
  if (data.item) {
    currentLive.items[data.item.id] = data.item;
    updateItem(data.item);
  }
  if (data.requests) {
    currentRequests = data.requests;
    renderRequests(currentRequests);
  }
  updatePhase();
  if (follow) feed.scrollTop = feed.scrollHeight;
}
function live(r) {
  const follow = nearEnd();
  liveTurn = r.live?.id || "";
  if (!r.live || currentLive?.id !== r.live.id) clearLive(r.live?.id);
  if (r.live) {
    dismissPrediction();
    if (!running.includes(id)) {
      running.push(id);
      controls();
      draw();
    }
    const previous = currentLive;
    currentLive = r.live;
    for (const item of Object.values(currentLive.items)) {
      if (
        !previous ||
        JSON.stringify(previous.items[item.id]) !== JSON.stringify(item)
      )
        updateItem(item);
    }
    watch(r.live.id);
  }
  currentRequests = r.requests || [];
  renderRequests(currentRequests);
  updatePhase();
  if (follow) feed.scrollTop = feed.scrollHeight;
}
let readVersion = 0;
async function read(more = false, anchor) {
  const version = ++readVersion;
  const current = id,
    pendingTurn = expected.get(id),
    r = await api("read", {
      id,
      cursor: more ? older : anchor?.turnCursor || null,
      anchor: !!anchor && !anchor.legacy,
    });
  if (version !== readVersion) return;
  if (current !== id || pendingTurn !== expected.get(id)) return;
  older = r.cursor;
  turns = r.turns.concat(more ? turns : []).filter((t) => t.id !== r.live?.id);
  const pos = feed.scrollHeight,
    follow = anchor || !expected.has(id) || nearEnd();
  if (turns.some((t) => t.id === expected.get(id) && t.status !== "inProgress"))
    expected.delete(id);
  render($("#history"), turns);
  if (older) $("#history").prepend(btn("查看更早消息", () => read(true)));
  // A history fetch may predate deltas already received on the live stream.
  if (!streamKey || !currentLive || currentLive.id !== r.live?.id) live(r);
  if (more) feed.scrollTop = feed.scrollHeight - pos;
  else if (follow) feed.scrollTop = feed.scrollHeight;
  return r.live ? null : turns.at(-1);
}
function draft() {
  const text = [
    ...outbox.filter((m) => !m.question).map((m) => m.original),
    input.value,
  ]
    .filter(Boolean)
    .join("\n");
  try {
    if (text) localStorage.setItem("draft:" + id, text);
    else localStorage.removeItem("draft:" + id);
  } catch {
    $("#delivery").textContent = "浏览器存储空间不足，草稿仅保留在当前页面";
  }
}
let selectedThread, pickers;
async function openThread(r, anchor) {
  if (busy || !ready) return;
  dismissPrediction();
  selectedThread = r;
  $("#hits").hidden = !anchor;
  $("#delivery").textContent = "";
  $("#continuation").textContent = "";
  draft();
  if (!moving && id !== (r?.id || "")) {
    past.push(id);
    future.length = 0;
  }
  if (id !== (r?.id || "")) files = [];
  id = r?.id || "";
  localStorage.current = id;
  pickers.load(r);
  input.value = localStorage["draft:" + id] || "";
  attachments();
  if (mobile()) document.body.classList.toggle("fold", !!id || !archived);
  $("aside").hidden = true;
  $("#title").textContent = r?.name || (archived ? "已归档" : "新对话");
  $("#welcome").hidden = !!id || archived;
  $("#history").replaceChildren();
  clearLive();
  questionCards.clear();
  liveTurn = "";
  stream?.abort();
  stream = null;
  streamKey = "";
  phaseStart = 0;
  state.textContent = "";
  phase = "";
  state.classList.remove("working");
  if (running.includes(id)) status("正在思考");
  draw();
  controls();
  if (id) {
    await read(false, anchor);
    if (r.id === id && !anchor) enter($("#history"));
  } else if (!archived) input.focus();
}
$("#new").onclick = () => {
  if (archived) $("#archive").click();
  else openThread();
};
function cwd() {
  return (
    rows.find((r) => r.id === id)?.cwd ||
    (selectedThread?.id === id && selectedThread.cwd) ||
    project.value
  );
}
function panel(title) {
  $("aside").hidden = false;
  $("#panel").textContent = title;
  const root = el("div");
  $("#content").replaceChildren(root);
  if (mobile()) document.body.classList.add("fold");
  return root;
}
$("#close").onclick = () => ($("aside").hidden = true);
$("#more").onclick = () => {
  const root = panel("会话选项");
  root.append(
    btn("搜索对话", () => showFinder(id ? "current" : "all")),
    btn("刷新列表", () => list()),
    btn("Codex CLI 更新", showVersions),
    btn("切换完成通知", async () => {
      state.textContent = await toggleNotifications();
    }),
  );
  if (!id) return;
  root.append(
    btn(pins.includes(id) ? "取消置顶" : "置顶", () => {
      pins = pins.includes(id) ? pins.filter((x) => x !== id) : [id, ...pins];
      localStorage.pins = JSON.stringify(pins);
      draw();
      $("#close").click();
    }),
    btn("重命名", async () => {
      const name = prompt("会话名称");
      if (name) {
        await api("rename", { id, name });
        $("#title").textContent = name;
        await list();
      }
    }),
    btn(archived ? "恢复" : "归档", () => changeArchive(id, archived)),
  );
};
async function browse(file = "") {
  const data = await api("files", { file, cwd: cwd() });
  const root = panel(file || cwd());
  if (file)
    root.append(
      btn("← 上一级", () => browse(file.split("/").slice(0, -1).join("/"))),
    );
  if (typeof data === "string") root.append(el("pre", data));
  else
    for (const f of data)
      root.append(
        btn((f.dir ? "▸ " : "　") + f.name, () =>
          browse([file, f.name].filter(Boolean).join("/")),
        ),
      );
}
$("#files").onclick = () => browse();
$("#diff").onclick = async () => {
  const root = panel("Git 变更");
  const d = await api("diff", { cwd: cwd() });
  root.append(el("pre", d.trim() || "没有变更"));
};
for (const [op, label] of [
  ["skills", "技能"],
  ["plugins", "插件"],
  ["mcp", "MCP 服务"],
]) {
  const show = async () => {
    if (op === "plugins") return showMarket();
    const root = panel(label);
    root.textContent = "正在加载" + label + "…";
    try {
      const data = await api(op, { cwd: cwd() });
      const filter = el("input"),
        list = el("div"),
        tools = el("div", "", "panelTools");
      filter.type = "search";
      filter.placeholder = "搜索" + label;
      filter.setAttribute("aria-label", filter.placeholder);
      tools.append(filter, btn("刷新", show));
      root.replaceChildren(tools, list);
      filter.oninput = () => {
        const matches = data.filter((x) =>
          x.toLowerCase().includes(filter.value.trim().toLowerCase()),
        );
        list.replaceChildren(
          el("small", "共 " + matches.length + " 项"),
          ...matches.map((x) => el("div", x, "resourceName")),
        );
      };
      filter.oninput();
    } catch {
      root.replaceChildren(
        el("p", label + "加载失败，请稍后重试。"),
        btn("重新加载", show),
      );
    }
  };
  $("#" + op).onclick = show;
}
const MiB = 1024 * 1024;
const transfers = new WeakMap();
let uploading;
function fileSize(bytes) {
  return bytes < 1024
    ? bytes + " B"
    : bytes < MiB
      ? Math.ceil(bytes / 1024) + " KB"
      : (bytes / MiB).toFixed(1) + " MB";
}
$("#cancelUpload").onclick = () => uploading?.abort();
for (const event of ["dragover", "drop"])
  $("main").addEventListener(event, (e) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    if (event === "drop" && ready && !archived) add(e.dataTransfer.files);
  });

async function sendChunk(state, bytes, signal) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const digest = Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  for (let i = 0; ; i++) {
    try {
      const r = await fetch("/desktop/upload", {
        method: "POST",
        body: bytes,
        headers: {
          "x-desktop": "1",
          "x-upload-id": state.id,
          "x-upload-offset": String(state.offset),
          "x-chunk-sha256": digest,
          "x-chunk-size": String(bytes.byteLength),
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      });
      if (r.status === 401) {
        requireLogin();
        throw Error("请登录");
      }
      if (r.status >= 500) throw new TypeError();
      const result = await r.json().catch(() => null);
      if (!r.ok || result?.offset !== state.offset + bytes.byteLength)
        throw Error(result?.error || "分块上传失败");
      state.offset = result.offset;
      return;
    } catch (e) {
      if (
        signal.aborted ||
        !["TypeError", "TimeoutError"].includes(e.name) ||
        i >= 2
      )
        throw e;
      await new Promise((resolve) => setTimeout(resolve, 700 * (i + 1)));
    }
  }
}

async function uploadFiles(items) {
  if (!items.length) return [];
  const progress = $("#uploadProgress"),
    label = progress.querySelector("span"),
    bar = progress.querySelector("progress");
  uploading = new AbortController();
  const signal = uploading.signal;
  progress.hidden = false;
  const ids = [];
  try {
    for (const [i, f] of items.entries()) {
      const show = (offset) => {
        const percent = Math.floor((offset / f.size) * 100);
        label.textContent =
          "上传 " +
          (i + 1) +
          "/" +
          items.length +
          " · " +
          percent +
          "% · " +
          f.name;
        bar.value = percent;
      };
      show(0);
      signal.throwIfAborted();
      let state = transfers.get(f);
      if (!state || Date.now() - state.started > 12 * 3600000) {
        state = await api("beginUpload", { name: f.name, size: f.size });
        state.started = Date.now();
        transfers.set(f, state);
      }
      while (state.offset < f.size) {
        signal.throwIfAborted();
        const bytes = await f
          .slice(state.offset, state.offset + state.chunkSize)
          .arrayBuffer();
        await sendChunk(state, bytes, signal);
        show(state.offset);
      }
      ids.push(state.id);
    }
    signal.throwIfAborted();
    return ids;
  } catch (e) {
    throw Error(
      (signal.aborted
        ? "上传已取消"
        : "上传失败：" + (e.name === "TypeError" ? "网络中断" : e.message)) +
        "。消息尚未发送，文件已保留。",
    );
  } finally {
    uploading = null;
    progress.hidden = true;
  }
}
function attachments() {
  if (files.length) dismissPrediction();
  $("#fileHint").hidden = !files.length;
  $("#attachments").replaceChildren(
    ...files.map((f, i) =>
      btn(f.name + " · " + fileSize(f.size) + " ×", () => {
        files.splice(i, 1);
        attachments();
      }),
    ),
  );
}
function add(items) {
  let total = files.reduce((sum, f) => sum + f.size, 0);
  const rejected = [];
  for (const f of items) {
    if (
      !f.size ||
      f.size > 512 * MiB ||
      files.length >= 32 ||
      total + f.size > 1024 * MiB
    ) {
      rejected.push(f.name);
      continue;
    }
    total += f.size;
    files.push(f);
  }
  if (rejected.length)
    $("#delivery").textContent =
      "未添加 " +
      rejected.join("、") +
      "。文件不能为空，最多 32 个，单个 512 MB，合计 1 GB。";
  attachments();
}
$("#add").onclick = () => $("#upload").click();
$("#upload").onchange = (e) => {
  add(e.target.files);
  e.target.value = "";
};
input.onpaste = (e) => {
  if (e.clipboardData.files.length) {
    e.preventDefault();
    add(e.clipboardData.files);
  }
};
input.oninput = () => {
  dismissPrediction();
  input.style.height = "auto";
  input.style.height = input.scrollHeight + "px";
  draft();
};
function send() {
  if (id && changingArchive === id) return;
  if (!ready || archived || (!input.value.trim() && !files.length)) return;
  if (!$("#hits").hidden) {
    $("#hits").hidden = true;
    read().catch(() => schedule(100));
  }
  outbox.push({
    original: input.value,
    files,
    cwd: cwd(),
    model: model.value,
    effort: effort.value,
    requestId: crypto.randomUUID(),
  });
  input.value = "";
  files = [];
  attachments();
  input.oninput();
  input.focus();
  updateQueue();
  if (!busy) drain();
}
function updateQueue() {
  const pending = $("#outbox");
  // A normal send already has a status line. Keep a multi-message queue
  // visible until the final receipt, without inserting a row for one POST.
  pending.hidden =
    !outbox.length || (outbox.length === 1 && !pending.textContent);
  pending.textContent = outbox.length
    ? (outbox.length > 1 ? "待发送 " + outbox.length + " 条 · " : "发送中 · ") +
      (outbox[0].original.trim() || outbox[0].files[0].name).slice(0, 80)
    : "";
}
async function drain() {
  busy = true;
  ++pollVersion;
  schedule(1000);
  controls();
  try {
    while (outbox.length) {
      await deliverNext(outbox[0]);
    }
  } catch (error) {
    // Keep later messages in order, including anything typed during the wait.
    for (const entry of outbox) entry.question?.reject(error);
    input.value = [
      ...outbox.filter((m) => !m.question).map((m) => m.original),
      input.value,
    ]
      .filter(Boolean)
      .join("\n");
    files = [...outbox.flatMap((m) => m.files), ...files];
    outbox.length = 0;
    attachments();
    input.oninput();
    updateQueue();
    if (!running.includes(id)) status();
    if (!id && !archived) $("#welcome").hidden = false;
    $("#delivery").textContent = [
      "TimeoutError",
      "TypeError",
      "AbortError",
    ].includes(error.name)
      ? "发送确认中断，草稿已保留。请核对会话后再重试。"
      : error.message;
  } finally {
    busy = false;
    controls();
    schedule(100);
  }
}
async function deliverNext({
  original,
  files: sentFiles,
  requestId,
  question,
  ...settings
}) {
  const originalId = id,
    active = running.includes(id);
  const notice = $("#delivery");
  notice.textContent = "";
  if (!id) $("#welcome").hidden = true;
  if (!active) status("正在发送");
  let waiting;
  try {
    const uploads = await uploadFiles(sentFiles);
    const text = original;
    waiting = setTimeout(() => {
      notice.textContent = "正在等待服务确认，仍可继续发送…";
    }, 3000);
    const payload = {
      id,
      text,
      uploads,
      requestId,
      ...settings,
      targetTurn: active ? liveTurn || undefined : undefined,
    };
    let r = await sendWithReceipt(payload);
    while (r.waitForIdle) {
      clearTimeout(waiting);
      notice.textContent = "正在压缩上下文或审查，结束后会自动发送。";
      do {
        await new Promise((resolve) => setTimeout(resolve, 1200));
      } while ((await api("live", { id: r.id })).live);
      // The previous request was explicitly rejected before delivery.
      payload.requestId = crypto.randomUUID();
      payload.targetTurn = undefined;
      notice.textContent = "";
      r = await sendWithReceipt(payload);
    }
    outbox.shift();
    question?.resolve();
    updateQueue();
    if (originalId !== r.id) {
      localStorage.removeItem("draft:" + originalId);
      id = r.id;
      pickers.adopt(originalId);
      if (r.forked) {
        $("#title").textContent = "副本 · " + $("#title").textContent;
        $("#continuation").textContent =
          "已在副本中继续。原终端后续进度不会同步到这里。";
        clearLive();
        questionCards.clear();
      }
    }
    liveTurn = r.turn;
    draft();
    expected.set(id, r.turn);
    localStorage.current = id;
    $("#welcome").hidden = true;
    if (!running.includes(id)) running.push(id);
    notice.textContent = "";
    if (!r.steered) status("正在思考");
    watch(r.turn);
    schedule(450);
    const preview = [text, ...sentFiles.map((f) => "📎 " + f.name)]
      .filter(Boolean)
      .join("\n");
    if (
      !r.steered ||
      ![...$("#live").querySelectorAll(".user")].some(
        (x) => x.textContent === text,
      )
    ) {
      const message = el("div", preview, "user");
      message.dataset.preview = payload.requestId;
      message.dataset.previewTurn = r.turn;
      $("#live").append(message);
    }
    feed.scrollTop = feed.scrollHeight;
    if (!originalId) $("#title").textContent = preview.slice(0, 40);
    promoteThread(settings.cwd);
  } finally {
    clearTimeout(waiting);
  }
}
$("#stop").onclick = async () => {
  await api("stop", { id });
  schedule(100);
};
$("#send").onmousedown = (e) => {
  if (document.activeElement === input) e.preventDefault();
};
$("#send").onclick = send;
function mentionPicker() {
  const box = el("div", "", "mentionPicker");
  box.hidden = true;
  box.id = "mentionOptions";
  box.setAttribute("role", "listbox");
  input.setAttribute("aria-controls", box.id);
  input.setAttribute("aria-autocomplete", "list");
  document.body.append(box);
  let request,
    directory,
    selected = 0,
    version = 0;
  function close() {
    version++;
    box.hidden = true;
    request = null;
    input.removeAttribute("aria-activedescendant");
  }
  function position() {
    if (box.hidden) return;
    const r = input.getBoundingClientRect();
    box.style.left = r.left + "px";
    box.style.width = r.width + "px";
    box.style.bottom = innerHeight - r.top + 8 + "px";
    box.style.maxHeight =
      Math.min(310, r.top - (window.visualViewport?.offsetTop || 0) - 14) +
      "px";
  }
  function highlight(index) {
    box.children[selected]?.setAttribute("aria-selected", "false");
    selected = index;
    const row = box.children[index];
    row.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", row.id);
    row.scrollIntoView({ block: "nearest" });
  }
  async function update() {
    const end = input.selectionStart;
    const match = input.value
      .slice(0, end)
      .match(/(?<![\w.+@-])[@＠]([\w:\u4e00-\u9fff-]*)$/);
    if (
      !match ||
      end !== input.selectionEnd ||
      document.activeElement !== input
    )
      return close();
    const current = ++version;
    if (!request || directory !== cwd()) {
      directory = cwd();
      request = api("mentions", { cwd: directory });
    }
    box.hidden = false;
    box.textContent = "正在加载技能和插件…";
    position();
    try {
      const items = await request;
      if (current !== version) return;
      const q = match[1].toLowerCase();
      const hits = items
        .filter((i) => (i.token + " " + i.label).toLowerCase().includes(q))
        .sort(
          (a, b) =>
            Number(b.token.startsWith(q)) - Number(a.token.startsWith(q)),
        );
      if (!hits.length) return close();
      if (!q) {
        const firstDevice = hits.findIndex((item) => item.kind === "device");
        if (firstDevice > 0) hits.unshift(...hits.splice(firstDevice, 1));
        const firstSkill = hits.findIndex((item) => item.kind === "skill");
        if (firstSkill > 1) hits.splice(1, 0, ...hits.splice(firstSkill, 1));
      }
      box.replaceChildren();
      hits.forEach((item, index) => {
        const row = btn("", () => {
          if (current !== version || directory !== cwd()) return close();
          input.focus();
          input.setRangeText(
            "@" + item.token + " ",
            end - match[0].length,
            end,
            "end",
          );
          close();
          input.oninput();
        });
        row.id = "mention-" + index;
        row.tabIndex = -1;
        row.setAttribute("role", "option");
        row.onmousedown = (e) => e.preventDefault();
        row.append(
          el("span", item.label),
          el("small", item.description),
          el(
            "b",
            item.kind === "device"
              ? "设备"
              : item.kind === "skill"
                ? "技能"
                : "插件",
          ),
        );
        box.append(row);
      });
      highlight(0);
    } catch {
      if (current === version) {
        request = null;
        box.textContent = "技能和插件加载失败，请重新输入 @";
      }
    }
  }
  input.addEventListener("input", (e) => {
    if (!e.isComposing) update();
  });
  input.addEventListener("compositionend", update);
  input.addEventListener("click", update);
  input.addEventListener("blur", close);
  window.addEventListener("resize", position);
  window.visualViewport?.addEventListener("resize", position);
  return (e) => {
    if (box.hidden) return false;
    const count = box.children.length;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (count)
        highlight((selected + count + (e.key === "ArrowUp" ? -1 : 1)) % count);
    } else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
      if (count) box.children[selected].click();
      else if (!request) return false;
    } else {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) close();
      return false;
    }
    e.preventDefault();
    return true;
  };
}
const prediction = $("#prediction");
let predictionVersion = 0,
  composing = false;
function dismissPrediction() {
  predictionVersion++;
  prediction.hidden = true;
  input.removeAttribute("aria-describedby");
  prediction.firstElementChild.textContent = "";
  prediction.removeAttribute("title");
}
function canPredict() {
  return (
    ready &&
    id &&
    !archived &&
    !busy &&
    !composing &&
    !dialog.open &&
    localStorage.predictions !== "off" &&
    !input.value &&
    !files.length &&
    !outbox.length &&
    !running.includes(id) &&
    !currentRequests.length &&
    $("#hits").hidden &&
    $("#mentionOptions").hidden
  );
}
async function predict(turn) {
  if (!turn || turn.status !== "completed" || turn.error || !canPredict())
    return;
  const last = turn.items.findLast((i) => i.type === "agentMessage");
  if (!last?.text || last.questions?.length || last.delivery === "async")
    return;
  const thread = id,
    version = ++predictionVersion;
  try {
    const { text } = await api("predict", { id: thread, turn: turn.id });
    if (
      !text ||
      version !== predictionVersion ||
      thread !== id ||
      !canPredict() ||
      turns.at(-1)?.id !== turn.id
    )
      return;
    prediction.firstElementChild.textContent = text;
    prediction.lastElementChild.textContent = mobile() ? "点按采用" : "Tab";
    prediction.title = text;
    prediction.hidden = false;
    input.setAttribute("aria-describedby", "prediction");
  } catch {
    // Suggestions are optional. Never interrupt typing or the reply stream.
  }
}
function acceptPrediction() {
  if (prediction.hidden || !canPredict()) return;
  input.value = prediction.firstElementChild.textContent;
  input.oninput();
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
}
prediction.onmousedown = (e) => e.preventDefault();
prediction.onclick = acceptPrediction;
input.addEventListener("compositionstart", () => {
  composing = true;
  dismissPrediction();
});
input.addEventListener("compositionend", () => {
  composing = false;
});
window.addEventListener("storage", (event) => {
  if (event.key === "predictions" && event.newValue === "off")
    dismissPrediction();
});

const handleMention = mentionPicker();
input.onkeydown = (e) => {
  if (e.isComposing || composing || e.keyCode === 229 || handleMention(e))
    return;
  if (
    !prediction.hidden &&
    !e.shiftKey &&
    !e.altKey &&
    !e.metaKey &&
    !e.ctrlKey
  ) {
    if (e.key === "Escape") {
      e.preventDefault();
      dismissPrediction();
      return;
    }
    if ((e.key === "Tab" || (mobile() && e.key === " ")) && canPredict()) {
      e.preventDefault();
      acceptPrediction();
      return;
    }
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !mobile()) {
    e.preventDefault();
    send();
  }
};
async function poll() {
  const version = ++pollVersion;
  try {
    if (!dialog.open) {
      const current = id,
        streaming = !!streamKey,
        r = await api("live", { id, runningOnly: streaming });
      if (current !== id || version !== pollVersion) return;
      if (busy) {
        if (id && r.live && !streamKey) live(r);
        return;
      }
      const done = running.filter((x) => !r.running.includes(x));
      if (
        done.length &&
        localStorage.notifications !== "off" &&
        "Notification" in window &&
        Notification.permission === "granted"
      )
        new Notification("Codex 任务已结束");
      if (running.join() !== r.running.join()) {
        running = r.running;
        controls();
        draw();
      }
      if (done.length) refreshUsage();
      if (done.includes(id) || (expected.has(id) && !r.running.includes(id))) {
        status();
        stream?.abort();
        stream = null;
        streamKey = "";
        const completed = $("#hits").hidden ? await read() : null;
        if (version !== pollVersion || current !== id) return;
        if (completed) void predict(completed);
        await list();
        controls();
      } else if (id && !streamKey && !streaming) live(r);
      if (state.textContent === "连接中断，正在重试…") state.textContent = "";
    }
  } catch {
    status();
    state.textContent = "连接中断，正在重试…";
  } finally {
    if (version === pollVersion)
      schedule(running.length || expected.has(id) ? 1100 : 5000);
  }
}
let versions,
  versionBusy = false,
  versionError = "",
  versionPanel,
  lastCheck = 0,
  announced;
function drawVersion() {
  const button = $("#cliVersion"),
    notice = $("#cliNotice");
  button.textContent =
    "Codex CLI " +
    (versions?.current || "") +
    " · " +
    (versionBusy ? "检查中" : versions?.available ? "有新版本" : "检查更新");
  notice.hidden = !versions?.available && !versions?.updating;
  notice.textContent = versions?.updating
    ? "正在更新 Codex CLI…"
    : "Codex CLI " + (versions?.latest || "") + " 可用 · 查看更新";
  if (!versionPanel?.isConnected) return;
  const root = versionPanel;
  root.replaceChildren();
  if (versions?.current) {
    root.append(
      el("p", "终端 CLI　" + versions.current),
      el("p", "最新稳定版　" + versions.latest),
      el("p", "网页后台　" + (versions.backend || "未知")),
    );
  }
  const status =
    versionError ||
    (versions?.updating
      ? "正在安装并校验，请稍候…"
      : versionBusy
        ? "正在检查更新…"
        : versions?.available
          ? "有新的稳定版可用。"
          : "CLI 已是最新稳定版。");
  root.append(el("p", status));
  if (versions?.available && !versions.updating && !versionBusy) {
    const install = btn("更新至 " + versions.latest, async () => {
      const version = versions.latest;
      if (
        !confirm(
          "将终端 Codex CLI 更新至 " +
            version +
            "？已打开的终端下次启动 Codex 时使用新版本，网页后台不会重启。",
        )
      )
        return;
      versions.updating = true;
      versionError = "";
      drawVersion();
      try {
        versions = await api("updateCLI", { version });
        if (versions.current !== version) throw Error("请重新检查更新结果");
        lastCheck = Date.now();
      } catch (e) {
        versionError = e.message;
        versions.updating = false;
      }
      drawVersion();
    });
    root.append(install);
  }
  const check = btn("重新检查", () => checkVersion(true));
  check.disabled = versionBusy || !!versions?.updating;
  root.append(
    check,
    el("small", "更新仅影响下次启动的终端 CLI。网页后台由 Codex 单独管理。"),
  );
}
function showVersions() {
  versionPanel = panel("Codex CLI 更新");
  drawVersion();
  if (!versions?.updating) checkVersion(true);
}
async function checkVersion(force = false) {
  if (
    !ready ||
    dialog.open ||
    versionBusy ||
    (!force && Date.now() - lastCheck < 15 * 60000)
  )
    return;
  versionBusy = true;
  versionError = "";
  drawVersion();
  try {
    versions = await api("cliVersion", { force });
    lastCheck = Date.now();
    if (versions.updating) {
      setTimeout(() => checkVersion(true), 4000);
    } else if (versions.available && announced !== versions.latest) {
      announced = versions.latest;
      if (
        localStorage.notifications !== "off" &&
        "Notification" in window &&
        Notification.permission === "granted"
      ) {
        try {
          new Notification("Codex CLI " + versions.latest + " 可更新");
        } catch {}
      }
    }
  } catch {
    versionError = "暂时无法检查版本，请稍后重试。";
  } finally {
    versionBusy = false;
    drawVersion();
  }
}
$("#cliVersion").onclick = $("#cliNotice").onclick = showVersions;
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) checkVersion();
});
setInterval(() => checkVersion(), 60000);

function usagePeriod(minutes) {
  if (!minutes) return "用量";
  if (minutes === 10080) return "每周";
  if (minutes % 1440 === 0) return minutes / 1440 + " 天";
  if (minutes % 60 === 0) return minutes / 60 + " 小时";
  return minutes + " 分钟";
}
const usageButton = $("#usage"),
  usageStatus = $("#usageStatus"),
  refreshButton = $("#refreshUsage");
const dubaiZone = "Asia/Dubai";
const resetDate = new Intl.DateTimeFormat("zh-CN", {
  timeZone: dubaiZone,
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
function dubaiTime(seconds) {
  return resetDate.format(seconds * 1000) + "（迪拜时间）";
}
function quotaWarning(limits) {
  const warning = el("div", "", "quotaWarning");
  warning.setAttribute("role", "note");
  for (const { windowDurationMins, resetsAt } of limits?.length
    ? limits
    : [{}]) {
    const period =
      windowDurationMins === 10080
        ? "周"
        : windowDurationMins
          ? usagePeriod(windowDurationMins)
          : "账号";
    const past = resetsAt && resetsAt * 1000 < Date.now();
    const title = "Codex " + period + "额度" + (past ? "曾用尽" : "已用尽");
    const time = resetsAt
      ? (past ? "当时的重置时间为 " : "预计恢复时间为 ") + dubaiTime(resetsAt)
      : "后台未提供恢复时间";
    warning.append(
      el("div", title + (windowDurationMins ? "" : "（周期未知）")),
      el("div", time),
    );
  }
  return warning;
}
async function refreshUsage() {
  if (!ready || dialog.open || document.hidden || refreshButton.disabled)
    return;
  refreshButton.disabled = true;
  usageStatus.textContent = "正在查询…";
  try {
    const { windows = [], allowed } = await api("usage");
    const summaries = [],
      root = $("#usageWindows");
    root.replaceChildren();
    if (allowed === false)
      root.append(el("p", "当前账号的套餐用量已受限。", "quotaWarning"));
    for (const { name, usedPercent, windowDurationMins, resetsAt } of windows) {
      const period = usagePeriod(windowDurationMins);
      const left = Math.round(Math.max(0, 100 - usedPercent) * 100) / 100;
      const label = [name, period].filter(Boolean).join(" ");
      const block = el("div"),
        heading = el("div", "", "usageLabel");
      heading.append(el("span", label), el("b", "剩余 " + left + "%"));
      const bar = el("progress");
      bar.max = 100;
      bar.value = left;
      bar.classList.toggle("low", left <= 15);
      bar.setAttribute("aria-label", label + "剩余用量");
      if (left === 0) block.classList.add("exhausted");
      const reset = resetsAt ? dubaiTime(resetsAt) + " 重置" : "重置时间未知";
      block.append(
        heading,
        bar,
        el("small", "已用 " + usedPercent + "% · " + reset),
      );
      root.append(block);
      summaries.push({ label, left, name });
    }
    const primary = summaries.filter((s) => !s.name);
    const tightest = (primary.length ? primary : summaries).sort(
      (a, b) => a.left - b.left,
    )[0];
    const used = windows[0]?.usedPercent;
    $("#usageArc").setAttribute(
      "stroke-dasharray",
      Number.isFinite(used)
        ? Math.max(0, Math.min(100, 100 - used)) + " 100"
        : "0 100",
    );
    $("#profileUsage").title = Number.isFinite(used)
      ? "当前用量窗口剩余 " + (100 - used) + "%"
      : "用量限额";
    usageButton.classList.toggle(
      "exhausted",
      allowed === false || tightest?.left === 0,
    );
    usageButton.textContent =
      tightest?.left === 0
        ? tightest.label + "额度已用尽"
        : allowed === false
          ? "用量受限"
          : tightest
            ? tightest.label + "剩余 " + tightest.left + "%"
            : "用量限额";
    usageButton.title = [
      "用量限额",
      ...summaries.map((s) => s.label + "剩余 " + s.left + "%"),
    ].join(" · ");
    usageStatus.textContent = windows.length
      ? "更新于 " +
        new Date().toLocaleTimeString("zh-CN", {
          timeZone: dubaiZone,
          hourCycle: "h23",
        }) +
        "（迪拜时间）"
      : "后台暂未提供限额数据";
  } catch {
    usageButton.classList.remove("exhausted");
    usageButton.textContent = "用量限额";
    usageButton.title = "用量限额";
    $("#usageWindows").replaceChildren();
    usageStatus.textContent = "暂时无法获取用量，请点击刷新重试。";
  } finally {
    refreshButton.disabled = false;
  }
}
refreshButton.onclick = refreshUsage;
$("#usagePanel").addEventListener("toggle", (e) => {
  if (e.newState === "open") refreshUsage();
});
document.addEventListener("visibilitychange", refreshUsage);
setInterval(refreshUsage, 60000);
async function init() {
  let data;
  try {
    data = await api("init");
    document.body.classList.remove("checking");
    refreshProfile();
    if (data.needsLogin) {
      document.body.classList.add("needsLogin");
      state.textContent = "请先登录 Codex 账号";
      $("#accounts").click();
      return;
    }
    await list();
  } catch {
    if (!dialog.open) {
      document.body.classList.remove("checking");
      state.textContent = "连接中断，正在重试…";
      setTimeout(init, 2500);
    }
    return;
  }
  models = data.models;
  for (const p of data.projects) project.add(new Option(p, p));
  pickers = setupPickers();
  const saved = localStorage.current;
  ready = true;
  refreshUsage();
  checkVersion();
  try {
    await openThread(rows.find((x) => x.id === saved));
  } finally {
    poll();
  }
}
const collapsed = new Set(),
  past = [],
  future = [];
let moving = false;
function move(from, to) {
  if (!from.length || busy) return;
  moving = true;
  to.push(id);
  const target = from.pop();
  openThread(rows.find((r) => r.id === target));
  moving = false;
}
$("#back").onclick = () => move(past, future);
$("#next").onclick = () => move(future, past);
$("#collapse").onclick = () => $("#menu").click();
$("#compose").onclick = () => $("#new").click();
const popup = $("#popup");
function menu(anchor, title, options, selected, action) {
  popup.replaceChildren(el("small", title));
  for (const [value, label] of options) {
    const item = btn(label, () => {
      popup.hidePopover();
      anchor.focus();
      action(value);
    });
    if (value === selected) {
      item.className = "current";
      item.append($("#tick").content.cloneNode(true));
    }
    popup.append(item);
  }
  popup.showPopover();
  const r = anchor.getBoundingClientRect();
  const above = r.top > innerHeight - r.bottom;
  popup.style.maxHeight =
    Math.max(120, (above ? r.top : innerHeight - r.bottom) - 16) + "px";
  popup.style.left =
    Math.max(
      8,
      Math.min(innerWidth - popup.offsetWidth - 8, r.right - popup.offsetWidth),
    ) + "px";
  popup.style.top =
    (above ? r.top - popup.offsetHeight - 6 : r.bottom + 6) + "px";
  const first =
    popup.querySelector(".current") || popup.querySelector("button");
  first?.focus({ preventScroll: true });
  first?.scrollIntoView({ block: "nearest" });
}
popup.onkeydown = (e) => {
  if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
  e.preventDefault();
  const items = [...popup.querySelectorAll("button")];
  items[
    (items.indexOf(document.activeElement) +
      (e.key === "ArrowUp" ? -1 : 1) +
      items.length) %
      items.length
  ].focus();
};
window.addEventListener("resize", () => popup.hidePopover());
$("#tools").onclick = () =>
  menu(
    $("#tools"),
    "工具",
    [
      ["plugins", "插件"],
      ["skills", "技能"],
      ["mcp", "MCP"],
      ["files", "文件"],
    ],
    null,
    (x) => $("#" + x).click(),
  );
$("#choose").onclick = () => {
  $("#new").click();
  $("#workspace").click();
};
function setupPickers() {
  const labels = {
    none: "关闭",
    minimal: "极低",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "超高",
    max: "最高",
    ultra: "极高",
  };
  const fallback = models.find((m) => m.isDefault) || models[0];
  for (const m of models) model.add(new Option(m.displayName, m.model));
  // The empty composer has no thread ID until its first send is confirmed.
  const key = (threadId) => "chatPickers:" + threadId;
  const store = () => (id ? localStorage : sessionStorage);
  let efforts = {};
  function load(thread) {
    let saved;
    try {
      saved = JSON.parse(store().getItem(key(id)));
    } catch {
      // Corrupt browser data must not prevent opening a thread.
    }
    efforts = { ...saved?.efforts };
    // Keep pre-upgrade global preferences as read-only defaults.
    const previous = models.find((m) => m.model === thread?.model);
    const preferred = [
      saved?.model,
      previous?.model,
      !id && localStorage.defaultModel,
      localStorage.model,
    ];
    if (
      !id &&
      [...project.options].some((o) => o.value === localStorage.defaultFolder)
    ) {
      project.value = localStorage.defaultFolder;
      project.onchange();
    }
    model.value =
      preferred.find((value) => models.some((m) => m.model === value)) ||
      fallback.model;
    if (thread?.reasoningEffort)
      efforts[previous?.model || model.value] ??= thread.reasoningEffort;
    update();
  }
  function save() {
    if (effort.value) efforts[model.value] = effort.value;
    try {
      store().setItem(key(id), JSON.stringify({ model: model.value, efforts }));
    } catch {
      $("#delivery").textContent = "浏览器未能保存当前对话的模型和推理强度";
    }
  }
  const update = () => {
    const m = models.find((x) => x.model === model.value);
    effort.replaceChildren();
    for (const { reasoningEffort: v } of m.supportedReasoningEfforts)
      effort.add(new Option(labels[v] || v, v));
    effort.value =
      efforts[m.model] ||
      (!id && localStorage["defaultEffort:" + m.model]) ||
      localStorage["effort:" + m.model] ||
      m.defaultReasoningEffort;
    if (effort.selectedIndex < 0) effort.value = m.defaultReasoningEffort;
    if (effort.selectedIndex < 0) effort.selectedIndex = 0;
    $("#models span").textContent = m.displayName;
    $("#reason span").textContent = effort.selectedOptions[0]?.text || "默认";
    $("#reason").hidden = !effort.length;
  };
  model.onchange = () => {
    update();
    save();
  };
  effort.onchange = () => {
    save();
    update();
  };
  project.onchange = () => {
    $("#workspace span").textContent =
      project.value === "/home/node"
        ? "主目录"
        : project.value.split("/").pop();
    localStorage.cwd = project.value;
  };
  if ([...project.options].some((o) => o.value === localStorage.cwd))
    project.value = localStorage.cwd;
  project.onchange();
  for (const [button, select, title] of [
    ["models", model, "选择模型（仅当前对话）"],
    ["reason", effort, "推理强度（仅当前对话）"],
    ["workspace", project, "选择项目"],
  ]) {
    const anchor = $("#" + button);
    anchor.onclick = () =>
      menu(
        anchor,
        title,
        [...select.options].map((o) => [
          o.value,
          select === project
            ? o.value === "/home/node"
              ? "主目录"
              : o.text.split("/").pop()
            : o.text,
        ]),
        select.value,
        (value) => {
          select.value = value;
          select.onchange();
        },
      );
  }
  return {
    load,
    adopt(originalId) {
      // An in-flight message retains its own snapshot. Keep any newer choice
      // for the next turn, and leave the original untouched when forking.
      save();
      if (!originalId) sessionStorage.removeItem(key(""));
    },
  };
}
const profileMenu = $("#profileMenu");
$("#devices").onclick = () => {
  const root = panel("浏览器设备");
  root.className = "devicePanel";
  const download = el("a", "下载浏览器扩展", "extensionDownload");
  download.href = "/desktop/extension.zip";
  download.download = "";
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS(icon.namespaceURI, "path");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  path.setAttribute(
    "d",
    "M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  );
  icon.append(path);
  download.prepend(icon);
  download.append(el("span", "ZIP"));
  const list = el("div"),
    name = el("input"),
    note = el("p"),
    code = el("code");
  name.placeholder = "设备名称";
  name.value = "公司电脑";
  name.maxLength = 24;
  const show = async () => {
    try {
      const rows = await api("devices");
      list.replaceChildren();
      if (!rows.length) list.append(el("p", "暂无在线设备"));
      for (const row of rows) {
        const use = btn("引用", () => {
          $("aside").hidden = true;
          input.focus();
          input.setRangeText(
            "@" + row.token + " ",
            input.selectionStart,
            input.selectionEnd,
            "end",
          );
          input.oninput();
        });
        list.append(
          el("strong", "● " + row.name),
          use,
          btn("断开", async () => {
            try {
              await api("devices", { action: "disconnect", id: row.id });
              await show();
            } catch (e) {
              note.textContent = e.message;
            }
          }),
        );
      }
    } catch (e) {
      note.textContent = e.message;
    }
  };
  const pair = btn("生成配对码", async () => {
    try {
      const result = await api("devices", {
        action: "pair",
        name: name.value.trim(),
      });
      code.textContent = result.code;
      note.textContent = "3 分钟内有效，仅可使用一次。请勿分享。";
      setTimeout(() => {
        if (code.textContent === result.code) code.textContent = "";
      }, 180000);
    } catch (e) {
      note.textContent = e.message;
    }
  });
  root.append(
    list,
    btn("刷新设备", show),
    el("h3", "添加浏览器"),
    download,
    el(
      "p",
      "解压后，在 Chrome 或 Edge 的扩展管理页开启开发者模式，点击“加载已解压的扩展程序”，选择含 manifest.json 的文件夹。",
    ),
    el("p", "点击扩展图标，填入下方服务器地址和配对码。"),
    el("code", location.origin),
    name,
    pair,
    code,
    note,
    el(
      "p",
      "连接后刷新设备，或在对话框输入 @ 选择设备。扩展 1.0.5 起关窗后仍保持连接，停止时请点击断开。",
    ),
  );
  show();
};
let profileData = {};
const menuIcons = {
  devices: "M3 4h18v13H3zM8 21h8M12 17v4",
  accounts: "M4 7h16m-4-4 4 4-4 4M20 17H4m4-4-4 4 4 4",
  theme: "M12 3a9 9 0 1 0 9 9 9 9 0 0 0-9-9Zm4 5-2 6-6 2 2-6Z",
  personal:
    "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM9 10a3 3 0 1 0 6 0 3 3 0 0 0-6 0ZM6 18q6-7 12 0",
  settings:
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM10 2h4l1 3 3-1 2 3-1 3 3 1v3l-3 1 1 3-3 2-3-1-1 3h-3l-1-3-3 1-2-3 1-3-3-1v-3l3-1-1-3 3-2 2 1Z",
  help: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM9 9a3 3 0 1 1 5 2l-2 2v1m0 3h.01",
  signout: "M10 4H4v16h6m0-8h11m-4-4 4 4-4 4",
};
for (const [key, path] of Object.entries(menuIcons)) {
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg"),
    shape = document.createElementNS(icon.namespaceURI, "path");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  shape.setAttribute("d", path);
  icon.append(shape);
  $("#" + key).prepend(icon);
}
async function refreshProfile() {
  try {
    const info = await api("profile");
    profileData = info;
    const name = info.name || "Codex";
    document
      .querySelectorAll(".profileName")
      .forEach((n) => (n.textContent = name));
    document
      .querySelectorAll(".initials")
      .forEach(
        (n) =>
          (n.textContent = Array.from(name).slice(0, 2).join("").toUpperCase()),
      );
    $("#profilePlan").textContent = info.plan
      ? info.plan[0].toUpperCase() + info.plan.slice(1)
      : "登录 Codex";
  } catch {}
}
profileMenu.addEventListener("beforetoggle", (e) => {
  if (e.newState !== "open") return;
  const r = $("#profile").getBoundingClientRect();
  profileMenu.style.left = Math.max(6, r.left) + "px";
  profileMenu.style.bottom = innerHeight - r.top + 5 + "px";
  refreshProfile();
});
profileMenu.addEventListener("click", (e) => {
  if (e.target.closest("button")) profileMenu.hidePopover();
});
$("#profileUsage").onclick = () => {
  $("#usage").click();
};
$("#userDetails").onclick = $("#personal").onclick = () => {
  const r = panel("个人资料");
  for (const [key, val] of [
    ["昵称", profileData.name],
    ["邮箱", profileData.email],
    ["套餐", profileData.plan],
    ["工作区", profileData.workspace],
  ]) {
    if (val) r.append(el("small", key), el("p", val));
  }
  r.append(btn("切换账号", () => $("#accounts").click()));
};
$("#settings").onclick = settingsPanel;
$("#help").onclick = () => {
  const r = panel("帮助");
  for (const [name, desc] of [
    ["登录", "网页密码仅用于访问工作台。通过左下角的切换账号登录 Codex。"],
    [
      "连接应用",
      "打开插件，搜索应用，点击 ＋ 查看提供方并在服务器安装。按提示完成授权后检查连接。",
    ],
    ["退出", "只退出此浏览器的工作台，不会移除服务器上的 Codex 登录。"],
  ])
    r.append(el("b", name), el("p", desc));
  const link = el("a", "Codex 文档 ↗");
  link.href = "https://developers.openai.com/codex/";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  r.append(link);
};
$("#signout").onclick = async () => {
  const r = await fetch("/desktop/logout", { method: "POST" });
  if (!r.ok) throw Error("退出失败，请重试");
  location.reload();
};
document.addEventListener("keydown", (e) => {
  if (
    (e.ctrlKey || e.metaKey) &&
    e.key === "," &&
    !document.querySelector("dialog[open]")
  ) {
    e.preventDefault();
    $("#settings").click();
  }
});

input.value = localStorage["draft:"] || "";
controls();
window.addEventListener("DOMContentLoaded", init, { once: true });
