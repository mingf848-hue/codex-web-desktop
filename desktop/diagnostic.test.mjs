import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { createServer as local, createConnection } from "node:net";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { deviceHub } from "./devices.mjs";
import {
  validate,
  capabilities,
  checkedResult,
  requireSupport,
  networkError,
} from "./extension/actions.mjs";
import { jsonTypes, queryTypes, sameInteger } from "./extension/schema.mjs";
const origin = "https://example.test";
const start = {
  op: "start",
  origin,
  path: "/test",
  fields: { "body.id": "number", "response.data.id": "number" },
};
const cmd = (diagnose) => ({ action: "snapshot", tab: 1, diagnose });
const read = cmd({ op: "read", id: "00000000-0000-0000-0000-000000000000" });
test("selector grammar and action boundary", () => {
  const query = (selector) => ({
    action: "locate",
    op: "click",
    tab: 1,
    origin,
    structure: { selector },
  });
  for (const s of [
    '[role="dialog"] button:nth-of-type(2)',
    '[aria-label="Filter orders"]',
    '[data-row-key="0"]',
  ])
    validate(query(s));
  for (const s of [
    '[value="x"]',
    '[aria-label*="foo"]',
    '[data-row-key="1234"]',
    '[aria-label="token"]',
    '[href="abc"]',
    ":has(*)",
    "*+*",
    "[style]",
    '[role="dialog" i]',
  ])
    assert.throws(() => validate(query(s)));
  for (const s of [
    { selector: "a", x: 1 },
    { xpath: "//input/@value" },
    { x: 0, y: 0 },
  ])
    assert.throws(() => validate({ ...query("a"), structure: s }));
  for (const extra of [{ script: "demo" }, { text: "!" }, { op: "evaluate" }])
    assert.throws(() => validate({ ...query("a"), ...extra }));
  assert.throws(() =>
    validate({
      action: "snapshot",
      tab: 1,
      element: { origin },
      batch: Array(9).fill({ selector: "a" }),
    }),
  );
});
test("compare gate, wire size, ambiguous data and fixed response", () => {
  const peer = { ...capabilities("1.0.19"), status: "ok" };
  peer.features = peer.features.filter((k) => k !== "sameRequestInteger");
  const t = { path: start.path, fields: start.fields, compare: "id" };
  for (const d of [
    { ...start, compare: "id" },
    { op: "start", origin, targets: [t] },
  ])
    assert.throws(() => requireSupport(validate(cmd(d)), peer), /UNSUPPORTED/);
  const fields = {};
  for (let i = 0; i < 24; i++)
    fields[
      "body." +
        [
          "a".repeat(40),
          "b".repeat(40),
          "c".repeat(40),
          "d".repeat(40),
          "e".repeat(40),
          "f".repeat(38) + i,
        ].join(".")
    ] = "number";
  assert.throws(
    () =>
      validate(
        cmd({
          op: "start",
          origin,
          targets: Array.from({ length: 6 }, (_, i) => ({
            fields,
            path: "/p" + i,
          })),
        }),
      ),
    /COMMAND_TOO_LARGE/,
  );
  const state = {};
  assert.equal(
    jsonTypes(start.fields, "body", '{"id":1,"\\u0069d":2}', state)["body.id"]
      .actual,
    "unavailable",
  );
  assert.equal(state.topLevelCount, undefined);
  assert.equal(
    jsonTypes(
      start.fields,
      "response",
      '{"data":{"id":1},"data":{"id":2}}',
      {},
    )["response.data.id"].match,
    null,
  );
  assert.equal(
    queryTypes({ "query.x": "string" }, new URLSearchParams("x=1&x=1"))[
      "query.x"
    ].actual,
    "unavailable",
  );
  assert.equal(
    sameInteger(
      "id",
      '{"id":9007199254740993}',
      '{"data":{"id":"9007199254740993"}}',
    ),
    "equal",
  );
  assert.equal(
    sameInteger(
      "id",
      '{"id":9007199254740993}',
      '{"data":{"id":9007199254740992}}',
    ),
    "different",
  );
  assert.equal(
    sameInteger(
      "id",
      '{"id":9007199254740993,"id":9007199254740992}',
      '{"data":{"id":9007199254740992}}',
    ),
    "unavailable",
  );
  const good = {
    count: 0,
    missing: true,
    pending: 0,
    completed: 0,
    failed: 0,
    overflow: false,
    incomplete: 0,
    redirected: 0,
    timedOut: 0,
    expired: false,
    rows: [],
  };
  assert.equal(checkedResult(read, good), good);
  for (const bad of [
    { image: "bad" },
    { count: 1 },
    { pending: 1 },
    { rows: [{ fields: {} }] },
    { original: "data" },
    { missing: false },
  ])
    assert.throws(() => checkedResult(read, { ...good, ...bad }));
  const batch = {
    action: "snapshot",
    tab: 1,
    element: { origin },
    batch: [{ selector: "a" }],
  };
  const response = {
    sampling: "independent",
    completed: 0,
    incomplete: true,
    items: [{ ok: false, code: "NO_MATCH" }],
  };
  checkedResult(batch, response);
  for (const bad of [
    { completed: 1 },
    { incomplete: false },
    { sampling: "simultaneous" },
  ])
    assert.throws(() => checkedResult(batch, { ...response, ...bad }));
  assert(!networkError("sensitive marker").includes("marker"));
});
test("CLI rejects a legacy screenshot before writing a file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "legacy-check-")),
    path = join(dir, "bridge");
  const server = local((s) =>
    s.once("data", () =>
      s.end(JSON.stringify({ result: { image: "QQ==", frame: "legacy" } })),
    ),
  );
  server.listen(path);
  await once(server, "listening");
  try {
    await assert.rejects(
      promisify(execFile)(process.execPath, [
        "device-command.mjs",
        path,
        JSON.stringify(read),
      ]),
      /UNSUPPORTED_RESPONSE/,
    );
    assert.deepEqual(await readdir(dir), ["bridge"]);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test("unannounced peers keep ordinary commands; no fallback screenshot", async () => {
  const server = createServer(),
    hub = deviceHub(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    for (const modern of [false, true]) {
      const { code } = hub.api({ action: "pair", name: "fixture" });
      const ws = new WebSocket(
        "ws://127.0.0.1:" + server.address().port + "/desktop/device",
        { origin: "chrome-extension://" + "a".repeat(32) },
      );
      await once(ws, "open");
      ws.send(
        JSON.stringify({
          code,
          ...(modern ? { capabilities: capabilities("1.0.19") } : {}),
        }),
      );
      await once(ws, "message");
      const dev = [...hub.add(new Map()).values()].at(-1),
        path = dev.input.text.match(
          /\/tmp\/codex-web-device-[\w-]+\/bridge/,
        )[0];
      const send = async (c) => {
        const s = createConnection(path);
        s.write(JSON.stringify(c) + "\n");
        let data = "";
        for await (const p of s) data += p;
        return JSON.parse(data);
      };
      let count = 0;
      ws.on("message", (data) => {
        const { cmd, id } = JSON.parse(data);
        count++;
        ws.send(
          JSON.stringify({
            id,
            result:
              cmd.action === "tabs" ? [] : { image: "QQ==", frame: "oops" },
          }),
        );
      });
      const cap = (await send({ action: "snapshot", capabilities: true }))
        .result;
      assert.equal(cap.status, modern ? "ok" : "CAPABILITIES_UNKNOWN");
      assert.deepEqual((await send({ action: "tabs" })).result, []);
      assert.match(
        (await send(read)).error,
        modern ? /UNSUPPORTED_RESPONSE/ : /CAPABILITIES_UNKNOWN/,
      );
      assert.equal(count, modern ? 2 : 1);
      ws.close();
      await once(ws, "close");
    }
  } finally {
    hub.reset();
    server.close();
  }
});
