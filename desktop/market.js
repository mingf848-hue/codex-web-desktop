let returnToMarket;
window.addEventListener("focus", () => {
  if (returnToMarket && !document.hidden) {
    const fn = returnToMarket;
    returnToMarket = null;
    fn();
  }
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && returnToMarket) {
    const fn = returnToMarket;
    returnToMarket = null;
    fn();
  }
});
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
  const active = () => root.isConnected && !$("aside").hidden;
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
  const manage = el("a", "管理 ↗");
  manage.href = "https://chatgpt.com/#settings/Connectors";
  manage.target = "_blank";
  manage.rel = "noopener noreferrer";
  manage.onclick = () => {
    returnToMarket = () => {
      if (active()) load(true);
    };
  };
  tabs.append(manage);
  root.append(tools, tabs, summary, result, local);
  function external(a) {
    const link = el("a", a.connected ? "•••" : "＋", "connectApp");
    link.href = a.link;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = (a.connected ? "管理 " : "连接 ") + a.name;
    link.setAttribute("aria-label", link.title);
    link.onclick = () => {
      summary.textContent = "在官方页面完成授权后返回，或点击刷新核对状态。";
      returnToMarket = () => {
        if (active()) load(true);
      };
    };
    return link;
  }
  function card(a) {
    const row = el("div", "", "marketRow"),
      logo = el("span", a.name.slice(0, 1), "appLogo"),
      copy = el("div", "", "appInfo");
    if (a.icon) {
      const img = el("img");
      img.alt = "";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      img.onerror = () => logo.replaceChildren(a.name.slice(0, 1));
      img.src = a.icon;
      logo.replaceChildren(img);
    }
    const name = el("span", a.name);
    if (a.connected)
      name.append(el("small", a.enabled ? "已连接" : "已停用", "connection"));
    const line = el("small", a.description);
    line.title = a.description;
    copy.append(name, line);
    row.append(logo, copy, external(a));
    return row;
  }
  function details(item) {
    const d = el("details", "", "pluginEntry"),
      head = el("summary");
    head.append(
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
      if (mine !== seq) return;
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
