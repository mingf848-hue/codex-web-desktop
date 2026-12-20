import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { resolveMentions } from "./mentions.mjs";
import { deviceHub } from "./devices.mjs";
import { actions, validate } from "./extension/actions.mjs";
const site = () =>
  createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      '<title>Demo</title><button onclick="this.textContent=123">Try</button><input onkeydown="document.title=event.key"><div style="height:3000px"></div>',
    );
  });
const server = site(),
  one = site(),
  two = site(),
  hub = deviceHub(server);
for (const s of [server, one, two]) {
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
}
const url = (s) => "http://127.0.0.1:" + s.address().port;
const ext = resolve("extension");
const ctx = await chromium.launchPersistentContext("", {
  executablePath: process.env.CHROMIUM_PATH,
  headless: false,
  deviceScaleFactor: Number(process.env.TEST_DEVICE_SCALE || 1),
  args: [
    "--no-sandbox",
    "--disable-extensions-except=" + ext,
    "--load-extension=" + ext,
  ],
});
try {
  const sw =
    ctx.serviceWorkers()[0] ||
    (await ctx.waitForEvent("serviceworker", { timeout: 7000 }));
  const a = await ctx.newPage(),
    b = await ctx.newPage();
  await a.goto(url(one));
  await b.goto(url(two));
  let panel = await ctx.newPage();
  panel.setDefaultTimeout(5000);
  await panel.goto(sw.url().split("/worker.js")[0] + "/control.html");
  assert.equal(
    await panel.evaluate(() => chrome.runtime.getManifest().version),
    "1.0.5",
  );
  assert.equal(await panel.title(), "Codex Web 远程操控");
  assert.equal(
    await panel.evaluate(() => chrome.runtime.getManifest().name),
    "Codex Web 远程操控",
  );
  const { code } = hub.api({ action: "pair", name: "Office" });
  async function connect(pairCode = code) {
    await panel.fill("#site", url(server));
    await panel.fill("#code", pairCode);
    await panel.click("button");
  }
  await connect();
  await panel.getByText(/控制中/).waitFor();
  const panelURL = panel.url();
  assert.equal(
    await panel.evaluate(() => chrome.action.getBadgeText({})),
    "ON",
  );
  assert.equal(await panel.locator("#allow, #deny, #review").count(), 0);
  await panel.close();
  if (process.env.TEST_DEVICE_IDLE)
    await new Promise((resolve) => setTimeout(resolve, 36000));
  const [device] = hub.add(new Map()).values();
  const [ref] = await resolveMentions("请@" + device.token + " 测试", () =>
    hub.add(new Map()),
  );
  assert.equal(ref.text, device.input.text);
  const socket = device.input.text.match(
    /\/tmp\/codex-web-device-[\w-]+\/bridge/,
  )[0];
  const cmd = async (c) => {
    const res = promisify(execFile)(
      process.execPath,
      ["device-command.mjs", socket, JSON.stringify(c)],
      { timeout: 9000 },
    );
    return JSON.parse((await res).stdout);
  };
  const tabs = await cmd({ action: "tabs" });
  assert.equal(tabs.length, 2);
  const tab = tabs.find((t) => t.origin === url(one)).tab;
  await cmd({ action: "switch", tab });
  const snap = () => cmd({ action: "snapshot", tab });
  let shot = await snap();
  assert.equal((await readFile(shot.file))[0], 255);
  const click = ({ x, y }) => ({
    action: "click",
    x,
    y,
    tab,
    frame: shot.frame,
  });
  const stale = click(shot.controls[0]);
  await a.setViewportSize({ width: 900, height: 650 });
  await assert.rejects(cmd(stale), /请重新截图/);
  shot = await snap();
  const button = click(shot.controls[0]);

  assert.equal(await a.textContent("button"), "Try");
  await cmd(button);
  assert.equal(await a.textContent("button"), "123");
  await assert.rejects(cmd(button), /截图失效/);
  const begin = performance.now();
  shot = await snap();
  await cmd(click(shot.controls[1]));
  shot = await snap();
  await cmd({ action: "type", tab, frame: shot.frame, text: "测试" });
  console.log(
    "Click + type incl two snapshots (ms)",
    Math.round(performance.now() - begin),
  );
  assert.equal(await a.inputValue("input"), "测试");
  assert.equal(await b.inputValue("input"), "");
  shot = await cmd({ action: "snapshot", light: true, tab });
  await a.evaluate(() => {
    const input = document.querySelector("input");
    input.replaceWith(input.cloneNode(true));
  });
  await assert.rejects(
    cmd({ ...click(shot.controls[1]), input: "wrong" }),
    /输入框已变化/,
  );
  assert.equal(await a.inputValue("input"), "测试");
  const fastStart = performance.now();
  shot = await cmd({ action: "snapshot", light: true, tab });
  assert(!shot.file);
  const field = shot.controls.find((el) => el.editable);
  assert(field);
  await cmd({ ...click(field), input: "搜索", enter: true });
  console.log(
    "Light snapshot + click + type + Enter (ms)",
    Math.round(performance.now() - fastStart),
  );
  assert.equal(await a.inputValue("input"), "测试搜索");
  assert.equal(await a.title(), "Enter");
  assert.equal(await b.inputValue("input"), "");
  shot = await cmd({ action: "snapshot", light: true, tab });
  await assert.rejects(
    cmd({ ...click(shot.controls[0]), input: "wrong" }),
    /目标不是可编辑控件/,
  );
  assert.throws(() =>
    validate({ ...click(field), input: "wrong", frame: "old-client" }),
  );
  assert.throws(() =>
    validate({ ...click(field), input: "wrong", enter: "yes" }),
  );
  panel = await ctx.newPage();
  panel.setDefaultTimeout(5000);
  await panel.goto(panelURL);
  await panel.getByText(/自动控制中/).waitFor();
  assert.equal(
    await panel.evaluate(() => chrome.action.getBadgeText({})),
    "ON",
  );
  assert.match(await panel.textContent("#last"), /click/);
  console.log("Closed panel control and reopen passed");
  // Playwright also attaches a debugger. Probe our extension's own session.
  const attached = () =>
    panel.evaluate(async (tabId) => {
      try {
        await chrome.debugger.sendCommand({ tabId }, "Page.getFrameTree");
        return true;
      } catch {
        return false;
      }
    }, tab);
  assert(await attached());
  shot = await snap();
  await cmd({
    action: "scroll",
    tab,
    frame: shot.frame,
    x: 100,
    y: 150,
    dy: 350,
  });
  await a.waitForFunction(() => scrollY === 350, null, { timeout: 3000 });
  const opened = await cmd({ action: "open", url: url(two) + "/new" });
  assert(!(await attached()));
  await cmd({ action: "close", tab: opened.tab });
  assert.equal((await cmd({ action: "tabs" })).length, 2);
  for (const action of actions)
    assert.equal(
      validate({
        action,
        tab,
        x: 1,
        y: 1,
        ...(action === "drag" ? { toX: 2, toY: 2 } : {}),
        dy: 1,
        frame: "x",
        text: "a",
        key: "Enter",
        url: url(one),
      }).action,
      action,
    );
  assert.throws(() => validate({ action: "eval" }));
  assert.throws(() => validate({ action: "open", url: "javascript:void(0)" }));
  await snap();
  assert(await attached());
  if (process.env.TEST_DEVICE_IDLE) {
    await panel.waitForTimeout(31000);
    assert(!(await attached()));
    await snap();
    assert(await attached());
    console.log("Idle release and resume passed");
  }
  await panel.click("#stop");
  await panel.getByText("已断开", { exact: true }).waitFor();
  assert.equal(await panel.evaluate(() => chrome.action.getBadgeText({})), "");
  assert(!(await attached()));
  await connect();
  await panel.getByText(/配对码无效/).waitFor();
  assert.equal(hub.api({}).length, 0);
  await assert.rejects(
    resolveMentions("@" + device.token, () => hub.add(new Map())),
    /已断开/,
  );
  await connect(hub.api({ action: "pair", name: "Office" }).code);
  await panel.getByText(/自动控制中/).waitFor();
  const [remote] = hub.api({});
  await panel.close();
  hub.api({ action: "disconnect", id: remote.id });
  panel = await ctx.newPage();
  panel.setDefaultTimeout(5000);
  await panel.goto(panelURL);
  await panel.locator("#form").waitFor();
  assert.equal(await panel.evaluate(() => chrome.action.getBadgeText({})), "");
  assert.equal(hub.api({}).length, 0);
  console.log("Remote disconnect with panel closed passed");
  console.log(
    "Device pairing, tabs, screenshot, automatic click, typing, scrolling, stale frame and replay passed",
  );
} finally {
  await ctx.close();
  hub.reset();
  for (const s of [server, one, two]) s.close();
}
