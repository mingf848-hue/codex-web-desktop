import test from "node:test";
import assert from "node:assert/strict";
import { addQuotaDetails, retryAt, selectLimits } from "./quota.mjs";

const short = {
  windowDurationMins: 300,
  usedPercent: 100,
  resetsAt: 1797355522,
};
const week = {
  windowDurationMins: 10080,
  usedPercent: 99,
  resetsAt: 1797653026,
};
const turn = (retry, completedAt = 1797352238) => ({
  completedAt,
  error: { message: "try again at " + retry + "." },
});

test("same-day UTC hint selects the actual 5 hour window", () => {
  assert.deepEqual(selectLimits(turn("5:25 PM"), [short, week]), [short]);
});
test("explicit day selects weekly window even if last snapshot still reported 99%", () => {
  assert.deepEqual(
    selectLimits(turn("Dec 19th, 2026 4:03 AM"), [
      { ...short, usedPercent: 20 },
      week,
    ]),
    [week],
  );
});
test("undated retry may roll over midnight and month", () => {
  const t = turn("12:05 AM", Date.UTC(2026, 11, 31, 23, 51) / 1000);
  assert.equal(retryAt(t), Date.UTC(2027, 0, 1, 0, 5) / 1000);
});
test("unmatched retry yields only the time, never a guessed limit type", () => {
  assert.deepEqual(selectLimits(turn("6:25 PM"), [short, week]), [
    { resetsAt: Date.UTC(2026, 11, 15, 18, 25) / 1000 },
  ]);
});
test("errors without retry hints use only exhausted windows", () => {
  assert.deepEqual(selectLimits(turn("unknown"), [short, week]), [short]);
  assert.deepEqual(selectLimits(turn("unknown"), [week]), []);
});

test("a just-rejected turn can resolve a missing history snapshot using the live window", async () => {
  const now = Math.floor(Date.now() / 1000);
  const reset = now + 3600;
  const t = {
    id: "test",
    completedAt: now,
    error: { message: "quota", codexErrorInfo: "usageLimitExceeded" },
  };
  await addQuotaDetails(
    async (method) =>
      method === "thread/read"
        ? { thread: { id: "t", path: import.meta.filename } }
        : {
            ordinaryUsageAllowed: false,
            rateLimits: {
              primary: { ...week, usedPercent: 100, resetsAt: reset },
            },
          },
    "t",
    [t],
  );
  assert.deepEqual(t.error.limits, [
    { windowDurationMins: 10080, resetsAt: reset },
  ]);
});
