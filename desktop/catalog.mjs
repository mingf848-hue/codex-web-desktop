import { installedIcon } from "./connector.mjs";
export function threadSummary(thread) {
  return {
    id: thread.id,
    name: (thread.name || thread.preview || "新对话").slice(0, 150),
    cwd: thread.cwd,
    model: thread.model,
    reasoningEffort: thread.reasoningEffort,
  };
}

// Both RPCs are necessary: full-text search covers message bodies, while
// custom conversation names and project paths live in the thread list.
export async function searchThreads(rpc, { query, scope, id, cursor }) {
  const searchTerm = query?.trim();
  if (!searchTerm || searchTerm.length > 256)
    throw Error("请输入 1 至 256 个字符");
  if (scope === "current") {
    try {
      const result = await rpc("thread/searchOccurrences", {
        threadId: id,
        searchTerm,
        cursor,
        limit: 50,
      });
      return { rows: result.data, cursor: result.nextCursor };
    } catch (error) {
      if (!/thread\/searchOccurrences is not supported/i.test(error.message))
        throw error;
      return legacyMatches(rpc, id, searchTerm);
    }
  }
  const term = searchTerm.toLowerCase();
  const next = {},
    rows = new Map();
  for (const archived of scope === "archived" ? [true] : [false, true]) {
    const key = archived ? "archived" : "recent";
    if (cursor && !cursor[key]) continue;
    const page = cursor?.[key],
      rest = {};
    const add = (thread, snippet = "") => {
      rows.set(thread.id, {
        ...threadSummary(thread),
        archived,
        updated: thread.updatedAt,
        snippet: snippet || rows.get(thread.id)?.snippet || "",
      });
    };
    if (!page || page.text) {
      const r = await rpc("thread/search", {
        searchTerm,
        archived,
        limit: 20,
        sortKey: "updated_at",
        cursor: page?.text,
      });
      for (const { thread, snippet } of r.data) add(thread, snippet);
      if (r.nextCursor) rest.text = r.nextCursor;
    }
    if (!page || page.meta) {
      let meta = page?.meta,
        count = 0;
      do {
        const r = await rpc("thread/list", {
          archived,
          limit: 100,
          useStateDbOnly: true,
          sortKey: "updated_at",
          cursor: meta,
        });
        for (const t of r.data) {
          if (
            [t.name, t.preview, t.cwd].some((value) =>
              value?.toLowerCase().includes(term),
            )
          ) {
            add(t);
            count++;
          }
        }
        meta = r.nextCursor;
      } while (meta && count < 20);
      if (meta) rest.meta = meta;
    }
    if (Object.keys(rest).length) next[key] = rest;
  }
  return {
    rows: [...rows.values()].sort((a, b) => b.updated - a.updated),
    cursor: Object.keys(next).length ? next : null,
  };
}

// Older CLI histories have no occurrence index. Reuse normal history pages,
// skipping commands, tool output and hidden workspace instructions.
async function legacyMatches(rpc, threadId, query) {
  const term = query.toLowerCase(),
    pages = [];
  let cursor;
  do {
    const page = await rpc("thread/turns/list", {
      threadId,
      cursor,
      limit: 10,
      itemsView: "full",
    });
    const matches = [];
    for (const turn of page.data.reverse())
      for (const item of turn.items) {
        if (item.type !== "userMessage" && item.type !== "agentMessage")
          continue;
        const text =
          item.text ?? item.content?.map((c) => c.text || "").join("\n") ?? "";
        if (
          item.type === "userMessage" &&
          /^(# AGENTS\.md|<environment_context>)/.test(text)
        )
          continue;
        const lower = text.toLowerCase();
        for (
          let index = lower.indexOf(term);
          index !== -1;
          index = lower.indexOf(term, index + term.length)
        ) {
          const start = Math.min(index, 55);
          matches.push({
            legacy: true,
            turnId: turn.id,
            itemId: item.id,
            turnCursor: cursor || null,
            snippet: text.slice(index - start, index + term.length + 70),
            snippetMatchRange: { start, end: start + term.length },
          });
        }
      }
    pages.push(matches);
    cursor = page.nextCursor;
  } while (cursor);
  return { rows: pages.reverse().flat(), cursor: null };
}

export async function installedPlugins(rpc, cwd) {
  const { marketplaces, marketplaceLoadErrors } = await rpc(
    "plugin/installed",
    { cwds: [cwd] },
    10000,
  );
  const plugins = marketplaces.flatMap((m) =>
    m.plugins
      .filter((p) => p.installed)
      .map((p) => {
        const info = p.interface || {};
        return {
          id: p.id,
          name: info.displayName || p.name,
          enabled: p.enabled,
          description: info.shortDescription,
          detail: info.longDescription,
          author: info.developerName,
          version: p.localVersion || p.version,
          prompts: info.defaultPrompt || [],
          capabilities: info.capabilities || [],
        };
      }),
  );
  await Promise.all(
    plugins.map(async (p) => {
      p.icon = await installedIcon(p);
    }),
  );
  return { plugins, partial: !!marketplaceLoadErrors?.length };
}
