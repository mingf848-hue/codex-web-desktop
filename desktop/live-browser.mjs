import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { downloadExtension } from "./downloads.mjs";
import { liveUpdates, userPrompt, userReply } from "./live.mjs";
const active = new Map(),
  requests = new Map(),
  channel = liveUpdates(active, requests);
const thread = "example",
  turn = "turn1",
  messages = [],
  errors = [],
  answers = [];
let history = [],
  connection;
const assets = {
  "": "index.html",
  "marked.js": "node_modules/marked/lib/marked.umd.js",
  "clean.js": "node_modules/dompurify/dist/purify.min.js",
  "hl.js": "node_modules/@highlightjs/cdn-assets/highlight.min.js",
  "hl.css": "node_modules/@highlightjs/cdn-assets/styles/github-dark.min.css",
};
const server = createServer(async (req, res) => {
  const name = req.url.replace(/^\/desktop\//, "");
  if (name === "extension.zip") return downloadExtension(req, res, () => true);
  if (name !== "api") {
    if (
      !Object.hasOwn(assets, name) &&
      !["ui.js", "market.js", "accounts.js", "finder.js", "style.css"].includes(
        name,
      )
    ) {
      res.writeHead(404);
      return res.end();
    }
    res.setHeader(
      "Content-Type",
      name.endsWith(".css")
        ? "text/css"
        : name
          ? "text/javascript"
          : "text/html; charset=utf-8",
    );
    return res.end(
      await readFile(new URL(assets[name] || name, import.meta.url)),
    );
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const json = (data) => res.end(JSON.stringify(data));
  const running = [...active.keys()];
  switch (body.op) {
    case "init":
      return json({
        projects: ["/tmp"],
        models: [
          { model: "test", displayName: "test", supportedReasoningEfforts: [] },
        ],
      });
    case "devices":
      return json([]);
    case "list":
      return json({
        rows: [{ id: thread, name: "示例", cwd: "/tmp" }],
        running,
      });
    case "read":
      return json({ turns: history, ...channel.snapshot(thread) });
    case "live":
      return json({
        running,
        ...(body.runningOnly ? {} : channel.snapshot(thread)),
      });
    case "stream":
      connection = res;
      return channel.subscribe(res, body);
    case "answer":
      answers.push(userReply(requests.get(body.id), body));
      requests.delete(body.id);
      channel.notify(thread, { prompts: true });
      return json({});
    case "predict":
      await new Promise((resolve) => setTimeout(resolve, 90));
      return json({ text: "继续生成完整表格" });
    case "send":
      messages.push(body);
      if (body.text === "测一下") {
        await new Promise((resolve) => setTimeout(resolve, 180));
        active.set(thread, { id: "next", items: {} });
        return json({ id: thread, turn: "next" });
      }
      return json({ id: thread, turn, steered: true });
    case "usage":
      return json({ windows: [] });
    default:
      return json({});
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox"],
});
try {
  for (const width of [1280, 390]) {
    messages.length = answers.length = 0;
    history = [];
    const page = await browser.newPage({ viewport: { width, height: 780 } });
    page.setDefaultTimeout(7000);
    page.on("pageerror", (e) => errors.push(e.message));
    const question = {
      type: "agentMessage",
      id: "ask",
      delivery: "async",
      text: "需要你选择",
      questions: [
        { title: "用哪种格式？", options: ["短文", "列表"] },
        { title: "补充要求", options: null },
      ],
    };
    const items = {
      ask: question,
      a: { type: "agentMessage", id: "a", text: "" },
    };
    active.set(thread, { id: turn, items });
    await page.addInitScript(() => (localStorage.current = "example"));
    const stream = page.waitForResponse(
      (r) => r.request().postDataJSON()?.op === "stream",
    );
    await page.goto("http://127.0.0.1:" + server.address().port + "/desktop/");
    await stream;
    const card = page.locator("#live .question-card");
    await card.getByText("列表", { exact: true }).click();
    await card.locator("input").last().fill("简洁");
    await page.fill("#input", "保留这份草稿");
    await page.evaluate(() => {
      window.firstButton = document.querySelector(
        "#live .question-card button",
      );
      window.originalAnswer = document.querySelector('#live [data-item="a"]');
    });
    const response = "中文连续输出🙂".repeat(18);
    for (const delta of response.match(/.{1,4}/gu)) {
      items.a.text += delta;
      channel.notify(thread, { itemId: "a", delta });
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    await page.waitForFunction(
      (text) =>
        document.querySelector("#live .stream-text")?.textContent === text,
      response,
    );
    assert(
      await page.evaluate(
        () =>
          window.firstButton.isConnected && window.originalAnswer.isConnected,
      ),
    );
    const nextStream = page.waitForResponse(
      (r) => r.request().postDataJSON()?.op === "stream",
    );
    connection.destroy();
    items.a.text += "补全";
    await nextStream;
    await page.waitForFunction(() =>
      document
        .querySelector('#live [data-item="a"]')
        .textContent.includes("补全"),
    );
    assert(await page.evaluate(() => window.firstButton.isConnected));
    assert.equal(
      await card.locator('[aria-pressed="true"]').textContent(),
      "列表",
    );
    assert.equal(await card.locator("input").last().inputValue(), "简洁");
    await card.getByText("提交回答").click();
    await card.getByText("已提交").waitFor();
    assert.equal(messages.length, 1);
    assert.equal(messages[0].targetTurn, turn);
    assert.equal(messages[0].text, "用哪种格式？\n列表\n\n补充要求\n简洁");
    assert.equal(await page.inputValue("#input"), "保留这份草稿");
    requests.set(
      12,
      userPrompt({
        id: 12,
        params: {
          threadId: thread,
          turnId: turn,
          questions: [
            {
              id: "pick",
              question: "选择环境",
              options: [{ label: "测试", description: "仅测试" }],
            },
          ],
        },
      }),
    );
    channel.notify(thread, { prompts: true });
    const prompt = page.locator("#requests .question-card");
    await prompt.getByRole("button", { name: /测试/ }).click();
    const tail = "\n\n**实时排版**\n\n结尾";
    items.a.text += tail;
    channel.notify(thread, { itemId: "a", delta: tail });
    await page.getByText("实时排版", { exact: true }).waitFor();
    items.a.text += " **完成**";
    channel.notify(thread, { item: items.a, complete: true });
    await page.locator("#live strong").last().waitFor();
    await prompt.getByText("提交回答").click();
    await prompt.waitFor({ state: "detached" });
    assert.equal(answers.length, 1);
    assert.deepEqual(answers[0].result.answers.pick.answers, ["测试"]);
    history = [{ id: turn, status: "completed", items: Object.values(items) }];
    active.delete(thread);
    channel.notify(thread);
    await page.locator("#history strong").last().waitFor();
    assert.deepEqual(
      await page.locator('#history [data-item="a"] p').allTextContents(),
      [response + "补全", "实时排版", "结尾 完成"],
    );
    assert.equal(await page.locator("#live .answer").count(), 0);
    assert.deepEqual(errors, []);
    console.log("Streaming and both question paths passed", width);
    await page.close();
  }
  for (const width of [1280, 390]) {
    messages.length = 0;
    history = [
      {
        id: "old",
        status: "completed",
        items: [{ id: "old1", type: "agentMessage", text: "上个回复" }],
      },
    ];
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(5200);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => (localStorage.current = "example"));
    await page.goto("http://127.0.0.1:" + server.address().port + "/desktop/");
    await page.getByText("上个回复", { exact: true }).waitFor();
    if (width < 800) await page.click("#menu");
    await page.click("#profile");
    await page.click("#devices");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: /下载浏览器扩展/ }).click(),
    ]);
    const { version } = JSON.parse(
      await readFile(new URL("./extension/manifest.json", import.meta.url)),
    );
    assert.equal(
      download.suggestedFilename(),
      "Codex-Web-Remote-" + version + ".zip",
    );
    assert.equal(await download.failure(), null);
    assert.equal(page.context().pages().length, 1);
    assert(await page.getByText("生成配对码").isVisible());
    await page.click("#close");
    console.log("Direct browser download passed", width, version);
    const input = page.locator("#input");
    await input.fill("测一下");
    await page.evaluate(() => {
      window.positions = [];
      window.trace = true;
      function sample() {
        const row = document.querySelector("#state");
        window.positions.push([
          Math.round(
            document.querySelector("#composer").getBoundingClientRect().top,
          ),
          Math.round(
            document.querySelector("#feed").getBoundingClientRect().bottom,
          ),
          row.textContent,
          document.querySelectorAll("#live .user").length,
        ]);
        if (window.trace) requestAnimationFrame(sample);
      }
      sample();
    });
    const started = page.waitForResponse(
      (r) => r.request().postDataJSON()?.op === "stream",
    );
    await page.click("#send");
    await started;
    await page.waitForTimeout(180);
    const item = {
      type: "userMessage",
      id: "client",
      clientId: messages[0].requestId,
      content: [{ type: "text", text: "测一下" }],
    };
    active.get(thread).items[item.id] = item;
    channel.notify(thread, { item });
    await page.waitForTimeout(120);
    const positions = await page.evaluate(() => {
      window.trace = false;
      return window.positions;
    });
    const span = (i) =>
      Math.max(...positions.map((row) => row[i])) -
      Math.min(...positions.map((row) => row[i]));
    console.log(
      "Composer and feed movement (px)",
      width,
      span(0),
      span(1),
      "missing preview while awaiting item",
      positions.some((row) => row[2].includes("正在思考") && !row[3]),
    );
    assert(span(0) <= 1 && span(1) <= 1);
    assert(
      !positions.some((row) => row[2].includes("正在思考") && row[3] !== 1),
    );
    const reply = { id: "agent", type: "agentMessage", text: "预览已生成。" };
    history.push({ id: "next", status: "completed", items: [item, reply] });
    active.delete(thread);
    channel.notify(thread);
    const hint = page.locator("#prediction");
    await hint.waitFor({ state: "visible" });
    assert.equal(await input.inputValue(), "");
    assert.equal(messages.length, 1);
    if (width > 800) await input.press("Tab");
    else await hint.click();
    assert.equal(await input.inputValue(), "继续生成完整表格");
    assert.equal(messages.length, 1);
    await page.waitForFunction(
      () => localStorage["draft:example"] === "继续生成完整表格",
    );
    const show = () => page.evaluate(() => predict(turns.at(-1)));
    await input.fill("");
    await show();
    await input.press("Escape");
    assert(await hint.isHidden());
    if (width <= 800) {
      await show();
      await input.press("Space");
      assert.equal(await input.inputValue(), "继续生成完整表格");
      await input.fill("");
    }
    await show();
    await input.dispatchEvent("compositionstart");
    assert(await hint.isHidden());
    await input.dispatchEvent("compositionend");
    await show();
    await input.fill("我自己写");
    assert(await hint.isHidden());
    await input.fill("");
    await page.evaluate(() => {
      void predict(turns.at(-1));
      input.value = "已有草稿";
      input.oninput();
    });
    await page.waitForTimeout(230);
    assert.equal(await input.inputValue(), "已有草稿");
    assert(await hint.isHidden());
    await input.fill("");
    await show();
    await page.evaluate(() => {
      settingsPanel();
      document.querySelector("#togglePredictions").click();
    });
    assert(await hint.isHidden());
    await show();
    assert(await hint.isHidden());
    assert.equal(messages.length, 1);
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
