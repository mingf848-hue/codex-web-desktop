import { connector, slug, installedIcon } from "./connector.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const app = {
  id: "connector_git",
  name: "GitHub",
  link: "https://chatgpt.com/apps/github/connector_git",
};
function fixture(overrides = {}, { lag = 0, failure = "" } = {}) {
  const calls = [];
  let installed = false,
    callable = false;
  const summary = {
    id: "github@openai-curated-remote",
    remotePluginId: "plugin_connector_1p_abc",
    installPolicy: "AVAILABLE",
    interface: { displayName: "GitHub" },
  };
  const rpc = async (method, p) => {
    calls.push(method);
    if (method === "app/installed")
      return { apps: callable ? [{ id: app.id, callable: true }] : [] };
    if (method === "plugin/read")
      return {
        plugin: {
          marketplaceName: "openai-curated-remote",
          summary,
          apps: [{ id: app.id }],
          ...overrides,
        },
      };
    if (method === "plugin/installed")
      return {
        marketplaces: [
          {
            plugins:
              installed && lag-- <= 0
                ? [{ id: summary.id, installed: true }]
                : [],
          },
        ],
      };
    if (method === "plugin/install") {
      assert.equal(p.pluginName, summary.remotePluginId);
      assert.equal(p.remoteMarketplaceName, "openai-curated-remote");
      assert(p.installAttemptId);
      if (failure) throw Error(failure);
      installed = true;
      return { appsNeedingAuth: [app] };
    }
    throw Error(method);
  };
  const c = connector({
    rpc,
    apps: { find: (id) => (id === app.id ? app : null) },
  });
  return {
    calls,
    handle: (op) => c.handle({ op, id: app.id, pluginName: "other" }),
    connect: () => (callable = true),
  };
}
test("server verifies installation separately from runtime access", async () => {
  const f = fixture();
  const info = await f.handle("inspectApp");
  assert.equal(info.installable, true);
  assert(!f.calls.includes("plugin/install"));
  const after = await f.handle("installApp");
  assert(after.installed);
  assert(!after.connected);
  await f.handle("installApp");
  assert.equal(f.calls.filter((m) => m === "plugin/install").length, 1);
  f.connect();
  assert.equal((await f.handle("checkApp")).connected, true);
});
test("mismatched or extra dependencies cannot be installed by spoofing a catalog ID", async () => {
  for (const data of [
    { apps: [{ id: "wrong" }] },
    { hooks: ["test"] },
    { mcpServers: ["test"] },
    { apps: [app, { id: "other" }] },
    { marketplaceName: "untrusted" },
    {
      summary: {
        mustShowInstallationInterstitial: true,
        installPolicy: "AVAILABLE",
      },
    },
  ]) {
    const f = fixture(data);
    await f.handle("installApp");
    assert(!f.calls.includes("plugin/install"));
  }
  assert.equal(slug({ ...app, id: "wrong" }), null);
  assert.equal(
    slug({ ...app, link: "https://evil.test/apps/github/connector_git" }),
    null,
  );
});
test("package icons remain inside the plugin assets directory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "plugin-icon-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const d = join(root, "store", "mail", "1");
  await mkdir(join(d, "assets"), { recursive: true });
  await mkdir(join(d, ".codex-plugin"));
  await writeFile(
    join(d, ".codex-plugin", "plugin.json"),
    JSON.stringify({ interface: { logo: "./assets/test.svg" } }),
  );
  const file = join(d, "assets", "test.svg");
  await writeFile(file, "<svg/>");
  const p = { id: "mail@store", version: "1" };
  assert.match(await installedIcon(p, root), /^data:image\/svg/);
  await rm(file);
  await symlink("/etc/hosts", file);
  assert.equal(await installedIcon(p, root), "");
  assert.equal(await installedIcon({ ...p, version: ".." }, root), "");
});

test("remote install uses the canonical ID and waits for delayed local materialization without a second write", async () => {
  const f = fixture({}, { lag: 2 });
  const r = await f.handle("installApp");
  assert(r.installed && r.needsAuth && !r.connected);
  assert.equal(f.calls.filter((x) => x === "plugin/install").length, 1);
  assert.equal((await f.handle("checkApp")).installed, true);
});
test("404 is actionable, missing catalog ID never falls back to the slug", async () => {
  const f = fixture({}, { failure: "status 404 Not Found: Plugin not found" });
  await assert.rejects(f.handle("installApp"), /官方目录未找到/);
  const invalid = fixture({
    summary: { id: "github@openai-curated-remote", installPolicy: "AVAILABLE" },
  });
  await invalid.handle("installApp");
  assert(!invalid.calls.includes("plugin/install"));
});
