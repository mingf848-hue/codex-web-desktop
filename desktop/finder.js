const finder = $("#finder"),
  searchInput = $("#search"),
  resultList = $("#results"),
  searchStatus = $("#searchStatus"),
  hitBar = $("#hits");
let scope = "all",
  searchVersion = 0,
  debounce,
  found = [],
  hits,
  hitVersion = 0;
function showFinder(mode = "all") {
  if (!ready || dialog.open) return;
  scope = mode === "current" && !id ? "all" : mode;
  if (!finder.open) finder.showModal();
  searchInput.focus();
  searchInput.select();
  search();
}
$("#find").onclick = () => showFinder(archived ? "archived" : "all");
$("#closeSearch").onclick = () => finder.close();
finder.onclose = () => {
  ++searchVersion;
  clearTimeout(debounce);
};
for (const b of $("#scopes").children)
  b.onclick = () => showFinder(b.dataset.scope);
document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || dialog.open) return;
  const key = e.key.toLowerCase();
  if (key === "k" || (id && key === "f" && e.shiftKey)) {
    e.preventDefault();
    showFinder(key === "k" ? "all" : "current");
  }
});
finder.onkeydown = (e) => {
  if (e.isComposing) return;
  const buttons = Array.from(resultList.querySelectorAll("button"));
  if (e.key === "Enter" && e.target === searchInput) {
    e.preventDefault();
    if (buttons.length) buttons[0].click();
    else search();
  }
  if (!["ArrowDown", "ArrowUp"].includes(e.key) || !buttons.length) return;
  e.preventDefault();
  const at = buttons.indexOf(e.target);
  const index = at + (e.key === "ArrowDown" ? 1 : -1);
  (buttons[index] || searchInput).focus();
};
searchInput.oninput = () => search(true);

