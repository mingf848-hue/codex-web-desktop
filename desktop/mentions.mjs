// Paths come exclusively from the daemon. Drafts and queued messages retain
// readable tokens, which are resolved again when the message is submitted.
export async function mentionCatalog(rpc, cwd) {
  const [plugins, skills] = await Promise.all([
    rpc("plugin/installed", { cwds: [cwd] }, 10000),
    rpc("skills/list", { cwds: [cwd] }, 10000),
  ]);
  const items = new Map();
  const validName = /^[\w-]+(?::[\w-]+)*$/;
  function add(kind, name, label, description, input) {
    const token = name.toLowerCase();
    if (!validName.test(token) || items.has(token)) return;
    items.set(token, {
      token,
      kind,
      label: label || name,
      description: (description || "").slice(0, 160),
      input,
    });
  }
  for (const market of plugins.marketplaces)
    for (const p of market.plugins)
      if (p.installed && p.enabled)
        add(
          "plugin",
          p.name,
          p.interface?.displayName,
          p.interface?.shortDescription,
          { type: "mention", name: p.name, path: "plugin://" + p.id },
        );
  for (const group of skills.data)
    for (const s of group.skills)
      if (s.enabled)
        add("skill", s.name, s.name, s.description, {
          type: "skill",
          name: s.name,
          path: s.path,
        });
  return items;
}

export async function resolveMentions(text, catalog) {
  const tokens = new Set();
  for (const match of text.matchAll(
    /(?<![\w.+@-])[@＠]([\w-]+(?::[\w-]+)*)(?![\w:/@-]|\.\w)/g,
  ))
    tokens.add(match[1].toLowerCase());
  if (!tokens.size) return [];
  const items = await catalog();
  for (const token of tokens)
    if (/^device-[a-f0-9]{12}$/.test(token) && !items.has(token))
      throw Error("浏览器设备已断开，请重新配对并选择设备");
  return [...tokens].flatMap((token) => items.get(token)?.input || []);
}
