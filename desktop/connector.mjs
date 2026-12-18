import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

const official = "openai-curated-remote";
const safePart = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const maxIcon = 384 * 1024;

export async function installedIcon(
  plugin,
  root = "/home/node/.codex/plugins/cache",
) {
  const [name, market, ...rest] = plugin.id.split("@"),
    version = plugin.version;
  if (
    rest.length ||
    ![market, name, version].every(
      (s) => typeof s === "string" && safePart.test(s),
    )
  )
    return "";
  try {
    const dir = path.join(root, market, name, version);
    async function checked(file) {
      const resolved = await realpath(path.resolve(dir, file));
      if (
        !resolved.startsWith(dir + "/") ||
        (await stat(resolved)).size > maxIcon
      )
        throw Error();
      return resolved;
    }
    const manifest = JSON.parse(
      await readFile(await checked(".codex-plugin/plugin.json"), "utf8"),
    );
    const value = manifest.interface?.logo || manifest.interface?.composerIcon;
    if (typeof value !== "string" || !value.startsWith("./assets/")) return "";
    const file = await checked(value);
    if (!file.startsWith(dir + "/assets/")) return "";
    const type = {
      ".png": "png",
      ".svg": "svg+xml",
      ".webp": "webp",
      ".jpg": "jpeg",
      ".jpeg": "jpeg",
    }[path.extname(file).toLowerCase()];
    if (!type) return "";
    return (
      "data:image/" +
      type +
      ";base64," +
      (await readFile(file)).toString("base64")
    );
  } catch {
    return "";
  }
}

async function imageData(raw) {
  if (!raw) return "";
  const url = new URL(raw);
  if (
    url.username ||
    url.password ||
    !(
      (url.origin === "https://chatgpt.com" &&
        url.pathname.startsWith("/images/ecosystem/")) ||
      (url.origin === "https://files.openai.com" && url.pathname === "/content")
    )
  )
    return "";
  const res = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(7000),
  });
  const mime = res.headers.get("content-type")?.split(";")[0];
  if (!res.ok || !/^image\/(png|jpeg|webp|svg\+xml|avif|gif)$/.test(mime)) {
    await res.body?.cancel();
    return "";
  }
  let size = 0;
  const chunks = [];
  for await (const c of res.body) {
    if ((size += c.length) > maxIcon) return "";
    chunks.push(c);
  }
  return "data:" + mime + ";base64," + Buffer.concat(chunks).toString("base64");
}

