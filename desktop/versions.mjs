import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
const run = promisify(execFile);
const registry = "https://registry.npmjs.org";
const stable = /^\d+\.\d+\.\d+$/;

export function newer(latest, current) {
  if (!stable.test(latest) || !stable.test(current)) return false;
  const installed = current.split(".").map(Number);
  for (const [i, n] of latest.split(".").map(Number).entries()) {
    if (n !== installed[i]) return n > installed[i];
  }
  return false;
}
async function latestStable() {
  const res = await fetch(registry + "/@openai%2fcodex/latest", {
    signal: AbortSignal.timeout(12000),
    redirect: "error",
  });
  if (!res.ok) throw Error("无法连接 npm");
  const data = await res.json();
  if (data.name !== "@openai/codex" || !stable.test(data.version))
    throw Error("版本无效");
  return data.version;
}

export async function installCLI(prefix, version) {
  if (!stable.test(version)) throw Error("无效版本");
  await run(
    "/usr/local/bin/npm",
    [
      "install",
      "--global",
      "--prefix",
      prefix,
      "--registry=" + registry,
      "--ignore-scripts",
      "--include=optional",
      "--no-audit",
      "--no-fund",
      "--fetch-retries=1",
      "@openai/codex@" + version,
    ],
    { cwd: "/home/node", timeout: 180000 },
  );
  const { stdout } = await run(path.join(prefix, "bin/codex"), ["--version"], {
    timeout: 10000,
  });
  if (stdout.trim() !== "codex-cli " + version)
    throw Error("更新后的版本校验失败");
}
export function createUpdater({
  prefix = process.env.CLI_PREFIX || "/home/node/.npm-global",
  latest = latestStable,
  install = installCLI,
  busy,
}) {
  const cli = path.join(prefix, "bin/codex");
  let cached,
    checkedAt = 0,
    checking,
    updating;
  async function check(force = false) {
    if (checking) return checking;
    if (!force && cached && Date.now() - checkedAt < 15 * 60_000) return cached;
    checking = (async () => {
      const { stdout } = await run(
        existsSync(cli) ? cli : "codex",
        ["app-server", "daemon", "version"],
        {
          cwd: "/home/node",
          timeout: 10000,
        },
      );
      const { cliVersion, appServerVersion } = JSON.parse(stdout);
      if (!stable.test(cliVersion)) throw Error("无法识别 CLI 版本");
      const target = await latest();
      checkedAt = Date.now();
      return (cached = {
        current: cliVersion,
        backend: appServerVersion,
        latest: target,
        available: newer(target, cliVersion),
      });
    })();
    try {
      return await checking;
    } finally {
      checking = null;
    }
  }
  async function update(expected) {
    const info = await check(true);
    if (!info.available) return info;
    if (expected !== info.latest)
      throw Error("新版本已变化，请重新检查后再更新");
    if (busy()) throw Error("网页版任务正在运行，请在完成后更新");
    // The web client never supplies the package, installation path or command.
    try {
      await install(prefix, info.latest);
    } catch {
      throw Error("安装或校验失败，请检查网络、磁盘空间后重新检查版本");
    } finally {
      cached = null;
    }
    return check(true);
  }
  return async (body) => {
    if (body.op === "updateCLI") {
      if (!updating)
        updating = update(body.version).finally(() => {
          updating = null;
        });
      return updating;
    }
    if (updating) return { ...cached, updating: true };
    try {
      return await check(body.force === true);
    } catch {
      throw Error("暂时无法检查 CLI 版本，请稍后重试");
    }
  };
}
