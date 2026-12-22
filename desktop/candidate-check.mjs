import assert from "node:assert/strict";
export async function candidateTests({ cmd, tab, a, origin, other }) {
  const caps = await cmd({ action: "snapshot", capabilities: true });
  assert.equal(caps.version, "1.0.19");
  assert.equal(caps.protocol, 2);
  assert(caps.features.includes("locate"));
  const el = (s, mode = {}) =>
    cmd({
      action: "snapshot",
      tab,
      element: { origin, ...mode },
      structure: typeof s === "string" ? { selector: s } : s,
    }).then((r) => r.structure);
  const act = (op, s, extra = {}) =>
    cmd({
      action: "locate",
      tab,
      origin,
      op,
      structure: typeof s === "string" ? { selector: s } : s,
      ...extra,
    });
  const wait = (selector, until, timeoutMs = 1000) =>
    act("wait", selector, { until, timeoutMs });
  await a.goto(origin);
  await a.setContent(`<style>button{width:100px;height:40px}svg{width:30px;height:25px}body{margin:0}</style>
 <div role="dialog" aria-busy="true" style="overflow:auto;height:220px">
 <div style="height:600px"></div><div data-row-key="0" style="height:160px;overflow:auto"><div style="height:350px"></div>
 ${"<div>".repeat(43)}<button disabled><svg aria-label="eye-invisible"><rect width="30" height="25"></rect></svg></button>${"</div>".repeat(43)}
 </div></div><input aria-label="Filter orders 主页"><button id="last">click</button>`);
  await a.evaluate(() => {
    window.touched = 0;
    const b = document.querySelector("button");
    b.onclick = () => {
      window.touched++;
      setTimeout(
        () =>
          document.body.insertAdjacentHTML("beforeend", "<aside>ready</aside>"),
        100,
      );
    };
  });
  const svg =
    '[role="dialog"] [data-row-key="0"] button:nth-of-type(1) svg[aria-label="eye-invisible"]';
  await act("scrollIntoView", svg);
  assert(
    await a.evaluate(() =>
      [...document.querySelectorAll("[role=dialog],[data-row-key]")].every(
        (n) => n.scrollTop > 0,
      ),
    ),
  );
  const brief = await el(svg, { fast: true, levels: 1 });
  assert.equal(brief.levels.length, 1);
  assert(brief.truncated);
  assert.equal(brief.levels[0].tag, "svg");
  const xp = brief.levels[0].xpath;
  assert(xp.split("/").length >= 48);
  assert.equal((await el({ xpath: xp }, { fast: true })).levels[0].tag, "svg");
  await assert.rejects(act("click", svg), /DISABLED/);
  for (const until of ["idle", "enabled", "hit"])
    await assert.rejects(wait(svg, until, 180), /TIMEOUT/);
  await a.evaluate(() => {
    document.querySelector("button").disabled = false;
    document.querySelector("[role]").setAttribute("aria-busy", "false");
  });
  await wait(svg, "idle");
  await wait(svg, "hit");
  const tic = performance.now();
  await act("click", { xpath: xp });
  console.log("deep SVG XPath click ms", Math.round(performance.now() - tic));
  await wait("aside", "visible");
  assert.equal(await a.evaluate(() => window.touched), 1);
  const input = '[aria-label="Filter orders 主页"]';
  const inserted = await act("input", input, { text: "fixture" });
  assert.equal(inserted.inputEvent, true);
  assert.equal(await a.inputValue("input"), "fixture");
  await a.evaluate(() => {
    const field = document.querySelector("input");
    field.blur();
    field.onfocus = () => (field.autocomplete = "one-time-code");
  });
  await assert.rejects(act("input", input, { text: "no" }), /NOT_EDITOR/);
  assert.equal(await a.inputValue("input"), "fixture");
  const before = performance.now();
  const batch = await cmd({
    action: "snapshot",
    tab,
    element: { origin, fast: true, levels: 2 },
    batch: [
      { selector: svg },
      { selector: "main" },
      { selector: "button" },
      { selector: input },
    ],
  });
  assert.equal(batch.sampling, "independent");
  assert.equal(batch.completed, 2);
  assert(batch.incomplete);
  assert.equal(batch.items[1].code, "NO_MATCH");
  assert.equal(batch.items[2].code, "MULTIPLE");
  console.log("4-target batch ms", Math.round(performance.now() - before));
  await a.setContent(
    '<button style="position:absolute;left:0;top:0;width:140px;height:50px">ok</button><div style="position:absolute;left:0;top:0;width:85px;height:50px;background:red"></div>',
  );
  await a.evaluate(() => {
    window.touched = 0;
    document.querySelector("button").onclick = () => window.touched++;
  });
  const partial = await el("button");
  assert(partial.partialHit);
  assert.equal(partial.cover.tag, "div");
  await act("click", "button");
  await a.evaluate(() => (document.querySelector("div").style.width = "160px"));
  await assert.rejects(act("click", "button"), /OCCLUDED/);
  assert.equal(await a.evaluate(() => window.touched), 1);
  for (const kind of [
    "native",
    "hover",
    "props",
    "legacy",
    "shadow",
    "decorative",
  ]) {
    await a.mouse.move(600, 500);
    await a.setContent(
      '<table><tr><th id="outer"><span><i><svg width="80" height="40"><rect width="80" height="40"/></svg></i></span></th></tr></table>',
    );
    await a.evaluate((kind) => {
      window.touched = 0;
      const outer = document.querySelector("th"),
        child = outer.querySelector("i");
      outer.onclick = () => window.touched++;
      outer.__reactProps$demo = { onClick: outer.onclick };
      const fn = () => window.touched++;
      if (kind === "native") child.addEventListener("click", fn);
      if (kind === "hover")
        outer.onmouseenter = () => child.addEventListener("click", fn);
      if (kind === "props") child.__reactProps$demo = { onClick: fn };
      if (kind === "legacy")
        child.parentNode.__reactEventHandlers$demo = { onClickCapture: fn };
      if (kind === "shadow") {
        const shadow = outer
          .querySelector("span")
          .attachShadow({ mode: "open" });
        shadow.innerHTML = "<button>demo</button>";
      }
    }, kind);
    if (kind === "decorative") {
      await act("click", "#outer");
      assert.equal(await a.evaluate(() => window.touched), 1);
    } else {
      await assert.rejects(act("click", "#outer"), /NESTED_CONTROL/);
      assert.equal(await a.evaluate(() => window.touched), 0);
      if (kind === "shadow") {
        await act("click", "span >>> button");
        assert.equal(await a.evaluate(() => window.touched), 1);
      }
    }
  }
  console.log(
    "Nested native, hover, React, Shadow guards and single decorative SVG click passed",
  );
  await a.setContent(
    '<div id="row" data-row-key="0" style="width:100px"><button style="width:100px"><i style="display:block">icon</i></button></div>',
  );
  await assert.rejects(act("click", "#row"), /NESTED_CONTROL/);
  for (const mutation of ["key", "replace", "props", "record"]) {
    await a.evaluate((mutation) => {
      window.touched = 0;
      const b = document.querySelector("button"),
        row = document.querySelector("#row");
      b.onclick = () => window.touched++;
      b.__reactProps$demo = { record: { id: "synthetic" } };
      b.onmouseenter = () => {
        if (mutation === "key") row.dataset.rowKey = "1";
        if (mutation === "replace") b.replaceWith(b.cloneNode(true));
        if (mutation === "props") b.__reactProps$demo = {};
        if (mutation === "record") b.__reactProps$demo.record.id = "changed";
      };
    }, mutation);
    await a.mouse.move(600, 500);
    await assert.rejects(act("click", "i"), /STALE/);
    assert.equal(await a.evaluate(() => window.touched), 0);
  }
  await a.setContent(
    '<iframe srcdoc="<main></main>"></iframe><iframe id="other" src="' +
      other +
      '"></iframe>',
  );
  await a.evaluate(() => {
    window.touched = 0;
    const root = document
      .querySelector("iframe")
      .contentDocument.querySelector("main")
      .attachShadow({ mode: "open" });
    root.innerHTML = "<button>Inside</button><input>";
    root.querySelector("button").onclick = () => window.touched++;
  });
  const inner = "iframe:nth-child(1) >>> main >>> button";
  const found = await el(inner, { fast: true });
  assert.equal(
    (await el({ xpath: found.levels[0].xpath }, { fast: true })).levels[0].tag,
    "button",
  );
  await assert.rejects(act("click", "iframe:nth-child(1)"), /NESTED_CONTROL/);
  await assert.rejects(act("click", "#other"), /NESTED_CONTROL/);
  await assert.rejects(act("click", "#other >>> button"), /CROSS_ORIGIN/);
  await act("click", inner);
  assert.equal(await a.evaluate(() => window.touched), 1);
  await act("input", "iframe:nth-child(1) >>> main >>> input", {
    text: "frame test",
  });
  assert.equal(
    await a.evaluate(
      () =>
        document
          .querySelector("iframe")
          .contentDocument.querySelector("main")
          .shadowRoot.querySelector("input").value,
    ),
    "frame test",
  );
  console.log(
    "Candidate actions, boundaries, async wait, batch, reuse and stale guards passed",
  );
  await a.goto(origin);
}

