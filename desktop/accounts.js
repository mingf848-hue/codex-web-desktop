(() => {
  const panel = $("#accountPanel"),
    status = $("#accountStatus"),
    list = $("#accountList"),
    start = $("#deviceLogin"),
    refresh = $("#accountRefresh"),
    close = $("#accountClose");
  let hasAccount = false,
    pending,
    timer,
    working = false;
  function reset() {
    clearTimeout(timer);
    pending = null;
    $("#deviceSteps").hidden = true;
    $("#deviceCode").textContent = "";
    $("#deviceLink").removeAttribute("href");
    $("#accountCallback").value = "";
    $("#addSteps").hidden = true;
    start.textContent = "添加账号";
  }
  function render({ choices, waiting }) {
    hasAccount = choices.some((c) => c.active);
    list.replaceChildren();
    if (!pending)
      start.textContent = choices.length ? "添加账号" : "登录 Codex";
    for (const c of choices) {
      if (c.active) list.append(el("div", "当前账号 · " + c.label));
      else
        list.append(
          btn("切换到 " + c.label, () =>
            run(async () => {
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
        const adding = !$("#addSteps").hidden;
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
            ? adding
              ? "授权完成，请在列表中选择账号"
              : "登录成功，已刷新当前账号"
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
      const d = await api(hasAccount ? "addAccount" : "deviceLogin");
      pending = d.loginId;
      $("#deviceLink").href = d.url;
      $("#deviceCode").textContent = d.code || "";
      $("#deviceHint").hidden = !!d.adding;
      $("#deviceCode").hidden = !!d.adding;
      $("#addSteps").hidden = !d.adding;
      $("#deviceSteps").hidden = false;
      start.textContent = "取消登录";
      status.textContent = d.adding
        ? "添加后可点击账号切换，当前账号将保留。"
        : "等待授权，完成后会自动切换。";
      check();
    });
  $("#finishAccount").onclick = () =>
    run(async () => {
      const callback = $("#accountCallback").value.trim();
      $("#accountCallback").value = "";
      const loginId = pending;
      await api("finishAccount", { loginId, callback });
      if (loginId === pending) status.textContent = "正在确认授权…";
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
