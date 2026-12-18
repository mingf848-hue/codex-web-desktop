async function authorizationBrowser(app, done) {
  const dialog = el("dialog", "", "browserDialog"),
    frame = el("div", "", "browserFrame"),
    header = el("header"),
    status = el("span", "正在启动临时浏览器…"),
    finish = btn("关闭并检查连接", () => dialog.close());
  dialog.setAttribute("aria-label", "服务器授权窗口");
  const keyboard = btn("键盘", () => {
    const canvas = frame.querySelector("canvas");
    if (!canvas) return;
    canvas.contentEditable = "true";
    canvas.setAttribute("inputmode", "text");
    canvas.focus();
  });
  const zoom = btn("原始大小", () => {
    if (!rfb) return;
    rfb.scaleViewport = !rfb.scaleViewport;
    zoom.textContent = rfb.scaleViewport ? "原始大小" : "适应窗口";
  });
  header.append(
    el("strong", app.name + " · 服务器授权"),
    keyboard,
    zoom,
    finish,
  );
  dialog.append(header, status, frame);
  document.body.append(dialog);
  dialog.showModal();
  let rfb,
    closed = false;
  const stop = () => {
    closed = true;
    rfb?.disconnect();
  };
  window.addEventListener("pagehide", stop, { once: true });
  dialog.onclose = () => {
    window.removeEventListener("pagehide", stop);
    stop();
    dialog.remove();
    done();
  };
  try {
    const { default: RFB } = await import("/desktop/novnc/core/rfb.js");
    if (closed) return;
    const url = new URL("/desktop/browser", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    rfb = new RFB(frame, url.href, {
      wsProtocols: ["codex." + app.id],
      shared: false,
    });
    rfb.scaleViewport = true;
    rfb.addEventListener("connect", () => {
      status.textContent =
        "请核对官方域名并使用当前 Codex 对应账号。临时浏览器最长保留 10 分钟。";
    });
    rfb.addEventListener("disconnect", () => {
      if (!closed)
        status.textContent = "授权窗口已关闭或服务繁忙，请关闭并核对连接状态。";
    });
  } catch {
    status.textContent = "无法启动服务器浏览器，请检查服务和 WebSocket 配置。";
  }
}
const iconMemo = new Map();
const localIcons = new Map();
let nextIcon = 0;
const pendingIcons = [];
function drainIcons() {
  while (nextIcon < 4 && pendingIcons.length) {
    const task = pendingIcons.shift();
    if (!task.node.isConnected) continue;
    nextIcon++;
    task
      .fetch()
      .catch(() => {})
      .finally(() => {
        nextIcon--;
        drainIcons();
      });
  }
}
const watchIcons = new IntersectionObserver(
  (entries) => {
    for (const e of entries)
      if (e.isIntersecting) {
        watchIcons.unobserve(e.target);
        pendingIcons.push({ node: e.target, fetch: e.target.fetchIcon });
      }
    drainIcons();
  },
  { rootMargin: "70px" },
);
function logoFor(item, remote = false) {
  const node = el("span", "", "appLogo");
  node.setAttribute("aria-hidden", "true");
  const fallback = document.createElementNS(
    "http://www.w3.org/2000/svg",
    "svg",
  );
  fallback.setAttribute("viewBox", "0 0 24 24");
  const shape = document.createElementNS(fallback.namespaceURI, "path");
  shape.setAttribute(
    "d",
    /calendar|日历/i.test(item.name)
      ? "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM3 10h18M8 3v4m8-4v4M8 14h2m4 0h2m-8 3h2"
      : /mail|邮箱/i.test(item.name)
        ? "M3 5h18v14H3ZM3 6l9 7 9-7"
        : "M5 5h5a2.5 2.5 0 1 1 5 0h4v5a2.5 2.5 0 1 1 0 5v4h-5a2.5 2.5 0 1 0-5 0H5v-5a2.5 2.5 0 1 0 0-5Z",
  );
  fallback.append(shape);
  node.append(fallback);
  node.dataset.tint = String(item.name.codePointAt(0) % 4);
  function set(src) {
    if (!src?.startsWith("data:image/")) return;
    const img = el("img");
    img.alt = "";
    img.onload = () => node.replaceChildren(img);
    img.src = src;
  }
  if (item.icon || localIcons.has(item.name))
    set(item.icon || localIcons.get(item.name));
  else if (remote) {
    node.fetchIcon = async () => {
      const data = await api("appIcon", { id: item.id });
      if (!data.icon) return;
      if (iconMemo.size >= 96) iconMemo.delete(iconMemo.keys().next().value);
      iconMemo.set(item.id, data.icon);
      set(data.icon);
    };
    if (iconMemo.has(item.id)) set(iconMemo.get(item.id));
    else watchIcons.observe(node);
  }
  return node;
}
function connectorDialog(app) {
  const d = el("dialog", "", "connectionDialog");
  d.setAttribute("aria-label", app.name + " 服务器连接");
  const title = el("strong", app.name),
    close = btn("✕", () => d.close());
  close.setAttribute("aria-label", "关闭连接窗口");
  const head = el("header");
  head.append(logoFor(app, true), title, close);
  const message = el("p"),
    actions = el("div", "", "connectorActions");
  message.role = "status";
  d.append(head, message, actions);
  document.body.append(d);
  d.onclose = () => d.remove();
  d.showModal();
  async function run(op) {
    const installing = op === "installApp";
    message.textContent = installing
      ? "正在服务器安装，请稍候…"
      : "正在核对服务器上的连接…";
    actions.replaceChildren();
    close.disabled = installing;
    try {
      const r = await api(op, { id: app.id });
      if (!d.open) return;
      if (r.connected) {
        const changed = !app.connected;
        message.textContent = "已连接，服务器已确认工具可用。";
        actions.append(btn("完成", () => d.close()));
        app.connected = true;
        if (changed && !$("aside").hidden && $(".market"))
          $(".marketTools button")?.click();
        return;
      }
      if (r.installable) {
        message.textContent =
          "将 " +
          (r.title || app.name) +
          " 安装到当前服务器。" +
          (r.author ? "提供方为 " + r.author + "。" : "") +
          "需要账号授权时会单独提示。";
        actions.append(btn("安装到服务器", () => run("installApp")));
      } else {
        message.textContent =
          r.enabled === false
            ? "插件当前已停用，请检查服务器配置。"
            : r.installed
              ? "插件已安装，尚未确认授权或工具可用。"
              : "尚未连接。请检查账号权限与应用授权。";
        if (op === "checkApp")
          actions.append(btn("查看安装状态", () => run("inspectApp")));
      }
      if (!r.installable && r.enabled !== false) {
        message.textContent +=
          " 授权时请仅使用自己信任的服务器，窗口关闭后清除浏览器数据。";
        actions.prepend(
          btn("在服务器授权", () =>
            authorizationBrowser(app, () => {
              if (d.open) run("checkApp");
            }),
          ),
        );
      }
      actions.append(btn("检查连接", () => run("checkApp")));
    } catch (e) {
      message.textContent = e.message || "服务器连接失败";
      actions.append(btn("重新检查", () => run("inspectApp")));
    } finally {
      close.disabled = false;
    }
  }
  run("inspectApp");
}
function showMarket() {
  const root = panel("插件");
  root.className = "market";
  const tools = el("div", "", "marketTools"),
    search = el("input"),
    tabs = el("div", "", "marketTabs"),
    summary = el("small"),
    result = el("div"),
    local = el("div");
  let tab = "插件",
    seq = 0,
    localSeq = 0,
    delay;

  const refresh = btn("↻", () => load(true));
  refresh.title = "刷新连接状态";
  refresh.setAttribute("aria-label", refresh.title);
  const add = btn("添加 ＋", () => {
    tab = "添加";
    search.value = "";
    load();
    search.focus();
  });
  search.type = "search";
  search.maxLength = 256;
  tools.append(search, refresh, add);
  for (const name of ["插件", "技能", "已连接", "已安装"]) {
    const b = btn(name, () => {
      tab = name;
      search.value = "";
      load();
    });
    tabs.append(b);
  }
  root.append(tools, tabs, summary, result, local);
  function external(a) {
    const button = btn(a.connected ? "•••" : "＋", () => connectorDialog(a));
    button.className = "connectApp";
    button.title = (a.connected ? "管理 " : "连接 ") + a.name;
    button.setAttribute("aria-label", button.title);
    return button;
  }
  function card(a) {
    const row = el("div", "", "marketRow"),
      logo = logoFor(a, true),
      copy = el("div", "", "appInfo");
    const name = el("span", a.name);
    if (a.connected)
      name.append(el("small", a.enabled ? "已连接" : "已停用", "connection"));
    const line = el("small", a.description);
    line.title = a.description;
    copy.append(name, line);
    row.dataset.name = a.name;
    row.append(logo, copy, external(a));
    return row;
  }
  function details(item) {
    const d = el("details", "", "pluginEntry"),
      head = el("summary");
    head.append(
      logoFor(item),
      el("span", item.name),
      el("small", item.enabled ? "已启用" : "已停用"),
    );
    if (item.description) head.append(el("div", item.description));
    d.append(
      head,
      el(
        "small",
        [item.author, item.version && "v" + item.version, ...item.capabilities]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    if (item.detail && item.detail !== item.description)
      d.append(el("p", item.detail));
    if (item.prompts.length && item.enabled && !archived) {
      d.append(el("small", "点击示例填入输入框"));
      for (const prompt of item.prompts)
        d.append(
          btn(prompt, () => {
            input.value = [input.value, prompt].filter(Boolean).join("\n");
            input.oninput();
            $("#close").click();
            input.focus();
          }),
        );
    }
    d.append(el("small", item.id));
    return d;
  }
  async function installed() {
    const generation = ++localSeq;
    local.replaceChildren();
    if (!["已安装", "插件"].includes(tab)) return;
    try {
      const data = await api("plugins", { cwd: cwd() });
      if (generation !== localSeq) return;
      for (const p of data.plugins)
        if (p.icon) {
          localIcons.set(p.name, p.icon);
          for (const x of root.querySelectorAll(".marketRow")) {
            if (x.dataset.name === p.name)
              x.querySelector(".appLogo")?.replaceWith(logoFor(p));
          }
        }
      const term = search.value.trim().toLowerCase();
      const filtered = data.plugins.filter((a) =>
        [
          a.name,
          a.id,
          a.description,
          a.detail,
          a.author,
          a.version,
          ...a.prompts,
          ...a.capabilities,
          a.enabled ? "已启用" : "已停用",
        ]
          .join(" ")
          .toLowerCase()
          .includes(term),
      );
      if (filtered.length || tab === "已安装")
        local.append(
          el("h3", "已安装插件 · " + filtered.length),
          ...filtered.map(details),
        );
      if (data.partial) local.append(el("small", "部分插件来源暂不可用"));
    } catch {
      if (generation === localSeq)
        local.replaceChildren(
          el("small", "已安装插件加载失败"),
          btn("重新加载", installed),
        );
    }
  }
  async function load(force = false, offset = 0) {
    const mine = ++seq,
      query = search.value.trim();
    if (!offset) {
      watchIcons.disconnect();
      add.setAttribute("aria-pressed", String(tab === "添加"));
      $("#content").scrollTop = 0;
      tabs
        .querySelectorAll("button")
        .forEach((b) =>
          b.setAttribute("aria-pressed", String(b.textContent === tab)),
        );
      search.placeholder =
        tab === "技能"
          ? "搜索技能"
          : tab === "添加"
            ? "搜索可连接的应用"
            : "搜索插件";
      search.setAttribute("aria-label", search.placeholder);
      result.replaceChildren();
      installed();
    }
    summary.textContent = "正在加载…";
    try {
      if (tab === "已安装") {
        summary.textContent = "";
        return;
      }
      if (tab === "技能") {
        const items = await api("skills", { cwd: cwd() });
        if (mine !== seq) return;
        const matched = items.filter((a) =>
          a.toLowerCase().includes(query.toLowerCase()),
        );
        summary.textContent = "共 " + matched.length + " 项";
        result.replaceChildren(
          ...matched.map((a) => el("div", a, "resourceName")),
        );
        return;
      }
      const data = await api("market", {
        query,
        offset,
        force,
        connected: tab === "已连接",
        available: tab === "添加",
      });
      if (mine !== seq || !root.isConnected) return;
      summary.textContent = data.total
        ? query || tab === "已连接" || tab === "添加"
          ? "共 " + data.total + " 项"
          : ""
        : "没有匹配的应用";
      result.querySelector(".marketMore")?.remove();
      let previous = offset ? result.lastElementChild?.dataset.section : null;
      for (const a of data.rows) {
        if (a.section && a.section !== previous)
          result.append(el("h3", a.section));
        const item = card(a);
        item.dataset.section = a.section;
        result.append(item);
        previous = a.section;
      }
      const next = offset + data.rows.length;
      if (next < data.total) {
        const more = btn("加载更多", () => load(false, next));
        more.className = "marketMore";
        result.append(more);
      }
    } catch {
      if (mine === seq)
        summary.replaceChildren(
          "应用目录加载失败，",
          btn("重试", () => load(true)),
        );
    }
  }
  search.oninput = () => {
    seq++;
    localSeq++;
    clearTimeout(delay);
    delay = setTimeout(() => load(), 200);
  };
  load();
}