export function testNetworkRoute(req, res) {
  const path = req.url.split("?")[0];
  if (!path.startsWith("/net-")) return false;
  if (path === "/net-redirect") {
    res.writeHead(302, { Location: "/news" });
    res.end();
    return true;
  }
  if (path === "/net-fail") res.statusCode = 503;
  res.setHeader("Content-Type", "application/json");
  const respond = () =>
    res.end(
      req.url.includes("dup")
        ? '{"data":{"id":1,"id":2}}'
        : '{"data":{"id":9007199254740993}}',
    );
  if (path === "/net-late") setTimeout(respond, 2100);
  else respond();
  return true;
}

export async function networkTests({ cmd, tab, a, origin }) {
  await a.goto(origin);
  const diag = (diagnose) => cmd({ action: "snapshot", tab, diagnose });
  const targets = ["ok", "miss", "fail", "redirect", "late", "many"].map(
    (n) => ({
      path: "/net-" + n,
      fields: {
        "query.name": "string",
        "body.id": "number",
        "response.data.id": "number",
      },
    }),
  );
  targets[0].compare = "id";
  const { id } = await diag({ op: "start", origin, targets, durationMs: 1700 });
  await a.evaluate(async () => {
    history.pushState({}, "", "/spa");
    const post = (suffix, body) =>
      fetch("/net-ok" + suffix, {
        method: "POST",
        body,
        headers: { "Content-Type": "application/json" },
      });
    void fetch("/net-late");
    await post("?name=a", '{"id":9007199254740993}');
    await post("?name=b", '{"id":9007199254740992}');
    await post(
      "?name=a&name=b&dup",
      '{"id":9007199254740993,"id":9007199254740993}',
    );
    await fetch("/net-redirect");
    await fetch("/net-fail");
    await Promise.all(
      Array.from({ length: 11 }, (_, i) => fetch("/net-many?i=" + i)),
    );
  });
  const partial = await diag({ op: "read", id });
  assert.equal(partial.targets.length, 6);
  assert.equal(partial.targets[4].pending, 1);
  await new Promise((r) => setTimeout(r, 2000));
  const result = await diag({ op: "stop", id });
  assert(result.expired);
  const [ok, miss, failed, redirect, late, many] = result.targets;
  assert.equal(ok.completed, 3);
  assert.deepEqual(
    ok.rows.map((r) => r.integer.requestResponse),
    ["equal", "different", "unavailable"],
  );
  assert(ok.rows.every((r) => r.integer.react === "unavailable"));
  assert(
    ok.rows[2].fields.every(
      (f) => f.actual === "unavailable" && f.match === null,
    ),
  );
  assert.equal(ok.rows[2].body.topLevelCount, undefined);
  assert.equal(ok.rows[2].body.duplicateKeys, true);
  assert(miss.missing);
  assert.equal(failed.failed, 1);
  assert.equal(redirect.redirected, 1);
  assert.equal(late.timedOut, 1);
  assert.equal(late.rows[0].response.format, "unavailable");
  assert(many.overflow);
  assert.equal(many.count, 10);
  assert(!/900719925|net-ok|body\.id|query\.name/.test(JSON.stringify(result)));
  await assert.rejects(diag({ op: "read", id }), /失效/);
  console.log(
    "Six exact routes, SPA, duplicate keys, long integers, timeout, HTTP errors, redirect and overflow passed",
  );
}
