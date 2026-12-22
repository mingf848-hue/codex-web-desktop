import {
  testNetworkRoute,
  networkTests,
  candidateTests,
} from "./candidate-check.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { unzipSync } from "fflate";
import { downloadExtension } from "./downloads.mjs";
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
    if (testNetworkRoute(req, res)) return;
    if (req.url === "/fixture?plain") return res.end("sample");
    if (req.url.startsWith("/fixture?")) {
      res.setHeader("Content-Type", "application/json");
      return res.end(
        JSON.stringify({ data: { ok: true, value: "privateExample" } }),
      );
    }
    if (req.url === "/search")
      return res.end(
        '<form action="/results"><input name="q" aria-label="搜索"></form>',
      );
    if (req.url.startsWith("/results?"))
      return res.end('<a href="/news">新闻</a>');
    if (req.url === "/news") return res.end("<button>已显示</button>");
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
async function packagedExtension() {
  const folder = await mkdtemp(join(tmpdir(), "remote-candidate-"));
  let bytes;
  await downloadExtension(
    {},
    {
      writeHead(code) {
        assert.equal(code, 200);
      },
      end(data) {
        bytes = data;
      },
    },
    () => true,
  );
  const files = unzipSync(bytes);
  for (const [name, content] of Object.entries(files)) {
    assert.match(name, /^[A-Za-z0-9_.-]+$/);
    await writeFile(join(folder, name), content);
  }
  const manifest = JSON.parse(Buffer.from(files["manifest.json"]));
  assert.deepEqual(manifest.permissions, ["debugger", "tabs", "storage"]);
  assert.equal(manifest.host_permissions, undefined);
  console.log(
    "Loaded isolated download ZIP",
    manifest.version,
    Object.keys(files).length,
  );
  return folder;
}
const ext = await packagedExtension();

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
    "1.0.19",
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
  assert.equal(await panel.locator("#version").textContent(), "v1.0.19");
  assert.equal(await panel.locator("#connection").textContent(), "已连接");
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
  await candidateTests({ cmd, tab, a, origin: url(one), other: url(two) });
  await networkTests({ cmd, tab, a, origin: url(one) });
  await a.goto(url(one));
  const searchPage = `<input aria-label="搜索" onkeydown="if(event.key==='Enter')setTimeout(()=>document.querySelector('button').hidden=false,75)">
  <button hidden onclick="document.querySelector('output').textContent=document.querySelector('input').value;this.textContent='已显示'">新闻</button><output></output>`;
  const steps = [
    { action: "input", label: "搜索", text: "今日科技新闻", enter: true },
    { action: "click", label: "新闻" },
    { action: "wait", label: "已显示" },
  ];
  const timings = [];
  for (let i = 0; i < 4; i++) {
    await a.setContent(searchPage);
    const start = performance.now();
    const result = await cmd({ action: "flow", tab, origin: url(one), steps });
    assert.equal(result.completed, 3);
    assert(result.controls.some((e) => e.label === "已显示"));
    timings.push(Math.round(performance.now() - start));
    assert.equal(await a.textContent("output"), "今日科技新闻");
  }
  console.log("Search, wait, click news, verify (ms): cold then warm", timings);
  assert(ref.text.includes('"action":"flow"'));
  await a.setContent(
    '<button onclick="this.textContent=123">同名</button><button>同名</button>',
  );
  const sequence = {
    action: "flow",
    tab,
    origin: url(one),
    steps: [{ action: "click", label: "同名" }],
  };
  await assert.rejects(cmd(sequence), /同名控件不唯一/);
  assert.equal(await a.locator("button").first().textContent(), "同名");
  await assert.rejects(
    cmd({ ...sequence, origin: url(two) }),
    /网站来源已改变/,
  );
  assert.throws(() =>
    validate({ ...sequence, steps: Array(7).fill(sequence.steps[0]) }),
  );
  assert.throws(() =>
    validate({ ...sequence, steps: [{ action: "eval", label: "demo" }] }),
  );
  await a.setContent(
    '<button onclick="this.textContent=123">开始</button><button>重复</button><button>重复</button>',
  );
  await assert.rejects(
    cmd({
      ...sequence,
      steps: [
        { action: "click", label: "开始" },
        { action: "click", label: "重复" },
      ],
    }),
    /已完成 1 步/,
  );
  assert.equal(await a.locator("button").first().textContent(), "123");
  await a.goto(url(one) + "/search");
  const nav = await cmd({ ...sequence, steps });
  assert.equal(nav.completed, 3);
  assert.equal(a.url(), url(one) + "/news");
  await a.setContent('<a href="' + url(two) + '">外站</a>');
  await assert.rejects(
    cmd({
      ...sequence,
      steps: [
        { action: "click", label: "外站" },
        { action: "click", label: "Try" },
      ],
    }),
    /网站来源已改变/,
  );
  await a.waitForURL(url(two) + "/");
  assert.equal(await a.textContent("button"), "Try");
  console.log("Same-origin navigation and cross-origin stop passed");
  await a.goto(url(one));
  const diag = (diagnose) => cmd({ action: "snapshot", tab, diagnose });
  const start = {
    op: "start",
    origin: url(one),
    path: "/fixture",
    fields: {
      "body.item": "number",
      "body.large": "number",
      "body.fraction": "number",
      "body.exp": "number",
      "query.kind": "string",
      "response.data.ok": "boolean",
      "response.data.absent": "number",
    },
  };
  await assert.rejects(diag({ ...start, origin: url(two) }), /来源/);
  assert.throws(() =>
    validate({
      action: "snapshot",
      tab,
      diagnose: { ...start, fields: { "body.token": "string" } },
    }),
  );
  const { id } = await diag(start);
  const read = () => diag({ op: "read", id });
  assert.equal((await read()).count, 0);
  await a.evaluate(() => {
    document.querySelector("button").onclick = async () => {
      history.pushState({}, "", "/detail");
      history.replaceState({}, "", "/detail/active");
      await fetch("/fixture-other");
      await (
        await fetch("/fixture?kind=privateExample", {
          method: "POST",
          body: JSON.stringify({
            item: "privateExample",
            password: "privateExample",
          }),
        })
      ).json();
    };
  });
  const control = await cmd({ action: "snapshot", tab, light: true });
  const { x: cx, y: cy } = control.controls[0];
  await cmd({ action: "click", tab, frame: control.frame, x: cx, y: cy });
  let report = await read();
  for (let i = 0; i < 10 && (!report.count || report.pending); i++)
    report = await read();
  assert.equal(report.count, 1);
  assert.equal(report.pending, 0);
  const row = report.rows[0];
  assert.equal(row.method, "POST");
  assert.equal(row.status, 200);
  assert(row.ms >= 0);
  assert.equal(row.fields[0].actual, "string");
  assert.equal(row.fields[0].match, false);
  assert.equal(row.fields[4].match, true);
  assert.equal(row.fields[5].match, true);
  assert.equal(row.fields[6].actual, "missing");
  assert(!JSON.stringify(report).includes("privateExample"));
  assert.deepEqual(row.body, { format: "json", topLevelCount: 2 });
  assert.deepEqual(row.response, { format: "json", topLevelCount: 1 });
  await a.evaluate(async () => {
    await fetch("/fixture?again", {
      method: "POST",
      body: '{"large":9007199254740993,"item":1,"fraction":1.00,"exp":1e3}',
    });
    await fetch("/fixture?plain", { method: "POST", body: "privateExample" });
  });
  report = await read();
  for (let n = 0; n < 10 && report.pending; n++) report = await read();
  assert.equal(report.count, 3);
  assert.equal(report.pending, 0);
  const [, numbers, plain] = report.rows;
  assert.equal(numbers.occurrence, 2);
  assert.equal(numbers.fields[0].numberKind, "safeInteger");
  assert.equal(numbers.fields[1].numberKind, "unsafeInteger");
  assert.equal(numbers.fields[2].numberKind, "decimal");
  assert.equal(numbers.fields[3].numberKind, "exponent");
  assert.equal(plain.body.format, "nonJson");
  assert.equal(plain.response.format, "nonJson");
  assert.equal(plain.fields[0].match, null);
  assert(
    !/privateExample|900719925474099|password/.test(JSON.stringify(report)),
  );
  await diag({ op: "stop", id });
  await assert.rejects(read(), /失效/);
  assert.throws(
    () =>
      validate({
        action: "snapshot",
        tab,
        diagnose: { ...start, script: "invalid" },
      }),
    /参数无效/,
  );
  const shapeProbe = await diag(start);
  await a.evaluate(async () => {
    for (const suffix of [
      "",
      "?",
      "#",
      "#hiddenFragment",
      "?#",
      "?privateKey=privateValue&privateKey=again&bare#hiddenFragment",
      "?&&",
    ]) {
      await (await fetch("/fixture" + suffix, { cache: "no-store" })).text();
    }
  });
  const shapes = await diag({ op: "stop", id: shapeProbe.id });
  assert.deepEqual(
    shapes.rows.map((row) => row.urlShape),
    [
      [true, false, false, 0, "unobserved"],
      [false, true, false, 0, "unobserved"],
      [true, false, false, 0, "empty"],
      [true, false, false, 0, "nonEmpty"],
      [false, true, false, 0, "empty"],
      [false, false, true, 3, "nonEmpty"],
      [false, false, true, 0, "unobserved"],
    ].map(
      ([exact, emptyQueryOnly, hasNonEmptyQuery, paramCount, fragment]) => ({
        exact,
        emptyQueryOnly,
        hasNonEmptyQuery,
        paramCount,
        fragment,
      }),
    ),
  );
  for (const result of [report, shapes]) {
    const wire = JSON.stringify(result);
    for (const forbidden of [
      ...Object.keys(start.fields),
      url(one),
      "/fixture",
      "hiddenFragment",
      "privateKey",
      "privateValue",
      "privateExample",
    ]) {
      assert(!wire.includes(forbidden));
    }
  }
  console.log("URL shape and no-name checks passed");
  async function invalidates(change) {
    const check = await diag(start);
    await change();
    await assert.rejects(diag({ op: "read", id: check.id }), /失效/);
  }
  await invalidates(async () => {
    await b.bringToFront();
    await a.bringToFront();
  });
  await invalidates(() => a.reload());
  await invalidates(() => a.goto(url(one) + "/different"));
  await invalidates(() =>
    a.evaluate(() => {
      location.hash = "fragment";
    }),
  );
  await invalidates(async () => {
    await a.goto(url(two));
    await a.goto(url(one));
  });
  if (process.env.TEST_PROBE_TIMEOUT) {
    const long = await diag({ ...start, durationMs: 46000 });
    await new Promise((r) => setTimeout(r, 40500));
    await a.evaluate(async () => {
      history.pushState({}, "", "/late");
      await fetch("/fixture?late");
    });
    const readLate = await diag({ op: "read", id: long.id });
    assert.equal(readLate.count, 1);
    assert.equal(readLate.expired, false);
    await new Promise((r) => setTimeout(r, 6200));
    const done = await diag({ op: "stop", id: long.id });
    assert.equal(done.expired, true);
    assert.equal(done.completed, 1);
    console.log("40 second idle, SPA, expiration and collection passed");
  }
  console.log("Schema diagnosis passed");
  const inspectTree = (structure) =>
    cmd({ action: "snapshot", tab, structure });
  const element = (target, ownership = true, origin = url(one)) =>
    cmd({
      action: "snapshot",
      tab,
      element: { origin, ownership },
      structure: typeof target === "string" ? { selector: target } : target,
    }).then((r) => r.structure);
  await a.setContent(`<div role="dialog"><div role="grid" style="overflow:auto;width:300px;height:130px"><div role="row" data-row-key="123456789012345678"><div role="gridcell"><button id="canary"><span class="privateMarker">secretMarker</span></button><input value="privateValue" disabled></div></div><div style="height:500px"></div></div>
  <ul role="menu"><li role="menuitem"><a href="/privateMarker">link</a></li></ul><select><option>item</option></select>
  <div hidden>hidden</div></div>`);
  await a.evaluate(() => {
    window.calls = 0;
    const b = document.querySelector("button");
    b.addEventListener("click", () => window.calls++);
    b.addEventListener("pointerdown", () => window.calls++);
    b.parentElement.addEventListener("keydown", () => window.calls++);
    document
      .querySelector("input")
      .addEventListener("input", () => window.calls++);
  });
  const item = await element("span");
  assert.equal(item.levels[0].tag, "span");
  assert.equal(item.levels[1].control, true);
  assert.equal(item.controlLevel, 1);
  assert(item.scrollLevels.includes(4));
  assert(item.levels[1].nativeEvents.includes("click"));
  assert(item.levels[1].nativeEvents.includes("pointerdown"));
  assert(item.levels[2].nativeEvents.includes("keydown"));
  assert.equal(item.levels[4].scrollY, true);
  assert.equal(item.levels[5].role, "dialog");
  assert.deepEqual(item.ownership, { row: 3, table: 4, keyKind: "longDigits" });
  assert.equal(item.hit, "hit");
  assert(item.levels[0].xpath.startsWith("/*["));
  assert.equal(
    (await element(item.levels[0].selector)).levels[0].xpath,
    item.levels[0].xpath,
  );
  const point16 = {
    x: Math.round(item.rect.x + 3),
    y: Math.round(item.rect.y + 3),
  };
  assert.equal((await element(point16)).levels[0].tag, "span");
  const input16 = await element("input", false);
  assert.equal(input16.levels[0].disabled, true);
  assert(input16.levels[0].nativeEvents.includes("input"));
  assert(!input16.ownership);
  const link16 = await element("a");
  assert.equal(link16.levels[1].role, "menuitem");
  assert((await element("select")).levels[0].control);
  assert(
    !/canary|privateMarker|privateValue|secretMarker|123456789012345678/.test(
      JSON.stringify([item, input16, link16]),
    ),
  );
  await assert.rejects(element("div"), /元素/);
  await assert.rejects(element("a", true, url(two)), /来源/);
  await assert.rejects(element("div > div:nth-child(4)"), /元素/);
  for (const extra of [
    { script: "invalid" },
    { field: "value" },
    { ownership: 1 },
  ]) {
    assert.throws(() =>
      validate({
        action: "snapshot",
        tab,
        element: { origin: url(one), ...extra },
        structure: { selector: "button" },
      }),
    );
  }
  await a.evaluate(() => {
    const block = document.createElement("div");
    block.style = "position:fixed;inset:0;z-index:99;background:black";
    document.body.append(block);
  });
  assert.equal((await element("button")).hit, "blocked");
  assert.equal(await a.evaluate(() => window.calls), 0);
  console.log("Generic diagnostics passed");
  const checkTable = (selector, origin = url(one)) =>
    cmd({
      action: "snapshot",
      tab,
      structure: { selector },
      origin,
      table: true,
    }).then((r) => r.structure);
  await a.setContent(
    "<main><table><thead><tr><th>title</th></tr></thead><tbody></tbody></table></main>",
  );
  await a.evaluate(() => {
    const body = document.querySelector("tbody");
    for (const key of [
      "0",
      "1",
      "1",
      "123456789012345678",
      "privateMarker",
      null,
    ]) {
      const r = body.insertRow();
      if (key !== null) r.setAttribute("data-row-key", key);
      r.insertCell().innerHTML =
        '<button><span class="anticon-eye">privateMarker</span></button>';
      r.querySelector("button").addEventListener(
        "click",
        () => (document.title = "clicked"),
      );
    }
  });
  await assert.rejects(checkTable("main"), /表格/);
  await assert.rejects(checkTable("tr"), /表格/);
  await assert.rejects(checkTable("table", url(two)), /来源/);
  assert.throws(() =>
    validate({
      action: "snapshot",
      tab,
      table: true,
      origin: url(one),
      structure: { selector: "tr" },
      field: "other",
    }),
  );
  for (const extra of [
    { script: "invalid" },
    { structure: { selector: "tr", depth: 1 } },
    { table: false },
    { origin: undefined },
    { structure: { x: 1, y: 2 } },
  ]) {
    assert.throws(() =>
      validate({
        action: "snapshot",
        tab,
        structure: { selector: "tr" },
        origin: url(one),
        table: true,
        ...extra,
      }),
    );
  }
  const layout = await checkTable("table");
  assert.equal(layout.rowCount, 6);
  assert.equal(layout.columnCount, 1);
  assert.equal(layout.duplicates, true);
  assert.equal(layout.missing, 1);
  assert.equal(layout.rows[3].keyKind, "longDigits");
  assert.equal(layout.rows[4].keyKind, "other");
  assert.equal(layout.rows[5].keyPresent, false);
  assert.equal(layout.rows[0].eye.levels[1].nativeClick, true);
  assert.equal(layout.rows[0].eye.levels[0].nativeClick, false);
  assert(!/privateMarker|123456789012345678/.test(JSON.stringify(layout)));
  assert.notEqual(await a.title(), "clicked");
  assert.equal((await checkTable("tbody>tr:nth-child(2)")).parents[0], "tbody");
  await a.evaluate(() => {
    const b = document.querySelector("tbody");
    while (b.rows.length > 2) b.deleteRow(2);
  });
  assert.equal((await checkTable("table")).sequence, "zero");
  await a.evaluate(() => {
    [...document.querySelector("tbody").rows].forEach(
      (tr, i) => (tr.dataset.rowKey = String(i + 1)),
    );
  });
  assert.equal((await checkTable("table")).sequence, "one");
  await a.evaluate(() => {
    const b = document.querySelector("tbody");
    for (let i = 0; i < 42; i++)
      b.insertRow().insertCell().textContent = "sample";
  });
  assert.equal((await checkTable("table")).truncated, true);
  if (process.env.REACT_FIXTURE) {
    await a.setContent('<div id="app"></div>');
    for (const pkg of ["react", "react-dom"])
      await a.addScriptTag({
        path:
          process.env.REACT_FIXTURE +
          "/" +
          pkg +
          "/umd/" +
          pkg +
          ".production.min.js",
      });
    await a.evaluate(() => {
      const h = React.createElement,
        root = ReactDOM.createRoot(document.querySelector("#app"));
      function Row({ record }) {
        return h(
          "tr",
          { "data-row-key": record.id },
          h(
            "td",
            null,
            h(
              "button",
              {
                onClick: () => {
                  document.title = "clicked";
                },
              },
              h("span", { className: "anticon-eye" }, "privateMarker"),
            ),
          ),
        );
      }
      for (const id of ["123456789012345678", "123456789012345679"]) {
        const record = {
          id,
          memberId: 9007199254740992,
          status: 2,
          siteId: "privateMarker",
          createdAt: "privateMarker",
          isSensitive: true,
          isTop: false,
          isSpec: 1,
        };
        Object.defineProperty(
          record,
          id.endsWith("8") ? "createdAt" : "notes",
          {
            get() {
              document.title = "getter";
              return "privateMarker";
            },
          },
        );
        ReactDOM.flushSync(() =>
          root.render(h("table", null, h("tbody", null, h(Row, { record })))),
        );
      }
    });
    const generic = await element("button > span");
    assert.equal(generic.levels[0].react.currentRecord, "unknown");
    assert.equal(generic.levels[0].react.componentRootStatus, "boundary");
    assert.equal(generic.levels[3].react.currentRecord, "object");
    assert(generic.levels[1].react.handlers.includes("onClick"));
    assert.equal(generic.ownership.row, 3);
    assert.equal(generic.ownership.table, 5);
    assert(!/privateMarker|12345678901234567/.test(JSON.stringify(generic)));
    const single = await checkTable("tr");
    const binding = single.rows[0].react;
    assert(binding?.current?.hasRecord, JSON.stringify(single));
    assert.equal(binding.current.id.matchesKey, true);
    assert.equal(binding.alternate.id.matchesKey, false);
    assert.equal(binding.current.memberId.numberKind, "unsafeInteger");
    assert.equal(binding.current.memberId.matchesKey, null);
    assert.equal(binding.idsMatch, false);
    assert.equal(binding.alternate.createdAt, "missing");
    assert.equal(binding.current.createdAt, "string");
    assert.equal(binding.current.siteId, "string");
    assert.equal(binding.current.status, "number");
    assert.equal(binding.current.isSensitive, "boolean");
    assert.equal(binding.current.isTop, "boolean");
    assert.equal(binding.current.isSpec, "number");
    assert.equal(binding.sameRecord, false);
    assert.equal(binding.host.hasRecord, false);
    assert(!JSON.stringify(single).includes("notes"));
    assert.equal(single.rows[0].eye.levels[1].reactClick, true);
    assert(!/privateMarker|12345678901234567/.test(JSON.stringify(single)));
    assert(!["clicked", "getter"].includes(await a.title()));
    console.log("React current and alternate passed");
  }
  for (const [fixture, hostKey, fiberKey] of [
    [process.env.REACT16_FIXTURE, "eventHandlers", "internalInstance"],
    [process.env.REACT_FIXTURE, "props", "fiber"],
  ]) {
    if (!fixture) continue;
    await a.goto(url(one));
    await a.setContent('<div id="compat-test"></div>');
    for (const pkg of ["react", "react-dom"])
      await a.addScriptTag({
        path: fixture + "/" + pkg + "/umd/" + pkg + ".production.min.js",
      });
    await a.evaluate(() => {
      window.touches = 0;
      const h = React.createElement,
        mark = () => {
          window.touches++;
        };
      function Row({ record }) {
        return h(
          "tr",
          { "data-row-key": String(record.id) },
          h(
            "td",
            null,
            h("input", { onChange: mark, onFocus: mark }),
            h(
              "button",
              { onClick: mark },
              h(
                "span",
                { className: "anticon-eye", onMouseEnter: mark },
                "test",
              ),
            ),
          ),
        );
      }
      for (let pass = 0; pass < 2; pass++)
        ReactDOM.render(
          h(
            "table",
            null,
            h(
              "tbody",
              null,
              Array.from({ length: 9 }, (_, i) =>
                h(Row, {
                  key: i,
                  record: { id: i + pass, siteId: "privateMarker" },
                }),
              ),
            ),
          ),
          document.querySelector("#compat-test"),
        );
    });
    const tested = await checkTable("table");
    assert.equal(tested.rows.length, 9);
    for (const r of tested.rows) {
      assert.equal(r.react.hostKey, hostKey);
      assert.equal(r.react.fiberKey, fiberKey);
      assert.equal(r.react.fiber, true);
      const sides = [r.react.candidates.attached, r.react.candidates.alternate];
      assert(
        sides.every(
          (side) =>
            side.stateNodeMatch &&
            side.recordLevel === 1 &&
            side.record.id.numberKind === "safeInteger",
        ),
      );
      assert.equal(sides.filter((side) => side.propsMatch).length, 1);
      assert.equal(r.react.rootStatus, "resolved");
      assert.equal(r.react.host.hasRecord, false);
      assert.equal(r.react.current.id.matchesKey, true);
      assert.equal(r.react.alternate.id.matchesKey, false);
      assert.equal(r.eye.levels[1].reactClick, true);
    }
    for (const [tag, event] of [
      ["input", "onChange"],
      ["button", "onClick"],
      ["span", "onMouseEnter"],
    ]) {
      const result = await element("tr:nth-child(1) " + tag);
      const meta = result.levels[0].react;
      assert.equal(meta.hostKey, hostKey);
      assert.equal(meta.fiberKey, fiberKey);
      assert.equal(meta.handlerStatus, "ok");
      assert(meta.handlers.includes(event));
      assert.equal(meta.currentRecord, "unknown");
      assert.equal(meta.componentRootStatus, "boundary");
      assert.equal(
        result.levels[result.ownership.row].react.currentRecord,
        "object",
      );
      assert(!/privateMarker|__react/.test(JSON.stringify(result)));
    }
    assert.equal(await a.evaluate(() => window.touches), 0);
    console.log(
      hostKey,
      "nine current + alternate rows, input/button/icon passed",
    );
  }
  await a.goto(url(one));
  await a.setContent("<button>test</button>");
  assert.equal((await element("button")).levels[0].react.hostKey, "missing");
  await a.evaluate(() => {
    window.touches = 0;
    const props = {
      onFocus() {
        window.touches++;
      },
    };
    Object.defineProperty(props, "onClick", {
      get() {
        window.touches++;
      },
    });
    const node = document.querySelector("button");
    node.__reactEventHandlers$privateMarker = props;
    Object.defineProperty(node, "__reactInternalInstance$privateMarker", {
      get() {
        window.touches++;
      },
    });
  });
  const guarded = (await element("button")).levels[0].react;
  assert.equal(guarded.handlerStatus, "accessor");
  assert.equal(guarded.fiberStatus, "accessor");
  assert.deepEqual(guarded.handlers, ["onFocus"]);
  assert.equal(await a.evaluate(() => window.touches), 0);
  console.log("Accessor guard passed");
  // No live page data: emulate both branches and a deliberately detached root.
  await a.goto(url(one));
  await a.setContent("<table><tbody><tr><td>sample</td></tr></tbody></table>");
  await a.evaluate(() => {
    window.touches = 0;
    const fail = () => {
      window.touches++;
      throw Error("not callable");
    };
    const decimal = { e: 1, s: 1, toString: fail, valueOf: fail };
    Object.defineProperty(decimal, "c", { get: fail });
    const first = {
      id: decimal,
      memberId: { digits: [], toString: fail },
      siteId: "privateMarker",
      status: 1,
      createdAt: null,
      isSensitive: false,
      isTop: false,
      isSpec: 1,
    };
    const second = { id: 123456789012345678901n, memberId: 9007199254740992 };
    function pair(x, y) {
      x.alternate = y;
      y.alternate = x;
    }
    const rootState = {};
    const root = { tag: 3, stateNode: rootState },
      rootAlt = { tag: 3, stateNode: rootState };
    pair(root, rootAlt);
    for (const tag of ["tr", "td"]) {
      const el = document.querySelector(tag);
      const p = {},
        q = {};
      const leftParent = { tag: 5, return: root },
        rightParent = { tag: 5, return: rootAlt };
      pair(leftParent, rightParent);
      if (root.child) root.child.sibling = leftParent;
      else root.child = leftParent;
      if (rootAlt.child) rootAlt.child.sibling = rightParent;
      else rootAlt.child = rightParent;
      const left = {
        tag: 0,
        return: leftParent,
        memoizedProps: { record: first },
      };
      const right = {
        tag: 0,
        return: leftParent,
        memoizedProps: { record: second },
      };
      pair(left, right);
      leftParent.child = left;
      rightParent.child = right;
      const x = { tag: 5, return: left, stateNode: el, memoizedProps: p };
      const y = { tag: 5, return: right, stateNode: el, memoizedProps: q };
      pair(x, y);
      left.child = x;
      right.child = y;
      el.__reactInternalInstance$test = x;
      el.__reactEventHandlers$test = q;
    }
  });
  const detached = await checkTable("table");
  const singleCell = await element("td");
  for (const r of [
    detached.rows[0].react,
    singleCell.levels[0].react,
    singleCell.levels[1].react,
  ]) {
    assert.equal(r.rootStatus, "rootUnavailable");
    const { attached, alternate } = r.candidates;
    assert.equal(attached.stateNodeMatch, true);
    assert.equal(alternate.stateNodeMatch, true);
    assert.equal(attached.propsMatch, false);
    assert.equal(alternate.propsMatch, true);
    assert.equal(attached.recordLevel, 1);
    assert.equal(attached.record.id.shape, "ces");
    assert.equal(attached.record.memberId.shape, "digits");
    assert.equal(attached.record.siteId, "string");
    assert.equal(alternate.record.id.type, "bigint");
    assert.equal(alternate.record.memberId.numberKind, "unsafeInteger");
    assert(
      !/privateMarker|123456789012|90071992547|toString|valueOf/.test(
        JSON.stringify(r),
      ),
    );
  }
  assert.equal(detached.rows[0].react.current, null);
  assert.equal(detached.rows[0].react.alternate, null);
  await a.evaluate(() => {
    const x = document.querySelector("tr").__reactInternalInstance$test;
    const root = x.return.return.return;
    root.stateNode.current = root.alternate;
    const cell = document.querySelector("td").__reactInternalInstance$test;
    cell.return = {
      tag: 5,
      return: cell.return,
      memoizedProps: { record: {} },
    };
    cell.alternate.stateNode = document.body;
    Object.defineProperty(cell.alternate.return.memoizedProps, "record", {
      get() {
        window.touches++;
      },
    });
  });
  const resolved = (await checkTable("tr")).rows[0].react;
  assert.equal(resolved.rootStatus, "resolved");
  assert.equal(resolved.current.id.type, "bigint");
  assert.equal(resolved.alternate.id.shape, "ces");
  const stopped = (await element("td")).levels[0].react.candidates;
  assert.equal(stopped.attached.stop, "boundary");
  assert.equal(stopped.attached.record, null);
  assert.equal(stopped.alternate.stop, "accessor");
  assert.equal(stopped.alternate.stateNodeMatch, false);
  assert.equal(await a.evaluate(() => window.touches), 0);
  await a.evaluate(() => {
    const branch = document.querySelector("tr").__reactInternalInstance$test;
    branch.return.return.alternate.child = null;
    const cell = document.querySelector("td").__reactInternalInstance$test;
    cell.return = {
      tag: 11,
      memoizedProps: Object.create({ record: {} }),
      return: {
        tag: 14,
        memoizedProps: {
          record: { id: 1, memberId: "privateMarker", isSpec: false },
        },
      },
    };
  });
  const uncertain = (await checkTable("tr")).rows[0].react;
  assert.equal(uncertain.rootStatus, "childMissing");
  assert.equal(uncertain.current, null);
  assert.equal(uncertain.candidates.alternate.propsMatch, true);
  const inherited = (await element("td")).levels[0].react.candidates.attached;
  assert.equal(inherited.recordLevel, 2);
  assert.equal(inherited.record.memberId.type, "string");
  assert.equal(inherited.record.isSpec, "boolean");
  assert(!JSON.stringify(inherited).includes("privateMarker"));
  console.log(
    "Detached root, shared parent, independent row/cell candidates and accessor guard passed",
  );
  await a.goto(url(one));
  await a.setContent(
    "<table><tbody><tr><td><button>test</button></td></tr></tbody></table>",
  );
  await a.evaluate(() => {
    const el = document.querySelector("td");
    const props = {};
    const root = { tag: 3, stateNode: {} };
    root.stateNode.current = root;
    const row = { tag: 0, memoizedProps: { record: { id: 1 } }, return: root };
    const parent = { tag: 5, return: row };
    const fiber = {
      tag: 5,
      memoizedProps: props,
      stateNode: el,
      return: parent,
    };
    root.child = row;
    row.child = parent;
    parent.child = fiber;
    el.__reactFiber$one = fiber;
    el.__reactProps$one = props;
  });
  const boundary = async () => (await element("td")).levels[0].react;
  for (const tag of [5, 4, 27]) {
    await a.evaluate(
      (tag) => (document.querySelector("td").__reactFiber$one.return.tag = tag),
      tag,
    );
    const data = await boundary();
    assert.equal(data.hostRootStatus, "resolved");
    assert.equal(data.componentRootStatus, "boundary");
    assert.equal(data.currentRecord, "unknown");
    assert.equal(data.candidates.attached.stop, "boundary");
  }
  await a.evaluate(() => {
    const el = document.querySelector("td");
    el.__reactFiber$one.return.child = null;
  });
  assert.equal((await boundary()).hostRootStatus, "childMissing");
  await a.evaluate(() => {
    const el = document.querySelector("td");
    el.__reactEventHandlers$one = el.__reactProps$one;
    delete el.__reactProps$one;
  });
  assert.equal((await boundary()).hostRootStatus, "rendererMismatch");
  await a.evaluate(() => {
    const el = document.querySelector("td");
    el.__reactProps$ = el.__reactEventHandlers$one;
    el.__reactFiber$ = el.__reactFiber$one;
    delete el.__reactEventHandlers$one;
    delete el.__reactFiber$one;
  });
  assert.equal((await boundary()).hostRootStatus, "rendererMismatch");
  console.log("Renderer pair, mounted child and host/portal isolation passed");
  console.log("Read-only table diagnostics passed");
  await a.setContent(
    '<main><button>Try</button><input value="secret"><div hidden id="hidden"></div></main>',
  );
  const { structure } = await inspectTree({ selector: "main" });
  assert.equal(structure.tree.children.length, 2);
  assert(!JSON.stringify(structure).includes("secret"));
  const domButton = structure.tree.children[0];
  assert.equal(
    (await inspectTree({ selector: domButton.selector })).structure.tree.tag,
    "button",
  );
  assert.equal(
    (await inspectTree({ x: 10, y: 10 })).structure.ancestors.at(-1).tag,
    "main",
  );
  await assert.rejects(inspectTree({ selector: "aside" }), /未找到/);
  assert.throws(() =>
    validate({ action: "snapshot", tab, structure: { depth: 6 } }),
  );
  await a.setContent(
    '<iframe srcdoc="<div id=host></div>"></iframe><iframe id="other" src="' +
      url(two) +
      '"></iframe>',
  );
  await a.evaluate(() => {
    const host = document
      .querySelector("iframe")
      .contentDocument.querySelector("#host");
    host.attachShadow({ mode: "open" }).innerHTML =
      '<button id="inner">test</button>';
  });
  await assert.rejects(inspectTree({ selector: "iframe" }), /匹配多个节点/);
  const inside = (
    await inspectTree({
      selector: "body > iframe:nth-child(1) >>> #host >>> button",
    })
  ).structure;
  assert.equal(inside.tree.id, "inner");
  assert(inside.ancestors.some((n) => n.boundary === "iframe"));
  assert.equal(
    (await inspectTree({ selector: inside.tree.selector })).structure.tree.id,
    "inner",
  );
  const point = inside.tree.rect;
  const inner16 = await element("iframe:nth-child(1) >>> #host >>> button");
  assert.equal(inner16.hit, "hit");
  assert(inner16.levels.some((l) => l.boundary === "iframe"));
  assert(inner16.levels.some((l) => l.boundary === "shadow"));
  assert.equal(
    (await element({ x: Math.round(point.x + 5), y: Math.round(point.y + 5) }))
      .levels[0].tag,
    "button",
  );
  await assert.rejects(element("#other >>> body"), /元素/);
  assert.equal(
    (
      await inspectTree({
        x: Math.round(point.x + 5),
        y: Math.round(point.y + 5),
      })
    ).structure.tree.id,
    "inner",
  );
  assert.equal(
    (await inspectTree({ selector: "#other" })).structure.tree.boundary,
    "inaccessible",
  );
  await assert.rejects(
    inspectTree({ selector: "#other >>> body" }),
    /无法进入/,
  );
  const branch = (
    await inspectTree({ selector: "iframe:nth-child(1)", depth: 5 })
  ).structure.tree;
  assert(JSON.stringify(branch).includes('"inner"'));
  await a.evaluate(
    () => (document.querySelector("iframe").style.opacity = "0"),
  );
  await assert.rejects(
    inspectTree({ selector: inside.tree.selector }),
    /未找到/,
  );
  await a.goto(url(one));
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
  const opened = await cmd({
    action: "flow",
    url: url(two) + "/new",
    steps: [
      { action: "click", label: "Try" },
      { action: "wait", label: "123" },
    ],
  });
  assert.equal(opened.completed, 2);
  assert(!(await attached()));
  await cmd({ action: "close", tab: opened.tab });
  assert.equal((await cmd({ action: "tabs" })).length, 2);
  for (const action of actions.filter((a) => a !== "locate"))
    assert.equal(
      validate({
        action,
        ...(action === "flow" ? { origin: url(one), steps } : {}),
        tab,
        x: 1,
        y: 1,
        ...(action === "drag" ? { toX: 2, toY: 2 } : {}),
        dy: 1,
        frame: "x",
        text: "a",
        key: "Enter",
        ...(action === "flow" ? {} : { url: url(one) }),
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
  await rm(ext, { recursive: true, force: true });
  hub.reset();
  for (const s of [server, one, two]) s.close();
}