export function slug(a) {
  const u = new URL(a.link);
  const m = /^\/apps\/([a-z0-9_-]+)\/(connector_[a-zA-Z0-9_-]+)$/.exec(
    u.pathname,
  );
  if (
    u.origin !== "https://chatgpt.com" ||
    !m ||
    m[2] !== a.id ||
    u.search ||
    u.hash ||
    u.username ||
    u.password
  )
    return null;
  return m[1];
}
async function pluginInfo(rpc, a) {
  const key = slug(a);
  if (!key) return null;
  const names = [key];
  if (key === "pets") names.push("work-pets");
  if (key.startsWith("microsoft-outlook-")) names.push(key.slice(10));
  for (const pluginName of names) {
    try {
      const { plugin: p } = await rpc(
        "plugin/read",
        { remoteMarketplaceName: official, pluginName },
        10000,
      );
      if (p.marketplaceName === official && p.apps?.some((x) => x.id === a.id))
        return { p };
    } catch {}
  }
  return null;
}
export function connector({ rpc, apps, locked = () => false }) {
  const cache = new Map(),
    ongoing = new Set();

  async function icon(a) {
    if (cache.has(a.id)) return cache.get(a.id);
    if (ongoing.size >= 10) return "";
    ongoing.add(a.id);
    try {
      let src = a.icon;
      if (
        !src &&
        [
          "iCloud Calendar",
          "iCloud Mail",
          "Pets",
          "Plugin Management",
        ].includes(a.name)
      )
        src = (await pluginInfo(rpc, a))?.p.summary.interface?.logoUrl;
      const data = await imageData(src);
      if (data) {
        if (cache.size >= 96) cache.delete(cache.keys().next().value);
        cache.set(a.id, data);
      }
      return data;
    } catch {
      return "";
    } finally {
      ongoing.delete(a.id);
    }
  }
  const pending = new Set();
  async function handle({ op, id }) {
    const a = apps.find(id);
    if (!a) throw Error("应用目录已更新，请重新打开插件");
    if (op === "appIcon") return { icon: await icon(a) };
    if (!slug(a)) throw Error("当前应用没有可验证的官方连接地址");
    if (pending.has(id)) throw Error("服务器正在处理此应用");
    pending.add(id);
    try {
      const confirmed = op === "installApp";
      const runtime = async (forceRefresh) => {
        const r = await rpc("app/installed", { forceRefresh }, 30000);
        return r.apps.find((x) => x.id === id);
      };
      const state = await runtime(op === "checkApp");
      const result = { connected: !!state?.callable, enabled: state?.enabled };
      if (result.connected) return result;
      const info = await pluginInfo(rpc, a);
      if (!info) return result;
      const { p } = info,
        s = p.summary;
      const pluginName = s.remotePluginId;
      const matches = (x) =>
        x.installed &&
        (x.id === s.id || (pluginName && x.remotePluginId === pluginName));
      async function isInstalled() {
        const installed = await rpc("plugin/installed", {}, 8000);
        return installed.marketplaces.some((m) => m.plugins.some(matches));
      }
      const found = await isInstalled();
      result.installed = !!found;
      result.author = s.interface?.developerName;
      result.title = s.interface?.displayName || s.name;
      result.installable =
        !found &&
        typeof pluginName === "string" &&
        /^[a-zA-Z0-9_~-]{1,256}$/.test(pluginName) &&
        s.installPolicy === "AVAILABLE" &&
        !s.mustShowInstallationInterstitial &&
        p.apps.length === 1 &&
        !p.hooks?.length &&
        !p.scheduledTasks?.length &&
        !p.mcpServers?.length;
      if (!confirmed || !result.installable) return result;
      if (locked() || apps.find(id) !== a)
        throw Error("账号或目录正在更新，请重新确认");
      // Remote reads accept a slug. Installation needs the canonical catalog ID.
      let failure, receipt;
      try {
        receipt = await rpc(
          "plugin/install",
          {
            remoteMarketplaceName: official,
            pluginName,
            installAttemptId: randomUUID(),
          },
          50000,
        );
      } catch (e) {
        failure = e;
      }
      // Materialization can lag the receipt. Never retry the mutation here.
      for (const delay of [0, 300, 800, 1600, 3000]) {
        if (delay) await wait(delay);
        if (await isInstalled().catch(() => false)) {
          result.installed = true;
          break;
        }
        if (failure && /status 4(00|01|03|04|29)\b/.test(failure.message))
          break;
      }
      if (!result.installed) {
        const message = failure?.message || "";
        if (/404|plugin not found/i.test(message))
          throw Error("官方目录未找到对应插件，请刷新目录后重试");
        if (/401|403/.test(message))
          throw Error("当前账号无法安装，请检查登录状态和工作区权限");
        if (/429/.test(message))
          throw Error("请求过于频繁，请稍后检查安装状态");
        throw Error(
          receipt
            ? "官方已接收安装请求，安装记录仍在同步，请稍后重新检查"
            : "未收到安装确认，请先重新检查，避免重复安装",
        );
      }
      result.needsAuth = !!receipt?.appsNeedingAuth?.some((x) => x.id === id);
      result.installable = false;
      if (result.needsAuth) return result;
      const after = await runtime(true).catch(() => null);
      result.connected = !!after?.callable;
      return result;
    } finally {
      pending.delete(id);
    }
  }
  return { handle };
}
