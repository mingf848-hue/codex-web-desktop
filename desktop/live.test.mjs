import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { liveUpdates, userPrompt, userReply } from "./live.mjs";

test("choice prompts are scoped to their thread and turn and never default to approval", () => {
  const prompt = userPrompt({
    id: 0,
    params: {
      threadId: "A",
      turnId: "T",
      questions: [
        {
          id: "opt",
          question: "选项",
          options: [{ label: "甲", description: "文字" }],
        },
        { id: "detail", question: "补充", options: null },
      ],
    },
  });
  const body = { thread: "A", turn: "T", values: ["甲", "中文说明"] };
  assert.deepEqual(JSON.parse(JSON.stringify(userReply(prompt, body))), {
    id: 0,
    result: {
      answers: { opt: { answers: ["甲"] }, detail: { answers: ["中文说明"] } },
    },
  });
  for (const wrong of [
    { thread: "B" },
    { turn: "old" },
    { values: ["甲"] },
    { values: ["甲", " "] },
  ])
    assert.throws(() => userReply(prompt, { ...body, ...wrong }));
  assert.throws(() => userReply(null, body));
  assert.throws(() => userReply({ ...prompt, kind: "approval" }, body));
  assert.equal(userPrompt({ params: {} }), undefined);
});

test("incremental stream isolates turns and catches up after backpressure and disconnect", () => {
  const active = new Map([["A", { id: "T", items: { x: { text: "初始" } } }]]),
    requests = new Map();
  const channel = liveUpdates(active, requests);
  const sent = [];
  const res = Object.assign(new EventEmitter(), {
    setHeader() {},
    write(line) {
      sent.push(JSON.parse(line));
    },
    end(line) {
      sent.push(JSON.parse(line));
    },
  });
  channel.subscribe(res, { id: "A", turn: "T", incremental: true });
  try {
    assert.equal(sent.shift().live.items.x.text, "初始");
    channel.notify("B", { itemId: "x", delta: "别的会话" });
    channel.notify("A", { itemId: "x", delta: "新" });
    assert.deepEqual(sent.splice(0), [{ itemId: "x", delta: "新" }]);
    requests.set(1, { thread: "A", id: 1 });
    requests.set(2, { thread: "B", id: 2 });
    channel.notify("A", { prompts: true });
    assert.deepEqual(sent.shift().requests, [{ thread: "A", id: 1 }]);
    res.writableNeedDrain = true;
    active.get("A").items.x.text = "初始新数据";
    channel.notify("A", { itemId: "x", delta: "数据" });
    assert.equal(sent.length, 0);
    res.writableNeedDrain = false;
    res.emit("drain");
    assert.equal(sent.shift().live.items.x.text, "初始新数据");
    active.delete("A");
    channel.notify("A");
    assert.deepEqual(sent.shift(), { refresh: true });
    assert.equal(res.listenerCount("drain"), 0);
  } finally {
    res.emit("close");
  }
});

test("legacy streams receive full text, never unrecognized deltas", async () => {
  const active = new Map([["A", { id: "T", items: { a: { text: "one" } } }]]);
  const sent = [];
  const res = Object.assign(new EventEmitter(), {
    setHeader() {},
    write(line) {
      sent.push(JSON.parse(line));
    },
  });
  const channel = liveUpdates(active, new Map());
  try {
    channel.subscribe(res, { id: "A", turn: "T" });
    active.get("A").items.a.text += "two";
    channel.notify("A", { itemId: "a", delta: "two" });
    await new Promise((done) => setTimeout(done, 135));
    assert.deepEqual(
      sent.map((r) => r.live.items.a.text),
      ["one", "onetwo"],
    );
  } finally {
    res.emit("close");
  }
});