function emphasize(node, text, term, range) {
  if (!term) {
    node.textContent = text;
    return;
  }
  const start = range?.start ?? text.toLowerCase().indexOf(term.toLowerCase());
  if (start < 0) {
    node.textContent = text;
    return;
  }
  const end = range?.end ?? start + term.length;
  node.append(
    text.slice(0, start),
    el("mark", text.slice(start, end)),
    text.slice(end),
  );
}
function search(delay = false) {
  const version = ++searchVersion;
  clearTimeout(debounce);
  const query = searchInput.value.trim();
  for (const b of $("#scopes").children) {
    b.disabled = b.dataset.scope === "current" && !id;
    b.setAttribute("aria-pressed", String(b.dataset.scope === scope));
  }
  resultList.replaceChildren();
  found = [];
  if (!query && scope !== "current") {
    const archivedOnly = scope === "archived";
    searchStatus.textContent = archivedOnly ? "最近归档的对话" : "最近的对话";
    const show = (recent) => {
      if (version !== searchVersion) return;
      for (const thread of recent.slice(0, 12)) {
        const item = btn("", () =>
          choose(thread, archivedOnly, "", [], null, 0),
        );
        item.append(
          el("div", thread.name, "resultTitle"),
          el("small", thread.cwd),
        );
        resultList.append(item);
      }
      if (!recent.length) searchStatus.textContent = "暂无对话";
    };
    if (archived === archivedOnly) show(rows);
    else
      api("list", { archived: archivedOnly })
        .then((r) => show(r.rows))
        .catch(() => {
          if (version === searchVersion)
            searchStatus.textContent = "请直接输入关键词搜索";
        });
    return;
  }
  if (!query) {
    searchStatus.textContent = "输入关键词查找当前对话的消息";
    return;
  }
  const current = scope === "current",
    threadId = id;
  let nextCursor;
  searchStatus.textContent = "正在搜索…";
  async function page(cursor) {
    const result = await api("search", { scope, query, id: threadId, cursor });
    if (version !== searchVersion) return;
    for (const row of result.rows) {
      if (!current && found.some((x) => x.id === row.id)) continue;
      const index = found.push(row) - 1;
      const item = btn("", async () => {
        if (busy) {
          searchStatus.textContent = "消息正在发送，确认后即可切换对话";
          return;
        }
        try {
          if (current) {
            const thread = rows.find((t) => t.id === threadId) ||
              (selectedThread?.id === threadId && selectedThread) || {
                id: threadId,
                name: $("#title").textContent,
                cwd: cwd(),
              };
            await choose(thread, archived, query, found, nextCursor, index);
          } else {
            searchStatus.textContent = "正在定位消息…";
            const matches = await api("search", {
              scope: "current",
              query,
              id: row.id,
            });
            if (version === searchVersion)
              await choose(
                row,
                row.archived,
                query,
                matches.rows,
                matches.cursor,
                0,
              );
          }
        } catch {
          (finder.open ? searchStatus : $("#delivery")).textContent =
            "暂时无法打开搜索结果，请重新搜索。";
        }
      });
      const title = el("div", "", "resultTitle");
      emphasize(title, current ? "第 " + (index + 1) + " 处" : row.name, query);
      item.append(title);
      const snippet = el("div", "", "snippet");
      emphasize(snippet, row.snippet || "", query, row.snippetMatchRange);
      if (row.snippet) item.append(snippet);
      if (!current) {
        const meta = el("small");
        const date = row.updated
          ? new Date(row.updated * 1000).toLocaleDateString("zh-CN")
          : "";
        emphasize(
          meta,
          [row.archived ? "已归档" : "", row.cwd, date]
            .filter(Boolean)
            .join(" · "),
          query,
        );
        item.append(meta);
      }
      resultList.append(item);
    }
    nextCursor = result.cursor;
    searchStatus.textContent = found.length
      ? found.length +
        (result.cursor ? "+" : "") +
        (current ? " 处匹配" : " 个对话")
      : "没有找到匹配内容";
    if (result.cursor) {
      const more = btn("加载更多结果", () => {
        more.remove();
        load(result.cursor);
      });
      resultList.append(more);
    }
  }
  function load(cursor) {
    page(cursor).catch(() => {
      if (version !== searchVersion) return;
      searchStatus.textContent = "搜索失败，请稍后重试";
      resultList.append(btn("重新搜索", () => search()));
    });
  }
  debounce = setTimeout(() => load(), delay ? 260 : 0);
}
async function choose(thread, isArchived, query, matches, cursor, index) {
  if (busy) {
    searchStatus.textContent = "消息正在发送，确认后即可切换对话";
    return;
  }
  finder.close();
  if (archived !== isArchived) {
    setArchiveMode(isArchived);
    list().catch(() => schedule(200));
  }
  if (!matches.length) {
    await openThread(thread).catch(() => {
      $("#delivery").textContent = "对话加载失败，请重试。";
    });
    return;
  }
  hits = { thread, query, matches, cursor, index };
  await jump(index, true);
}
function highlightMessage(hit, term, number) {
  for (const mark of feed.querySelectorAll("mark"))
    mark.replaceWith(mark.textContent);
  feed.querySelector(".foundMessage")?.classList.remove("foundMessage");
  const message = Array.from(feed.querySelectorAll("[data-item]")).find(
    (node) => node.dataset.item === hit.itemId,
  );
  if (!message) return false;
  if (message.tagName === "DETAILS") message.open = true;
  const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode())
    if (!walker.currentNode.parentElement.closest("button"))
      nodes.push(walker.currentNode);
  const raw = nodes
    .map((node) => node.data)
    .join("")
    .toLowerCase();
  let start = -1;
  for (let n = 0; n <= number; n++) {
    start = raw.indexOf(
      term.toLowerCase(),
      start < 0 ? 0 : start + term.length,
    );
    if (start < 0) break;
  }
  let offset = 0,
    focus;
  if (start >= 0)
    for (const node of nodes) {
      const left = Math.max(0, start - offset),
        right = Math.min(node.length, start + term.length - offset);
      offset += node.length;
      if (right <= left) continue;
      const match = node.splitText(left);
      match.splitText(right - left);
      const mark = el("mark", match.data);
      match.replaceWith(mark);
      focus ||= mark;
    }
  if (!focus) message.classList.add("foundMessage");
  (focus || message).scrollIntoView({ block: "center" });
  return true;
}
async function jump(index, open = false) {
  const version = ++hitVersion,
    h = hits;
  hitBar.hidden = false;
  $("#prevHit").disabled = $("#nextHit").disabled = true;
  $("#backSearch").textContent = "‹ " + h.query;
  $("#position").textContent = "定位中…";
  try {
    if (index >= h.matches.length && h.cursor) {
      const r = await api("search", {
        scope: "current",
        id: h.thread.id,
        query: h.query,
        cursor: h.cursor,
      });
      if (version !== hitVersion) return;
      h.matches.push(...r.rows);
      h.cursor = r.cursor;
    }
    const hit = h.matches[index];
    if (!hit) return;
    if (open) await openThread(h.thread, hit);
    else await read(false, hit);
    if (version !== hitVersion || hitBar.hidden || h.thread.id !== id) return;
    h.index = index;
    const number = h.matches
      .slice(0, index)
      .filter((o) => o.itemId === hit.itemId).length;
    $("#delivery").textContent = "";
    if (!highlightMessage(hit, h.query, number))
      $("#delivery").textContent = "消息已变化，请重新搜索。";
  } catch {
    $("#delivery").textContent = "定位失败，请重新搜索。";
  } finally {
    if (version === hitVersion) {
      $("#position").textContent =
        h.index + 1 + " / " + h.matches.length + (h.cursor ? "+" : "");
      $("#prevHit").disabled = h.index === 0;
      $("#nextHit").disabled = h.index + 1 >= h.matches.length && !h.cursor;
    }
  }
}
$("#prevHit").onclick = () => jump(hits.index - 1);
$("#nextHit").onclick = () => jump(hits.index + 1);
$("#backSearch").onclick = () => showFinder(scope);
$("#latest").onclick = () => {
  ++hitVersion;
  hitBar.hidden = true;
  read();
};
