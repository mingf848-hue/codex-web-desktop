import test from "node:test";
import assert from "node:assert/strict";
import { marketplace, appRow } from "./marketplace.mjs";
const app = (name, accessible = false) => ({
  name,
  id: name,
  isAccessible: accessible,
  installUrl: "https://chatgpt.com/apps/" + name + "/connector_123",
  logoUrl: "/images/ecosystem/apps/mail/icon.png",
});
test("catalog paginates and preserves real connection states", async () => {
  let calls = 0;
  const store = marketplace(async (method, p) => {
    calls++;
    assert.equal(method, "app/list");
    if (!p.cursor) return { data: [app("Other")], nextCursor: "next" };
    return { data: [app("Gmail", true), app("GitHub"), app("Other")] };
  });
  assert.equal((await store.read({})).total, 3);
  assert.equal((await store.read({ query: "git" })).rows[0].connected, false);
  assert.equal((await store.read({ connected: true })).rows[0].name, "Gmail");
  assert.equal(
    (await store.read({ available: true })).rows.some((a) => a.connected),
    false,
  );
  assert.equal(calls, 2);
  store.clear();
  await store.read({});
  assert.equal(calls, 4);
  await store.read({ force: true });
  assert.equal(calls, 6);
});
test("catalog only accepts official connector destinations and known image hosts", () => {
  for (const installUrl of [
    "javascript:alert(0)",
    "https://chatgpt.com.example.org/apps/test",
    "https://chatgpt.com@evil.test/apps/x",
    "https://chatgpt.com/auth",
  ]) {
    assert.equal(appRow({ ...app("test"), installUrl }), undefined);
  }
  assert.equal(
    appRow({ ...app("test"), logoUrl: "//untrusted.test/logo.png" }).icon,
    "",
  );
});
test("account switch invalidates in-flight catalog", async () => {
  const g = Promise.withResolvers();
  const store = marketplace(() => g.promise);
  const result = store.read({});
  store.clear();
  g.resolve({ data: [app("Old")] });
  await assert.rejects(result, /账号/);
});
