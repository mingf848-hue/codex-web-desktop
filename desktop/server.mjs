import { predictions } from "./predictions.mjs";
import { liveUpdates, userPrompt, userReply } from "./live.mjs";
import { download, downloadExtension } from "./downloads.mjs";
import { deviceHub } from "./devices.mjs";
import { mentionCatalog } from "./mentions.mjs";
import { attachBrowser } from "./browser-session.mjs";
import { browserCommand } from "./access.mjs";
import { connector } from "./connector.mjs";
import { marketplace } from "./marketplace.mjs";
import { origin, routeAccess, authorized, terminal } from "./access.mjs";
import { createAccounts } from "./accounts.mjs";
import { createUploads } from "./uploads.mjs";
import { createUpdater } from "./versions.mjs";
import { addQuotaDetails } from "./quota.mjs";
import { searchThreads, installedPlugins, threadSummary } from "./catalog.mjs";
import { createDelivery, writerConflict } from "./delivery.mjs";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import WebSocket from "ws";
import { once } from "node:events";
const home = "/home/node";
process.chdir(home);
process.env.PATH = home + "/.npm-global/bin:" + process.env.PATH;
// Share thread ownership with the managed desktop daemon.
await promisify(execFile)("codex", ["app-server", "daemon", "start"]);
const socket = new WebSocket(
  "ws+unix:" + home + "/.codex/app-server-control/app-server-control.sock:/",
  { handshakeTimeout: 10000 },
);
socket.on("close", () => process.exit(1));
socket.on("error", () => process.exit(1));
await once(socket, "open");
const pending = new Map(),
  opened = new Set(),
  active = new Map(),
  approvals = new Map();
