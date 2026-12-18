import { test } from "node:test";
import assert from "node:assert/strict";
import { searchThreads, installedPlugins } from "./catalog.mjs";

test("combine text, renamed titles and project matches across archives and deduplicate", async () => {
  const t = {
    id: "a",
    name: "重新命名",
    cwd: "/home/node",
    updatedAt: 3,
    model: "a-model",
    reasoningEffort: "high",
  };
  const rpc = async (method, { archived, cursor }) => {
    if (method === "thread/search")
      return {
        data: archived ? [] : [{ thread: t, snippet: "早期的命名方式" }],
      };
    if (!archived)
      return { data: [t, { id: "b", cwd: "/home/node/命名", updatedAt: 2 }] };
    return cursor
      ? { data: [{ id: "c", name: "命名存档", updatedAt: 1 }] }
      : { data: [], nextCursor: "older" };
  };
  const r = await searchThreads(rpc, { query: "命名" });
  assert.deepEqual(
    r.rows.map((x) => x.id),
    ["a", "b", "c"],
  );
  assert.equal(r.rows[0].snippet, "早期的命名方式");
  assert.equal(r.rows[0].model, "a-model");
  assert.equal(r.rows[0].reasoningEffort, "high");
  assert.equal(r.rows[2].archived, true);
  assert.equal(r.cursor, null);
});
test("search pages continue only the unfinished source", async () => {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push([method, params.archived, params.cursor]);
    return { data: [] };
  };
  await searchThreads(rpc, {
    query: "hello",
    cursor: { recent: { text: "page2" } },
  });
  assert.deepEqual(calls, [["thread/search", false, "page2"]]);
});
test("legacy search follows older pages without matching tool output or workspace context", async () => {
  const rpc = async (method, { cursor }) => {
    if (method === "thread/searchOccurrences")
      throw Error("thread/searchOccurrences is not supported yet");
    return cursor
      ? {
          data: [
            {
              id: "1",
              items: [
                { type: "userMessage", id: "a", content: [{ text: "CodeX" }] },
              ],
            },
          ],
        }
      : {
          data: [
            {
              id: "2",
              items: [
                { type: "commandExecution", text: "codex" },
                {
                  type: "userMessage",
                  content: [{ text: "# AGENTS.md codex" }],
                },
                { type: "agentMessage", id: "b", text: "😃codex codex" },
              ],
            },
          ],
          nextCursor: "old",
        };
  };
  const r = await searchThreads(rpc, {
    query: "codex",
    scope: "current",
    id: "a",
  });
  assert.deepEqual(
    r.rows.map((x) => x.itemId),
    ["a", "b", "b"],
  );
  assert.equal(r.rows[0].turnCursor, "old");
  assert.equal(r.rows[1].snippetMatchRange.start, 2);
});
test("plugin list uses installed packages, keeps disabled entries, excludes catalog suggestions", async () => {
  const result = await installedPlugins(async (method, params) => {
    assert.equal(method, "plugin/installed");
    assert.deepEqual(params.cwds, ["/home/node"]);
    return {
      marketplaces: [
        {
          plugins: [
            {
              id: "x",
              name: "sample",
              installed: true,
              enabled: false,
              localVersion: "1",
              version: "2",
              interface: null,
            },
            { id: "y", installed: false },
          ],
        },
      ],
      marketplaceLoadErrors: [{}],
    };
  }, "/home/node");
  assert.equal(result.partial, true);
  assert.equal(result.plugins.length, 1);
  assert.equal(result.plugins[0].name, "sample");
  assert.equal(result.plugins[0].version, "1");
  assert.equal(result.plugins[0].enabled, false);
});
