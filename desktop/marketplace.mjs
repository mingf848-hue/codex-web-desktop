const popular = [
  "Gmail",
  "Google Drive",
  "Google Calendar",
  "GitHub",
  "iCloud Calendar",
  "Microsoft Outlook Email",
];
const recommended = [
  "Shop",
  "Booking.com",
  "Canva",
  "Figma",
  "Notion",
  "Slack",
  "Dropbox",
];
function icon(a) {
  const raw = a.iconAssets?.["256_square"] || a.logoUrl;
  if (!raw) return "";
  try {
    const u = new URL(raw, "https://chatgpt.com");
    if (u.username || u.password) return "";
    if (
      u.origin === "https://chatgpt.com" &&
      u.pathname.startsWith("/images/ecosystem/")
    )
      return u.origin + u.pathname;
    if (u.origin === "https://files.openai.com" && u.pathname === "/content")
      return u.href;
  } catch {}
  return "";
}
export function appRow(a) {
  if (!a.name || !a.id || !a.installUrl) return;
  let url;
  try {
    url = new URL(a.installUrl);
  } catch {
    return;
  }
  if (
    url.origin !== "https://chatgpt.com" ||
    url.username ||
    url.password ||
    !url.pathname.startsWith("/apps/")
  )
    return;
  return {
    id: a.id,
    name: a.name,
    description: (a.description || "").slice(0, 240),
    connected: !!a.isAccessible,
    enabled: a.isEnabled !== false,
    link: url.origin + url.pathname,
    icon: icon(a),
  };
}
export function marketplace(rpc) {
  let current,
    refreshing,
    version = 0;
  function clear() {
    version++;
    current = refreshing = undefined;
  }
  async function fetchAll(force) {
    const seen = new Set(),
      rows = new Map();
    let cursor;
    do {
      if (seen.has(cursor)) throw Error("应用列表分页异常");
      seen.add(cursor);
      const page = await rpc(
        "app/list",
        { limit: 1000, cursor, forceRefetch: force && !cursor },
        40000,
      );
      for (const item of page.data) {
        const row = appRow(item);
        if (row) rows.set(row.id, row);
      }
      cursor = page.nextCursor;
    } while (cursor);
    const order = [...popular, ...recommended];
    const score = (a) =>
      order.includes(a.name) ? order.indexOf(a.name) : a.connected ? 100 : 200;
    return [...rows.values()].sort(
      (a, b) => score(a) - score(b) || a.name.localeCompare(b.name),
    );
  }
  async function read({
    force = false,
    query = "",
    offset = 0,
    connected = false,
    available = false,
  }) {
    if (
      typeof query !== "string" ||
      query.length > 256 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw Error("搜索条件无效");
    const rev = version;
    if (force || !current || current.until < Date.now()) {
      refreshing ??= fetchAll(force)
        .then((rows) => {
          if (rev === version) current = { rows, until: Date.now() + 180000 };
        })
        .finally(() => {
          if (rev === version) refreshing = undefined;
        });
      await refreshing;
    }
    if (rev !== version) throw Error("账号已变化，请刷新");
    const term = query.trim().toLowerCase();
    const items = current.rows.filter(
      (a) =>
        (!connected || a.connected) &&
        (!available || !a.connected) &&
        (!term ||
          [a.name, a.description].join(" ").toLowerCase().includes(term)),
    );
    const page = items.slice(offset, offset + 50);
    return {
      rows: page.map(({ icon, link, ...a }) => ({
        ...a,
        section:
          term || connected || available
            ? ""
            : popular.includes(a.name)
              ? "热门"
              : recommended.includes(a.name)
                ? "推荐"
                : a.connected
                  ? "已连接"
                  : "更多应用",
      })),
      total: items.length,
    };
  }
  return {
    read,
    clear,
    find: (id) => current?.rows.find((row) => row.id === id),
  };
}