const updates = liveUpdates(active, approvals);
let seq = 0;
function write(x) {
  socket.send(JSON.stringify(x));
}
function rpc(method, params, timeout) {
  const opening = ["thread/start", "thread/fork", "thread/resume"].includes(
    method,
  );
  const turn = method.startsWith("turn/");
  timeout ??= opening || turn ? 25000 : 45000;
  return new Promise((resolve, reject) => {
    const id = ++seq,
      t = setTimeout(() => {
        pending.delete(id);
        const message = opening
          ? "打开会话超时，消息尚未发送"
          : turn
            ? "未收到任务确认，请先核对会话，避免重复发送"
            : "请求超时";
        console.warn("RPC timeout", method, timeout);
        reject(Object.assign(Error(message), { code: "RPC_TIMEOUT" }));
      }, timeout);
    pending.set(id, (m) => {
      clearTimeout(t);
      pending.delete(id);
      m.error ? reject(Error(m.error.message)) : resolve(m.result);
    });
    write({ id, method, params });
  });
}
const suggestions = predictions(rpc);
const apps = marketplace(rpc);
let sending = 0;
const accounts = createAccounts(rpc, () => active.size > 0 || sending > 0);
const connectors = connector({ rpc, apps, locked: accounts.locked });
socket.on("message", (line) => {
  const m = JSON.parse(line),
    p = m.params || {},
    k = p.threadId;
  if (["account/login/completed", "account/updated"].includes(m.method))
    apps.clear();
  if (m.method === "account/login/completed") accounts.completed(p);
  if (!m.method) return pending.get(m.id)?.(m);
  if (m.id == null && suggestions.receive(m.method, p)) return;
  if (m.method === "account/updated") suggestions.clear();
  if (m.id != null) {
    if (m.method === "item/tool/requestUserInput") {
      const prompt = userPrompt(m);
      if (!prompt)
        return write({
          id: m.id,
          error: { code: -32602, message: "问题格式无效" },
        });
      approvals.set(m.id, prompt);
    } else if (
      [
        "item/commandExecution/requestApproval",
        "item/fileChange/requestApproval",
      ].includes(m.method)
    )
      approvals.set(m.id, {
        id: m.id,
        thread: k,
        label: p.command || p.reason || m.method,
      });
    else
      write({
        id: m.id,
        error: { code: -32601, message: "请使用终端处理此请求" },
      });
    if (approvals.has(m.id)) updates.notify(k, { prompts: true });
    return;
  }
  if (m.method === "serverRequest/resolved") {
    const request = approvals.get(p.requestId);
    approvals.delete(p.requestId);
    if (request) updates.notify(request.thread, { prompts: true });
    return;
  }
  if (m.method === "thread/closed") {
    suggestions.forget(k);
    opened.delete(k);
    active.delete(k);
    for (const [id, a] of approvals) if (a.thread === k) approvals.delete(id);
    updates.notify(k);
  }
  if (m.method === "turn/started") {
    suggestions.forget(k);
    active.set(k, { id: p.turn.id, items: {} });
    updates.notify(k);
  }
  if (m.method === "turn/completed" && active.get(k)?.id === p.turn.id) {
    suggestions.complete(k, p.turn, Object.values(active.get(k).items));
    active.delete(k);
    for (const [id, a] of approvals) if (a.thread === k) approvals.delete(id);
    updates.notify(k);
  }
  const a = active.get(k);
  if (!a || (p.turnId && p.turnId !== a.id)) return;
  if (m.method === "item/started" || m.method === "item/completed") {
    a.items[p.item.id] = p.item;
    updates.notify(k, { item: p.item });
  }
  if (m.method === "item/agentMessage/delta") {
    const item = (a.items[p.itemId] ??= {
      type: "agentMessage",
      text: "",
      id: p.itemId,
    });
    item.text += p.delta;
    updates.notify(k, { itemId: p.itemId, delta: p.delta });
  }
});
await rpc("initialize", {
  clientInfo: { name: "desktop_web", version: "1.1.0" },
  capabilities: { experimentalApi: true },
});
write({ method: "initialized" });
async function projects() {
  return [
    home,
    ...(await fs.readdir(home, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => home + "/" + d.name)
      .sort(),
  ];
}
const resuming = new Map();
function resume(id) {
  if (!resuming.has(id)) {
    const load = async () => {
      const { thread } = await rpc("thread/resume", {
        threadId: id,
        excludeTurns: true,
      });
      if (thread.status.type === "active" && !active.has(id)) {
        // Subscribe before reading so the snapshot cannot miss a completion.
        const {
          data: [latest],
        } = await rpc("thread/turns/list", {
          threadId: id,
          limit: 1,
          itemsView: "full",
        });
        if (latest?.status === "inProgress" && !active.has(id)) {
          active.set(id, {
            id: latest.id,
            items: Object.fromEntries(latest.items.map((i) => [i.id, i])),
          });
        }
      }
      opened.add(id);
    };
    resuming.set(
      id,
      load().finally(() => resuming.delete(id)),
    );
  }
  return resuming.get(id);
}
const uploads = createUploads(
  path.join(home, ".local/share/codex-web-uploads"),
);
await uploads.sweep();
setInterval(() => uploads.sweep(), 60000).unref();
const updateCLI = createUpdater({ busy: () => active.size > 0 });
const mentions = async (cwd) =>
  devices.add(
    await mentionCatalog(rpc, (await projects()).includes(cwd) ? cwd : home),
  );
const deliver = createDelivery({
  mentions,
  rpc,
  projects,
  active,
  opened,
  resume,
  resolveFiles: uploads.resolve,
});

async function api(body) {
  if (
    [
      "accounts",
      "deviceLogin",
      "addAccount",
      "finishAccount",
      "cancelLogin",
      "loginStatus",
      "switchAccount",
    ].includes(body.op)
  ) {
    try {
      if (body.op === "switchAccount") devices.reset();
      return await accounts.handle(body);
    } catch (e) {
      throw Error(
        /^[一-龥]/.test(e.message)
          ? e.message
          : "账号请求失败，请重试或使用设备登录",
      );
    }
  }
  if (body.op === "send") {
    if (accounts.locked()) throw Error("正在切换账号，请先完成或取消登录");
    sending++;
    try {
      return await deliver(body);
    } finally {
      sending--;
    }
  }
  if (body.op === "beginUpload") return uploads.begin(body);
  if (body.op === "cliVersion" || body.op === "updateCLI")
    return updateCLI(body);
  if (body.op === "delivery") return deliver(body);
  const { op, id, cwd, cursor, archived = false, name, file, decision } = body;
  const key = { threadId: id };
  if (op === "search") return searchThreads(rpc, body);
  if (op === "usage") {
    const { rateLimits, rateLimitsByLimitId, ordinaryUsageAllowed } = await rpc(
      "account/rateLimits/read",
      {},
      10000,
    );
    const main = rateLimitsByLimitId?.codex ?? rateLimits;
    const limits = [
      main,
      ...Object.values(rateLimitsByLimitId ?? {}).filter(
        (bucket) => bucket && bucket.limitId !== main?.limitId,
      ),
    ].filter(Boolean);
    return {
      allowed: ordinaryUsageAllowed,
      windows: limits.flatMap((bucket, index) =>
        [bucket.primary, bucket.secondary]
          .filter((w) => Number.isFinite(w?.usedPercent))
          .map(({ usedPercent, windowDurationMins, resetsAt }) => ({
            name: index ? bucket.limitName || bucket.limitId : "",
            usedPercent,
            windowDurationMins,
            resetsAt,
          })),
      ),
    };
  }
  if (op === "profile") {
    const { account } = await rpc("account/read", { refreshToken: false });
    const sessions = await rpc("accountSession/list", {
      refreshWorkspaceMetadata: false,
    }).catch(() => ({ sessions: [] }));
    const current = sessions.sessions.find((s) => s.isActive);
    return {
      name:
        current?.displayName ||
        account?.email?.split("@")[0] ||
        (account ? "Codex" : "未登录"),
      email: account?.email,
      plan: account?.planType || account?.type,
      workspace: account?.workspaceName,
      terminal,
    };
  }
  if (op === "init") {
    const { account } = await rpc("account/read", { refreshToken: false });
    if (!account)
      return { needsLogin: true, projects: await projects(), models: [] };
    return {
      projects: await projects(),
      models: (await rpc("model/list", {})).data,
    };
  }
  if (op === "list") {
    const r = await rpc("thread/list", {
      limit: 60,
      cursor,
      archived,
      sortKey: archived ? "updated_at" : "recency_at",
      sortDirection: "desc",
    });
    return {
      cursor: r.nextCursor,
      rows: r.data.map(threadSummary),
      running: [...active.keys()],
    };
  }
  if (op === "read") {
    const r = await rpc("thread/turns/list", {
      ...key,
      limit: body.anchor ? 4 : 10,
      itemsView: "full",
      cursor,
    });
    // An occurrence cursor includes its turn in either direction.
    if (body.anchor && cursor) {
      const after = await rpc("thread/turns/list", {
        ...key,
        limit: 4,
        itemsView: "full",
        cursor,
        sortDirection: "asc",
      });
      r.data.unshift(...after.data.slice(1).reverse());
    }
    const latest = r.data[0];
    if (!cursor && latest?.status === "inProgress" && !active.has(id)) {
      // A separate CLI can own the writer lock. Keep history readable.
      await resume(id).catch((e) => {
        if (!writerConflict(e)) throw e;
      });
    }
    await addQuotaDetails(rpc, id, r.data);
    return {
      turns: r.data.reverse(),
      cursor: r.nextCursor,
      live: active.get(id),
      requests: [...approvals.values()].filter((a) => a.thread === id),
    };
  }
  if (op === "predict") {
    if (active.has(id) || accounts.locked()) return { text: "" };
    return { text: await suggestions.get(id, body.turn) };
  }
  if (op === "live")
    return {
      running: [...active.keys()],
      ...(body.runningOnly ? {} : updates.snapshot(id)),
    };
  if (op === "answer" || op === "approve") {
    const request = approvals.get(id);
    if (op === "answer") write(userReply(request, body));
    else {
      if (
        !request ||
        request.kind === "input" ||
        !["accept", "decline"].includes(decision)
      )
        throw Error("确认请求已失效");
      write({ id, result: { decision } });
    }
    approvals.delete(id);
    updates.notify(request.thread, { prompts: true });
    return {};
  }
  if (op === "rename") return rpc("thread/name/set", { ...key, name });
  if (op === "archive" || op === "unarchive") {
    if (active.has(id)) throw Error("任务运行中，请先停止任务");
    const result = await rpc("thread/" + op, key);
    suggestions.forget(id);
    opened.delete(id);
    return result;
  }
  if (op === "stop")
    return rpc("turn/interrupt", { ...key, turnId: active.get(id)?.id });
  if (["appIcon", "inspectApp", "installApp", "checkApp"].includes(op)) {
    try {
      return await connectors.handle(body);
    } catch (e) {
      throw Error(
        /^[一-龥]/.test(e.message) ? e.message : "暂时无法读取服务器插件状态",
      );
    }
  }
  if (op === "market") {
    try {
      return await apps.read(body);
    } catch (e) {
      // The daemon can deliver an account update while the first page loads.
      if (e.message === "账号已变化，请刷新")
        return apps.read({ ...body, force: false });
      throw Error("服务器暂时无法加载应用目录");
    }
  }
  if (op === "devices") return devices.api(body);
  if (op === "plugins")
    return installedPlugins(rpc, (await projects()).includes(cwd) ? cwd : home);
  if (op === "mentions")
    return [...(await mentions(cwd)).values()].map(
      ({ input, ...item }) => item,
    );
  if (op === "skills")
    return (await rpc("skills/list", {})).data.flatMap((d) =>
      d.skills.map((s) => s.name),
    );
  if (op === "mcp")
    return (await rpc("mcpServerStatus/list", {})).data.map((s) => s.name);
  if (!(await projects()).includes(cwd)) throw Error("目录不可用");
  if (op === "diff") {
    const git = async (args) =>
      (await promisify(execFile)("git", args, { cwd, maxBuffer: 4000000 }))
        .stdout;
    if ((await fs.stat(cwd + "/.git").catch(() => null)) === null)
      return "当前目录不是 Git 项目根目录，请在新对话中选择项目。";
    return (
      (await git(["status", "--short"])) +
      "\n" +
      (await git(["diff", "--no-ext-diff", "HEAD", "--", "."]))
    );
  }
  if (op === "files") {
    if (file?.split("/").some((s) => s.startsWith(".")))
      throw Error("路径不可用");
    const f = await fs.realpath(path.join(cwd, file || ""));
    if (f !== cwd && !f.startsWith(cwd + "/")) throw Error("路径不可用");
    const stat = await fs.stat(f);
    if (stat.isDirectory())
      return (await fs.readdir(f, { withFileTypes: true }))
        .filter((d) => !d.name.startsWith(".") && !d.isSymbolicLink())
        .map((d) => ({ name: d.name, dir: d.isDirectory() }))
        .sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name));
    if (!stat.isFile() || stat.size > 300000)
      throw Error("仅预览 300 KB 内的文本");
    return fs.readFile(f, "utf8");
  }
  throw Error("无效操作");
}
const assets = {
  "": "index.html",
  "/": "index.html",
  "/ui.js": "ui.js",
  "/accounts.js": "accounts.js",
  "/market.js": "market.js",
  "/finder.js": "finder.js",
  "/style.css": "style.css",
  "/marked.js": "node_modules/marked/lib/marked.umd.js",
  "/clean.js": "node_modules/dompurify/dist/purify.min.js",
  "/hl.js": "node_modules/@highlightjs/cdn-assets/highlight.min.js",
  "/hl.css": "node_modules/@highlightjs/cdn-assets/styles/github-dark.min.css",
};
const server = http
  .createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      `default-src 'self'; img-src data: blob:; connect-src 'self' ${origin.replace(/^http/, "ws")}; frame-ancestors 'none'; object-src 'none'; base-uri 'none'`,
    );
    try {
      if (await routeAccess(req, res)) {
        if (req.url === "/desktop/logout" && res.statusCode < 300) {
          stopBrowser();
          devices.reset();
        }
        return;
      }
      if (!/^\/desktop(?:\/|$)/.test(req.url)) {
        res.writeHead(404);
        return res.end();
      }
      const route = req.url.slice(8);
      if (req.method === "GET" && route === "/extension.zip")
        return await downloadExtension(req, res, authorized);
      if (req.method === "GET" && route.startsWith("/download?"))
        return await download(req, res, authorized);
      if (
        /^\/novnc\/(core|vendor)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.js$/.test(
          route,
        )
      ) {
        res.setHeader("Content-Type", "text/javascript");
        return res.end(
          await fs.readFile(
            new URL("node_modules/@novnc" + route, import.meta.url),
          ),
        );
      }
      if (Object.hasOwn(assets, route)) {
        res.setHeader(
          "Content-Type",
          route.endsWith(".js")
            ? "text/javascript"
            : route.endsWith(".css")
              ? "text/css"
              : "text/html; charset=utf-8",
        );
        return res.end(
          await fs.readFile(new URL(assets[route], import.meta.url)),
        );
      }
      if (
        (route !== "/api" && route !== "/upload") ||
        req.method !== "POST" ||
        req.headers.origin !== origin ||
        req.headers["x-desktop"] !== "1"
      ) {
        res.writeHead(403);
        return res.end();
      }
      if (!(await authorized(req))) {
        res.writeHead(401);
        return res.end();
      }
      if (route === "/upload") {
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify(await uploads.chunk(req)));
      }
      const chunks = [];
      let n = 0;
      for await (const c of req) {
        if ((n += c.length) > 16000000) throw Error("附件过大");
        chunks.push(c);
      }
      res.setHeader("Content-Type", "application/json");
      const body = JSON.parse(Buffer.concat(chunks));
      if (body.op === "stream") return updates.subscribe(res, body);
      res.end(JSON.stringify(await api(body)));
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
  })
  .listen(Number(process.env.DESKTOP_PORT || 17684));

const devices = deviceHub(server);
const stopBrowser = attachBrowser(server, {
  authorized,
  origin,
  apps,
  command: browserCommand,
});
