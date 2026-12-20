import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox"],
});
try {
  const p = await browser.newPage({ timezoneId: "America/New_York" });
  p.setDefaultTimeout(5000);
  const errors = [];
  let usage = {
    windows: [
      { windowDurationMins: 10080, usedPercent: 7, resetsAt: 1797958009 },
    ],
  };
  p.on("pageerror", (e) => errors.push(e.message));
  const requests = [],
    receipts = [];
  let pluginCalls = 0;
  const gate = Promise.withResolvers();
  const failure = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const firstSend = Promise.withResolvers();
  const sentSettings = [];
  const threads = [
    {
      id: "source",
      name: "测试",
      cwd: "/home/node",
      model: "test",
      reasoningEffort: "medium",
    },
    {
      id: "old",
      name: "旧对话",
      cwd: "/home/node/other",
      model: "test",
      reasoningEffort: "low",
    },
    { id: "pin", name: "常用", cwd: "/home/node" },
  ];
  const archived = new Set();
  let resuming = false;
  // Serve local assets and a fake API. No production session is needed.
  const base = "https://desktop.test/desktop/";
  const assets = {
    "": "index.html",
    "ui.js": "ui.js",
    "market.js": "market.js",
    "accounts.js": "accounts.js",
    "finder.js": "finder.js",
    "style.css": "style.css",
    "marked.js": "node_modules/marked/lib/marked.umd.js",
    "clean.js": "node_modules/dompurify/dist/purify.min.js",
    "hl.js": "node_modules/@highlightjs/cdn-assets/highlight.min.js",
    "hl.css": "node_modules/@highlightjs/cdn-assets/styles/github-dark.min.css",
  };
  await p.route("**/*", async (route) => {
    const request = route.request(),
      name = request.url().slice(base.length);
    if (Object.hasOwn(assets, name)) {
      const file = assets[name];
      return route.fulfill({
        body: await readFile(new URL(file, import.meta.url)),
        contentType: {
          ".html": "text/html; charset=utf-8",
          ".js": "text/javascript",
          ".css": "text/css",
        }[extname(file)],
      });
    }
    if (name !== "api") return route.abort();
    const data = request.postDataJSON();
    const reply = (json) => route.fulfill({ json });
    switch (data.op) {
      case "init":
        return reply({
          projects: ["/home/node"],
          models: [
            {
              model: "test",
              displayName: "test",
              defaultReasoningEffort: "medium",
              supportedReasoningEfforts: ["low", "medium", "high"].map(
                (reasoningEffort) => ({ reasoningEffort }),
              ),
            },
            {
              model: "second",
              displayName: "second",
              defaultReasoningEffort: "high",
              supportedReasoningEfforts: ["low", "high"].map(
                (reasoningEffort) => ({ reasoningEffort }),
              ),
            },
          ],
        });
      case "profile":
        return reply({ name: "Example", plan: "pro" });
      case "market":
        return reply({ rows: [], total: 0 });
      case "plugins":
        if (++pluginCalls === 1)
          return route.fulfill({ status: 503, body: "unavailable" });
        return reply({
          plugins: [
            {
              name: "Demo",
              enabled: true,
              id: "test@example",
              capabilities: [],
              prompts: ["示例"],
            },
          ],
        });
      case "search":
        return reply(
          data.scope === "current"
            ? { rows: [{ turnCursor: "page", itemId: "a", snippet: "上条" }] }
            : {
                rows: [
                  {
                    id: "source",
                    name: "测试",
                    snippet: "上条",
                    cwd: "/home/node",
                    archived: false,
                  },
                ],
              },
        );
      case "cliVersion":
        return reply({
          current: "0.177.0",
          latest: "0.178.0",
          available: true,
          backend: "0.178.0",
        });
      case "updateCLI":
        return reply({
          current: "0.178.0",
          latest: "0.178.0",
          available: false,
          backend: "0.178.0",
        });
      case "usage":
        return reply(usage);
      case "list":
        return reply({
          rows: threads.filter((r) => archived.has(r.id) === data.archived),
          running: [],
        });
      case "archive":
        archived.add(data.id);
        return reply({});
      case "unarchive":
        archived.delete(data.id);
        return reply({});
      case "read":
        return reply({
          turns: [
            {
              id: "t",
              status: "failed",
              error: { codexErrorInfo: "usageLimitExceeded", message: "quota" },
              items: [
                {
                  id: "a",
                  type: "userMessage",
                  content: [{ type: "text", text: "上条" }],
                },
              ],
            },
          ],
          requests: [],
        });
      case "live":
        if (resuming)
          return reply({
            running: ["old"],
            live: { id: "t", items: {} },
            requests: [],
          });
        return reply({ running: [], requests: [] });
      case "stream":
        return route.fulfill({ body: "" });
      case "send":
        sentSettings.push([data.id, data.model, data.effort]);
        if (!data.id) {
          await firstSend.promise;
          threads.unshift({ id: "fresh", name: "新建测试", cwd: "/home/node" });
          return reply({ id: "fresh", turn: "t" });
        }
        if (data.id === "old") {
          if (data.text === "拒绝")
            return route.fulfill({
              status: 400,
              json: { error: "发送被拒绝" },
            });
          await resume.promise;
          resuming = true;
          return reply({ id: "old", turn: "t" });
        }
        requests.push(data);
        if (data.text === "你好") {
          await gate.promise;
          return route.abort("connectionreset");
        }
        if (data.text === "等待" && requests.length === 3)
          return reply({ id: "copy", waitForIdle: true });
        if (data.text === "失败") {
          await failure.promise;
          return route.fulfill({ status: 502, body: "bad gateway" });
        }
        return reply({ id: "copy", turn: "t", steered: true });
      case "delivery":
        receipts.push(data.requestId);
        return reply(
          data.requestId === requests[0].requestId
            ? { id: "copy", turn: "t", forked: true }
            : { unknown: true },
        );
      default:
        throw Error(data.op);
    }
  });
  await p.goto(base);
  const links = await p.evaluate(() => {
    const root = document.createElement("div");
    render(root, [
      {
        items: [
          {
            id: "test",
            type: "agentMessage",
            text: "[下载](sandbox:/mnt/data/Codex-Browser-1.0.1.zip) [中文](sandbox:/mnt/data/测试%20包.zip) [源码](https://github.com/) [无效](sandbox:/mnt/data/../secret) [危险](javascript:alert)",
          },
        ],
      },
    ]);
    return [...root.querySelectorAll("a")].map((a) => a.getAttribute("href"));
  });
  assert.deepEqual(links, [
    "/desktop/download?name=Codex-Browser-1.0.1.zip",
    "/desktop/download?name=" + encodeURIComponent("测试 包.zip"),
    "https://github.com/",
    null,
    null,
  ]);
  const pick = async (button, label) => {
    await p.click(button);
    await p
      .locator("#popup")
      .getByRole("button", { name: label, exact: true })
      .click();
  };
  const strength = () => p.textContent("#reason span");
  await p.click('[title="旧对话"]');
  assert.equal(await strength(), "低");
  await pick("#reason", "高");
  await p.click('[title="测试"]');
  assert.equal(await strength(), "中");
  await pick("#reason", "低");
  await p.click('[title="旧对话"]');
  assert.equal(await strength(), "高");
  await p.reload();
  await p.waitForSelector("#archiveCurrent");
  assert.equal(await strength(), "高");
  await pick("#models", "second");
  await pick("#reason", "低");
  await p.click('[title="测试"]');
  assert.equal(await p.inputValue("#model"), "test");
  assert.equal(await strength(), "低");
  await p.click('[title="旧对话"]');
  assert.equal(await p.inputValue("#model"), "second");
  assert.equal(await strength(), "低");
  await pick("#models", "test");
  assert.equal(await strength(), "高");
  const order = () =>
    p
      .locator(".thread > button:first-child")
      .evaluateAll((buttons) => buttons.map((b) => b.title));
  await p.click('[title="常用"]');
  await p.click("#more");
  await p.getByRole("button", { name: "置顶", exact: true }).click();
  await p.click('[title="旧对话"]');
  await p.fill("#input", "拒绝");
  await p.click("#send");
  await p.getByText("发送被拒绝").waitFor();
  assert.deepEqual(await order(), ["常用", "测试", "旧对话"]);
  await p.fill("#input", "继续旧对话");
  await p.click("#send");
  await p.fill("#input", "未发送的草稿");
  assert.deepEqual(await order(), ["常用", "测试", "旧对话"]);
  resume.resolve();
  await p.waitForSelector("#stop");
  assert.deepEqual(sentSettings.at(-1), ["old", "test", "high"]);
  assert.deepEqual(await order(), ["常用", "旧对话", "测试"]);
  assert.equal(await p.isDisabled("#archiveCurrent"), true);
  threads.unshift(threads.splice(1, 1)[0]);
  resuming = false;
  await p.waitForSelector("#stop", { state: "hidden" });
  await p.reload();
  await p.waitForSelector("#archiveCurrent");
  assert.deepEqual(await order(), ["常用", "旧对话", "测试"]);
  const other = p.locator(".thread").filter({ hasText: "测试" });
  await other.hover();
  await other.locator(".quickArchive").click();
  await p.waitForSelector("#undoArchive");
  assert.deepEqual([...archived], ["source"]);
  assert.equal(await p.inputValue("#input"), "未发送的草稿");
  await p.click("#undoArchive");
  await p.waitForSelector('[title="测试"]');
  assert.equal(archived.size, 0);
  await p.setViewportSize({ width: 390, height: 740 });
  await p.reload();
  await p.click("#archiveCurrent");
  await p.waitForSelector("#undoArchive");
  assert.deepEqual([...archived], ["old"]);
  await p.click("#menu");
  await p.click("#archive");
  await p.click('[title="旧对话"]');
  await p.click("#restore");
  await p.waitForSelector("#input");
  assert.equal(await p.inputValue("#input"), "未发送的草稿");
  assert.equal(await strength(), "高");
  assert.equal(archived.size, 0);
  await p.emulateMedia({ reducedMotion: "reduce" });
  await p.click("#menu");
  assert.equal(
    await p.evaluate(
      () => getComputedStyle(document.querySelector("nav")).transitionDuration,
    ),
    "0s",
  );
  await p.setViewportSize({ width: 1280, height: 720 });
  await p.emulateMedia({ reducedMotion: "no-preference" });
  await p.click("#new");
  assert.equal(await strength(), "中");
  console.log(
    "Confirmed recency, pin, archive, undo and mobile restore checks passed",
  );
  const usageButton = p.locator("#usage");
  await p.getByRole("button", { name: "每周剩余 93%" }).click();
  await p
    .locator("#usageWindows")
    .getByText(/已用 7%.*重置/)
    .waitFor();
  assert.match(
    await p.innerText("#usageWindows"),
    /12月22日 20:46（迪拜时间）/,
  );
  usage.windows[0].usedPercent = 100;
  await p.click("#refreshUsage");
  await p.waitForSelector("#usage.exhausted");
  assert.match(await usageButton.textContent(), /每周额度已用尽/);
  usage.windows[0].usedPercent = 7;
  usage.windows.unshift({ windowDurationMins: 300, usedPercent: 88 });
  await p.click("#refreshUsage");
  await p.getByRole("button", { name: "5 小时剩余 12%" }).waitFor();
  assert.equal(await p.locator("#usagePanel progress").count(), 2);
  usage = { allowed: false, windows: [] };
  await p.click("#refreshUsage");
  await p.getByText("用量受限", { exact: true }).waitFor();
  usage = { windows: [] };
  await p.click("#refreshUsage");
  await p.getByText("后台暂未提供限额数据").waitFor();
  await usageButton.click();
  await p.click("#cliNotice");
  p.once("dialog", (d) => d.accept());
  await p.getByText("更新至 0.178.0").click();
  await p.getByText("CLI 已是最新稳定版。").waitFor();
  assert.equal(await p.isVisible("#cliNotice"), false);
  await p.click("#close");
  await p.click("#plugins");
  await p.getByText("重新加载").click();
  await p.click(".pluginEntry summary");
  await p.getByText("示例", { exact: true }).click();
  assert.equal(await p.inputValue("#input"), "示例");
  assert.equal(requests.length, 0);
  await p.keyboard.press("Control+k");
  await p.fill("#search", "上条");
  await p.waitForSelector("#results mark");
  await p.keyboard.press("Enter");
  await p.waitForSelector("#history .user mark");
  assert.equal(await strength(), "低");
  assert.equal(await p.textContent("#position"), "1 / 1");
  await p.click("#latest");
  await p.getByText(/账号额度已用尽/).waitFor();
  assert.match(
    await p.innerText("#history .quotaWarning"),
    /后台未提供恢复时间/,
  );
  const labels = await p.evaluate(() => [
    quotaWarning([{ windowDurationMins: 300, resetsAt: 1797355522 }])
      .textContent,
    quotaWarning([{ windowDurationMins: 10080, resetsAt: 1797653026 }])
      .textContent,
  ]);
  assert.match(labels[0], /5 小时额度.*12月15日 21:25（迪拜时间）/);
  assert.match(labels[1], /周额度.*12月19日 08:03（迪拜时间）/);
  await p.getByText("放回输入框").click();
  assert.equal(await p.inputValue("#input"), "上条");
  const type = async (text) => {
    await p.fill("#input", text);
    await p.press("#input", "Enter");
  };
  await type("你好");
  await pick("#reason", "高");
  await type("继续");
  await p.fill("#input", "还在写");
  assert.equal(await p.isDisabled("#send"), false);
  assert.equal(requests.length, 1);
  assert.match(await p.textContent("#outbox"), /2 条/);
  gate.resolve();
  await p.waitForFunction(() => !document.querySelector("#outbox").textContent);
  assert.deepEqual(
    requests.map((x) => [x.id, x.text]),
    [
      ["source", "你好"],
      ["copy", "继续"],
    ],
  );
  assert.deepEqual(receipts, [requests[0].requestId]);
  assert.deepEqual(sentSettings.slice(-2), [
    ["source", "test", "low"],
    ["copy", "test", "high"],
  ]);
  assert.notEqual(requests[0].requestId, requests[1].requestId);
  assert.match(await p.textContent("#continuation"), /副本/);
  assert.equal(await p.inputValue("#input"), "还在写");
  assert.equal(await p.evaluate(() => localStorage["draft:copy"]), "还在写");
  await type("等待");
  await p.getByText(/压缩上下文/).waitFor();
  await type("再补充");
  await p.waitForFunction(() => !document.querySelector("#outbox").textContent);
  assert.deepEqual(
    requests.slice(2).map((x) => x.text),
    ["等待", "等待", "再补充"],
  );
  assert.notEqual(requests[2].requestId, requests[3].requestId);
  await type("失败");
  await type("排队中");
  await p.fill("#input", "新草稿");
  failure.resolve();
  await p.getByText(/草稿已保留/).waitFor();
  assert.equal(await p.inputValue("#input"), "失败\n排队中\n新草稿");
  assert.equal(requests.length, 6);
  await p.evaluate(() => localStorage.setItem("effort:test", "low"));
  await p.click("#new");
  assert.equal(await strength(), "低");
  await pick("#reason", "高");
  await type("新建测试");
  await pick("#reason", "中");
  firstSend.resolve();
  await p.waitForSelector("#archiveCurrent");
  assert.deepEqual(sentSettings.at(-1), ["", "test", "high"]);
  await p.click("#new");
  assert.equal(await strength(), "低");
  await p.click('[title="新建测试"]');
  assert.equal(await strength(), "中");
  await p.reload();
  await p.waitForSelector("#archiveCurrent");
  assert.equal(await strength(), "中");
  console.log(
    "Per-thread model and reasoning settings survived switching, search, queueing and reload",
  );
  assert.deepEqual(errors, []);
  console.log("Queue, fork, lost response, draft and quota checks passed");
} finally {
  await browser.close();
}
