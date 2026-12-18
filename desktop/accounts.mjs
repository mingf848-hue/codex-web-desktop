export function createAccounts(rpc, busy) {
  let pending,
    changing = false;
  async function list() {
    const data = await rpc("accountSession/list", {
      refreshWorkspaceMetadata: false,
    });
    const choices = [];
    for (const s of data.sessions) {
      if (!s.isActive && !data.supportsChatgptAccountSwitching) continue;
      for (const w of s.workspaces) {
        const active =
          s.isActive && w.accountId === s.selectedWorkspaceAccountId;
        if (!active && (w.isDeactivated || w.canAccessWithSession === false))
          continue;
        choices.push({
          sessionId: s.sessionId,
          accountId: w.accountId,
          active,
          label: [s.email || s.displayName || "ChatGPT", w.name]
            .filter(Boolean)
            .join(" · "),
        });
      }
    }
    if (!choices.some((c) => c.active)) {
      const { account } = await rpc("account/read", { refreshToken: false });
      if (account)
        choices.unshift({ active: true, label: account.email || account.type });
    }
    return {
      choices,
      waiting: pending?.state === "waiting" ? pending.id : null,
    };
  }
  function completed({ loginId, success }) {
    if (pending && pending.id === loginId)
      pending.state = success ? "done" : "failed";
  }
  async function handle({ op, sessionId, accountId, loginId }) {
    if (op === "accounts") return list();
    if (op === "loginStatus") {
      if (!pending || pending.id !== loginId)
        throw Error("登录已结束，请刷新账号列表");
      return { state: pending.state };
    }
    if (changing) throw Error("正在处理账号请求");
    changing = true;
    try {
      if (op === "cancelLogin") {
        if (pending && pending.id === loginId && pending.state === "waiting") {
          await rpc("account/login/cancel", { loginId });
          if (pending.state === "waiting") pending.state = "failed";
        }
        return {};
      }
      if (busy()) throw Error("网页任务正在运行，请在完成后切换账号");
      if (pending?.state === "waiting")
        throw Error("已有登录请求，请等待授权完成或取消");
      if (op === "deviceLogin") {
        const d = await rpc("account/login/start", {
          type: "chatgptDeviceCode",
        });
        if (
          !d.loginId ||
          !d.userCode ||
          !/^https:\/\/auth\.openai\.com\//.test(d.verificationUrl)
        ) {
          if (d.loginId)
            await rpc("account/login/cancel", { loginId: d.loginId });
          throw Error("未获取到官方授权地址");
        }
        pending = { id: d.loginId, state: "waiting" };
        setTimeout(
          () => {
            if (pending?.id === d.loginId && pending.state === "waiting") {
              pending.state = "failed";
              rpc("account/login/cancel", { loginId: d.loginId }).catch(
                () => {},
              );
            }
          },
          15 * 60 * 1000,
        ).unref();
        return { loginId: d.loginId, code: d.userCode, url: d.verificationUrl };
      }
      if (op !== "switchAccount" || !accountId || !sessionId)
        throw Error("请选择账号");
      const match = (c) =>
        c.sessionId === sessionId && c.accountId === accountId;
      const target = (await list()).choices.find(match);
      if (!target || target.active || busy())
        throw Error("账号状态已变化，请刷新");
      await rpc("accountSession/switch", {
        sessionId,
        accountId,
        allowBrowserLogin: false,
      });
      const after = await list();
      if (!after.choices.some((c) => match(c) && c.active))
        throw Error("未确认切换，请刷新账号列表");
      return after;
    } finally {
      changing = false;
    }
  }
  return {
    handle,
    completed,
    locked: () => changing || pending?.state === "waiting",
  };
}
