import test from "node:test";
import assert from "node:assert/strict";
import { createAccounts } from "./accounts.mjs";
function setup(busy = false, loggedIn = true) {
  let active = "a";
  const calls = [];
  const api = createAccounts(
    async (method, p) => {
      calls.push(method);
      if (method === "accountSession/list")
        return {
          supportsChatgptAccountSwitching: true,
          sessions: (loggedIn ? ["a", "b"] : []).map((id) => ({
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
      if (method === "account/read") return { account: null };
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
  const a = setup(false, false);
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
  const a = setup(false, false);
  const { loginId } = await a.handle({ op: "deviceLogin" });
  a.completed({ loginId, success: true });
  assert(!a.locked());
  assert.equal((await a.handle({ op: "loginStatus", loginId })).state, "done");
});
test("independent add, callback binding and one-click return", async () => {
  let selected = "a",
    added = false,
    sent = 0;
  const api = createAccounts(
    async (method, p) => {
      if (method === "accountSession/list")
        return {
          supportsChatgptAccountSwitching: false,
          sessions: (added ? ["a", "b"] : ["a"]).map((key) => ({
            isActive: key === selected,
            selectedWorkspaceAccountId: key,
            sessionId: key,
            workspaces: [{ accountId: key }],
          })),
        };
      if (method === "accountSession/switch") {
        assert.equal(p.allowBrowserLogin, false);
        selected = p.sessionId;
        return {};
      }
      if (method === "experimentalFeature/enablement/set") return {};
      if (method === "accountSession/add") {
        assert.equal(p.switchToAddedAccount, false);
        return {
          loginId: "add",
          authUrl:
            "https://auth.openai.com/oauth/authorize?redirect_uri=http://127.0.0.1:1455/auth/callback&state=test",
        };
      }
      throw Error(method);
    },
    () => false,
    async (url, options) => {
      assert.equal(options.redirect, "manual");
      assert.equal(url.origin, "http://127.0.0.1:1455");
      sent++;
      if (url.pathname === "/auth/callback")
        return Response.redirect("http://localhost:1455/success");
      added = true;
      api.completed({ loginId: "add", success: true });
      return new Response();
    },
  );
  const d = await api.handle({ op: "addAccount" });
  assert(d.adding);
  const finish = (callback) =>
    api.handle({ op: "finishAccount", loginId: d.loginId, callback });
  const cb = "http://127.0.0.1:1455/auth/callback?code=mock&state=test";
  for (const bad of [
    cb.replace("1455", "8080"),
    cb.replace("test", "wrong"),
    cb + "&code=two",
  ])
    await assert.rejects(finish(bad));
  assert.equal(sent, 0);
  await finish(cb);
  await assert.rejects(finish(cb));
  assert.equal(sent, 2);
  assert.equal(selected, "a");
  for (const id of ["b", "a"]) {
    const result = await api.handle({
      op: "switchAccount",
      sessionId: id,
      accountId: id,
    });
    assert.equal(result.choices.find((c) => c.active).sessionId, id);
  }
});
