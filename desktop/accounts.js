(() => {
  const panel = $("#accountPanel"),
    status = $("#accountStatus"),
    list = $("#accountList"),
    start = $("#deviceLogin"),
    refresh = $("#accountRefresh"),
    close = $("#accountClose");
  let pending,
    timer,
    working = false;
  function reset() {
    clearTimeout(timer);
    pending = null;
    $("#deviceSteps").hidden = true;
    $("#deviceCode").textContent = "";
    $("#deviceLink").removeAttribute("href");
    start.textContent = "登录其他账号";
  }
  function render({ choices, waiting }) {
    list.replaceChildren();
    for (const c of choices) {
      if (c.active) list.append(el("div", "当前账号 · " + c.label));
      else
        list.append(
          btn("切换到 " + c.label, () =>
            run(async () => {
              if (!confirm("将服务器上的 Codex 切换到 " + c.label + "？"))
                return;
              render(
                await api("switchAccount", {
                  sessionId: c.sessionId,
                  accountId: c.accountId,
                }),
              );
              status.textContent = "已切换账号";
              refreshProfile();
              refreshUsage();
            }),
          ),
        );
    }
    if (!choices.length) list.append(el("div", "尚未登录"));
    if (waiting && !pending) {
      pending = waiting;
      start.textContent = "取消登录";
      status.textContent = "有待完成的登录。可取消后重新获取验证码。";
      check();
    }
  }
  async function run(action) {
    if (working) return;
    working = true;
    status.textContent = "";
    for (const b of panel.querySelectorAll("button")) b.disabled = true;
    try {
      await action();
    } catch (e) {
      status.textContent = e.message;
    } finally {
      working = false;
      for (const b of panel.querySelectorAll("button")) b.disabled = false;
      for (const b of list.querySelectorAll("button")) b.disabled = !!pending;
    }
  }
  async function load() {
    render(await api("accounts"));
  }
  function check() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const loginId = pending;
      if (!loginId) return;
      try {
        const { state } = await api("loginStatus", { loginId });
        if (pending !== loginId) return;
        if (state === "waiting") return check();
        reset();
        if (
          state === "done" &&
          document.body.classList.contains("needsLogin")
        ) {
          location.reload();
          return;
        }
        status.textContent =
          state === "done"
            ? "登录成功，已刷新当前账号"
            : "登录未完成，请重新授权。";
        await load();
        refreshProfile();
        refreshUsage();
      } catch (e) {
        if (pending === loginId || !pending) {
          if (pending) check();
          status.textContent = e.message;
        }
      }
    }, 2000);
  }
  async function cancel() {
    if (pending) await api("cancelLogin", { loginId: pending });
    reset();
  }
  start.onclick = () =>
    run(async () => {
      if (pending) {
        await cancel();
        await load();
        return;
      }
      const d = await api("deviceLogin");
      pending = d.loginId;
      $("#deviceLink").href = d.url;
      $("#deviceCode").textContent = d.code;
      $("#deviceSteps").hidden = false;
      start.textContent = "取消登录";
      status.textContent = "等待授权，完成后会自动切换。";
      check();
    });
  refresh.onclick = () => run(load);
  close.onclick = () =>
    run(async () => {
      await cancel();
      panel.close();
      list.replaceChildren();
    });
  panel.oncancel = (e) => {
    e.preventDefault();
    close.click();
  };
  $("#accounts").onclick = () => {
    panel.showModal();
    run(load);
  };
})();
