import assert from "node:assert/strict";
import { test } from "node:test";
import { excerpt, predictions } from "./predictions.mjs";
const turn = { id: "source", status: "completed" };
const user = {
  type: "userMessage",
  content: [
    { type: "text", text: "预览表格\n网页上传的附件（本机路径）\nexample.jpg" },
    {
      type: "text",
      text: "<browser_device>device instructions</browser_device>",
    },
    { type: "image", url: "mock" },
  ],
};
const reply = {
  type: "agentMessage",
  phase: "final_answer",
  text: "两行预览已完成。",
};
const items = [
  user,
  { type: "commandExecution", aggregatedOutput: "do not include" },
  reply,
];
test("only the current visible exchange is used, skip questions and sensitive text", () => {
  assert.deepEqual(JSON.parse(excerpt(items)), {
    user: "预览表格",
    assistant: reply.text,
  });
  for (const change of [
    { questions: [{ title: "选择" }] },
    { delivery: "async" },
    { phase: "commentary" },
    { text: "password=example" },
  ])
    assert.equal(excerpt([user, { ...reply, ...change }]), undefined);
  assert.equal(excerpt([reply]), undefined);
});
function fixture(timeout = 500) {
  const calls = [];
  const started = Promise.withResolvers();
  const engine = predictions(async (method, params) => {
    calls.push(method);
    if (method === "thread/start") {
      assert(params.ephemeral && params.isolatedDynamicTools);
      assert.deepEqual(params.environments, []);
      assert.deepEqual(params.dynamicTools, []);
      return { thread: { id: "temporary", ephemeral: true } };
    }
    if (method === "turn/start") {
      assert.equal(params.threadId, "temporary");
      assert.equal(params.input[0].text, excerpt(items));
      started.resolve();
      return { turn: { id: "child" } };
    }
  }, timeout);
  engine.complete("A", turn, items);
  return { engine, calls, started: started.promise };
}
test("one isolated prediction per completed turn, grouped requests, no new user messages", async () => {
  const { engine, calls, started } = fixture();
  assert.equal(await engine.get("B", turn.id), "");
  assert.equal(await engine.get("A", "older"), "");
  assert.deepEqual(calls, []);
  const wait = [engine.get("A", turn.id), engine.get("A", turn.id)];
  await started;
  assert.equal(
    engine.receive("turn/completed", { threadId: "A", turn }),
    false,
  );
  engine.receive("item/completed", {
    threadId: "temporary",
    item: { type: "agentMessage", text: '{"suggestion":"补全剩余三行"}' },
  });
  engine.receive("turn/completed", {
    threadId: "temporary",
    turn: { status: "completed" },
  });
  assert.deepEqual(await Promise.all(wait), ["补全剩余三行", "补全剩余三行"]);
  assert.equal(await engine.get("A", turn.id), "补全剩余三行");
  assert.deepEqual(calls, ["thread/start", "turn/start", "thread/unsubscribe"]);
  engine.clear();
});
test("timeouts and thread changes cancel the isolated turn only", async () => {
  for (const cancel of [true, false]) {
    const { engine, calls, started } = fixture(35);
    const wait = engine.get("A", turn.id);
    await started;
    if (cancel) engine.forget("A");
    assert.equal(await wait, "");
    assert.deepEqual(calls.slice(-2), ["turn/interrupt", "thread/unsubscribe"]);
    engine.complete("A", { ...turn, status: "interrupted" }, items);
    assert.equal(await engine.get("A", turn.id), "");
    engine.clear();
  }
});
