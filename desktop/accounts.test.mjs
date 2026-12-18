import test from "node:test";
import assert from "node:assert/strict";
import { createAccounts } from "./accounts.mjs";
function setup(busy = false) {
  let active = "a";
  const calls = [];
  const api = createAccounts(
    async (method, p) => {
      calls.push(method);
      if (method === "accountSession/list")
        return {
          supportsChatgptAccountSwitching: true,
          sessions: ["a", "b"].map((id) => ({
            sessionId: id,
            isActive: id === active,
            selectedWorkspaceAccountId: id,
            email: id + "@example.org",
            workspaces: [
              { accountId: id },
              { accountId: "revoked", isDeactivated: true },
            ],
          })),
        };
      if (method === "accountSession/switch") {
        active = p.sessionId;
        return {};
      }
      if (method === "account/login/start")
        return {
          loginId: "test",
          verificationUrl: "https://auth.openai.com/codex/device",
          userCode: "example",
        };
      if (method === "account/login/cancel") return { status: "canceled" };
      throw Error(method);
    },
    () => busy,
  );
  return { ...api, calls };
}
test("switch verifies session against list and reads back selection", async () => {
  const a = setup();
  const request = { op: "switchAccount", sessionId: "b", accountId: "b" };
  await assert.rejects(a.handle({ ...request, accountId: "revoked" }));
  await assert.rejects(a.handle({ ...request, sessionId: "a" }));
  assert(!a.calls.includes("accountSession/switch"));
  const r = await a.handle(request);
  assert.equal(r.choices.find((c) => c.active).sessionId, "b");
});
test("active turns prevent login and switching", async () => {
  const a = setup(true);
  for (const op of ["deviceLogin", "switchAccount"])
    await assert.rejects(a.handle({ op }), /运行/);
  assert.equal(a.calls.length, 0);
});
test("device login locks sends, ignores unrelated notifications and supports cancellation", async () => {
  const a = setup();
  const { loginId } = await a.handle({ op: "deviceLogin" });
  a.completed({ loginId: "else", success: true });
  assert(a.locked());
  assert.equal((await a.handle({ op: "accounts" })).waiting, loginId);
  await assert.rejects(a.handle({ op: "deviceLogin" }));
  await a.handle({ op: "cancelLogin", loginId });
  assert(!a.locked());
  assert(a.calls.includes("account/login/cancel"));
  assert(!a.calls.includes("account/logout"));
});
test("device completion unlocks delivery", async () => {
  const a = setup();
  const { loginId } = await a.handle({ op: "deviceLogin" });
  a.completed({ loginId, success: true });
  assert(!a.locked());
  assert.equal((await a.handle({ op: "loginStatus", loginId })).state, "done");
});
