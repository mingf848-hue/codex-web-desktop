import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createDelivery } from "./delivery.mjs";

function setup(handler, { resume, turn, opened = true } = {}) {
  const calls = [];
  const active = new Map();
  if (turn) active.set("a", { id: turn });
  const deliver = createDelivery({
    active,
    opened: new Set(opened ? ["a"] : []),
    resume,
    mentions: (cwd) => mentionCatalog(handler, cwd),
    projects: async () => ["/home/node"],
    rpc: (method, params) => {
      calls.push(method);
      return handler(method, params);
    },
  });
  const body = { op: "send", id: "a", text: "输入", requestId: randomUUID() };
  return { calls, active, deliver, body };
}

test("only a definite end of the active turn falls through to a new turn", async () => {
  const { calls, deliver, body } = setup(
    (m, p) => {
      assert.equal(p.clientUserMessageId, body.requestId);
      if (m === "turn/steer") {
        assert.equal(p.expectedTurnId, "old");
        throw Error("no active turn to steer");
      }
      return { turn: { id: "new" } };
    },
    { turn: "old" },
  );
  assert.deepEqual(await deliver(body), { id: "a", turn: "new" });
  assert.deepEqual(calls, ["turn/steer", "turn/start"]);
});

test("do not redirect input into a different active task", async () => {
  const { calls, deliver, body } = setup(() => {}, { turn: "new" });
  await assert.rejects(deliver({ ...body, targetTurn: "old" }), /切换/);
  assert.deepEqual(calls, []);
});

test("an independent writer gets a fork, subsequent input uses that same fork", async () => {
  const { calls, deliver, body, active } = setup(
    (m, p) => {
      if (m === "thread/fork") {
        assert.equal(p.threadId, "a");
        return { thread: { id: "b" } };
      }
      assert.equal(p.threadId, "b");
      return m === "turn/start" ? { turn: { id: "t" } } : { turnId: "t" };
    },
    {
      opened: false,
      resume: async () => {
        throw Error("thread a already has an active writer");
      },
    },
  );
  assert.deepEqual(await deliver(body), { id: "b", turn: "t", forked: true });
  active.set("b", { id: "t" });
  assert.equal(
    (await deliver({ ...body, id: "b", requestId: randomUUID() })).steered,
    true,
  );
  assert.deepEqual(calls, ["thread/fork", "turn/start", "turn/steer"]);
});

test("a different resume failure never creates a fork or submits input", async () => {
  const { calls, deliver, body } = setup(() => {}, {
    opened: false,
    resume: async () => {
      throw Error("timeout");
    },
  });
  await assert.rejects(deliver(body), /timeout/);
  assert.deepEqual(calls, []);
});

test("duplicate sends and status checks share one in-flight result", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const { calls, deliver, body } = setup(() => promise);
  const all = Promise.all([
    deliver(body),
    deliver(body),
    deliver({ op: "delivery", requestId: body.requestId }),
  ]);
  resolve({ turn: { id: "t" } });
  for (const receipt of await all)
    assert.deepEqual(receipt, { id: "a", turn: "t" });
  await assert.rejects(deliver({ ...body, text: "changed" }), /消息编号/);
  assert.deepEqual(calls, ["turn/start"]);
});

for (const found of [true, false])
  test(
    "a lost ack checks the exact client ID without resending, found=" + found,
    async () => {
      const { calls, deliver, body } = setup((m) => {
        if (m === "turn/start")
          throw Object.assign(Error("timeout"), { code: "RPC_TIMEOUT" });
        return {
          data: [
            {
              id: "t",
              items: [
                {
                  type: "userMessage",
                  clientId: found ? body.requestId : randomUUID(),
                },
              ],
            },
          ],
        };
      });
      if (found) assert.equal((await deliver(body)).turn, "t");
      else await assert.rejects(deliver(body), /timeout/);
      assert.deepEqual(calls, ["turn/start", "thread/turns/list"]);
    },
  );

test("a closed thread is resumed only after an explicit rejection", async () => {
  let resumed = 0;
  const { calls, deliver, body } = setup(
    () => {
      if (!resumed) throw Error("thread not found: a");
      return { turn: { id: "recovered" } };
    },
    {
      resume: async () => {
        resumed++;
      },
    },
  );
  assert.equal((await deliver(body)).turn, "recovered");
  assert.equal(resumed, 1);
  assert.deepEqual(calls, ["turn/start", "turn/start"]);
});

test("compaction returns an explicit wait result without starting another turn", async () => {
  const { calls, deliver, body } = setup(
    () => {
      throw Error("cannot steer a compact turn");
    },
    { turn: "compact" },
  );
  assert.deepEqual(await deliver(body), { id: "a", waitForIdle: true });
  assert.deepEqual(calls, ["turn/steer"]);
});

import { mentionCatalog } from "./mentions.mjs";
test("resolve enabled references from the daemon on start and steer", async () => {
  for (const turn of [undefined, "old"]) {
    const { deliver, body } = setup(
      (method, params) => {
        if (method === "skills/list")
          return {
            data: [
              {
                skills: [
                  {
                    name: "design",
                    enabled: true,
                    path: "/skills/design/SKILL.md",
                  },
                  { name: "disabled", enabled: false },
                ],
              },
            ],
          };
        if (method === "plugin/installed")
          return {
            marketplaces: [
              {
                plugins: [
                  {
                    name: "gmail",
                    enabled: true,
                    installed: true,
                    id: "gmail@market",
                  },
                ],
              },
            ],
          };
        assert.equal(method, turn ? "turn/steer" : "turn/start");
        assert.deepEqual(params.input.slice(1), [
          { type: "skill", name: "design", path: "/skills/design/SKILL.md" },
          { type: "mention", name: "gmail", path: "plugin://gmail@market" },
        ]);
        return { turn: { id: turn || "new" } };
      },
      { turn },
    );
    await deliver({
      ...body,
      text: "a@gmail.com 请@design @disabled ＠gmail @gmail @unknown",
      mentions: [{ path: "/fake" }],
    });
  }
});
test("email addresses never request a catalog", async () => {
  const { deliver, body, calls } = setup(() => ({ turn: { id: "new" } }));
  await deliver({ ...body, text: "test+tag@gmail.com" });
  assert.deepEqual(calls, ["turn/start"]);
});
