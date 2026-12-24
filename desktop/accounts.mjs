export function createAccounts(rpc, busy, request = fetch) {
  let pending,
    changing = false;
  let enabled;
  async function list() {
    // Reapply the daemon's runtime setting on first access after a restart.
    await (enabled ??= rpc("experimentalFeature/enablement/set", {
      enablement: { chatgpt_account_switching: true },
    }).catch(() => {}));
    const data = await rpc("accountSession/list", {
      refreshWorkspaceMetadata: false,
    });
    const choices = [];
    for (const s of data.sessions) {
      // Some daemon versions return saved sessions with a false feature flag.
      // The daemon still checks workspace policy on every actual switch.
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
  async function handle({ op, sessionId, accountId, loginId, callback }) {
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
      if (op === "finishAccount") {
        const p = pending;
        if (!p?.redirect || p.id !== loginId || p.state !== "waiting" || p.sent)
          throw Error("授权已结束或已提交，请刷新账号列表");
        const invalid = "请粘贴本次授权后地址栏中的完整回调链接";
        if (
          typeof callback !== "string" ||
          callback.length > 16384 ||
          !URL.canParse(callback)
        )
          throw Error(invalid);
        const u = new URL(callback);
        const q = u.searchParams;
        if (
          u.origin + u.pathname !== p.redirect ||
          u.username ||
          u.password ||
          u.hash ||
          q.getAll("state").length !== 1 ||
          q.get("state") !== p.nonce ||
          q.getAll("code").length !== 1 ||
          !q.get("code")
        )
          throw Error(invalid);
        p.sent = true;
        try {
          // Never fetch a user-supplied URL or forward credentials to a redirect.
          const opts = {
            redirect: "manual",
            signal: AbortSignal.timeout(45000),
          };
          const url = new URL(p.redirect);
          url.searchParams.set("code", q.get("code"));
          url.searchParams.set("state", p.nonce);
          const res = await request(url, opts);
          const location = res.headers.get("location");
          if (location && res.status >= 300 && res.status < 400) {
            const next = new URL(location, url);
            if (
              next.pathname === "/success" &&
              ["localhost", "127.0.0.1"].includes(next.hostname) &&
              next.port === url.port &&
              next.protocol === "http:"
            ) {
              const done = await request(
                new URL("/success" + next.search, url),
                opts,
              );
              await done.body?.cancel();
            }
          }
          await res.body?.cancel();
        } catch {
          throw Error("授权结果待确认，请等待或刷新账号列表");
        }
        return {};
      }
      if (busy()) throw Error("网页任务正在运行，请在完成后切换账号");
      if (pending?.state === "waiting")
        throw Error("已有登录请求，请等待授权完成或取消");
      if (op === "deviceLogin" || op === "addAccount") {
        const adding = (await list()).choices.some((c) => c.active);
        if (adding !== (op === "addAccount"))
          throw Error("登录状态已变化，请刷新账号列表");
        let d, redirect, nonce;
        if (adding) {
          try {
            d = await rpc("accountSession/add", {
              switchToAddedAccount: false,
            });
          } catch {
            throw Error(
              "无法添加账号，请检查 Codex 版本及工作区权限。当前账号已保留",
            );
          }
          if (URL.canParse(d.authUrl)) {
            const u = new URL(d.authUrl);
            const dest = u.searchParams.get("redirect_uri");
            nonce = u.searchParams.get("state");
            if (
              u.origin === "https://auth.openai.com" &&
              u.pathname === "/oauth/authorize" &&
              nonce &&
              /^http:\/\/127\.0\.0\.1:\d{1,5}\/auth\/callback$/.test(dest)
            ) {
              redirect = dest;
              d.verificationUrl = d.authUrl;
            }
          }
        } else
          d = await rpc("account/login/start", { type: "chatgptDeviceCode" });
        if (
          !d.loginId ||
          (adding ? !redirect : !d.userCode) ||
          !/^https:\/\/auth\.openai\.com\//.test(d.verificationUrl)
        ) {
          if (d.loginId)
            await rpc("account/login/cancel", { loginId: d.loginId });
          throw Error("未获取到官方授权地址");
        }
        pending = { id: d.loginId, state: "waiting", redirect, nonce };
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
        return {
          adding,
          loginId: d.loginId,
          code: d.userCode,
          url: d.verificationUrl,
        };
      }
      if (op !== "switchAccount" || !accountId || !sessionId)
        throw Error("请选择账号");
      const match = (c) =>
        c.sessionId === sessionId && c.accountId === accountId;
      const target = (await list()).choices.find(match);
      if (!target || target.active || busy())
        throw Error("账号状态已变化，请刷新");
      try {
        await rpc("accountSession/switch", {
          sessionId,
          accountId,
          allowBrowserLogin: false,
        });
      } catch {
        throw Error(
          "切换未确认，请刷新。若授权已过期，请重新添加该账号，并检查工作区权限",
        );
      }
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
