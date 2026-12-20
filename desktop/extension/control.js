import { validate } from "./actions.mjs";
const $ = (s) => document.getElementById(s);
let ws,
  target,
  cancel,
  frame,
  server,
  busy = false;
const status = (text) => ($("status").textContent = text);
chrome.storage.local.get("site").then((x) => ($("site").value = x.site || ""));
function eligible(t) {
  if (t.incognito || t.pendingUrl || !/^https?:\/\//.test(t.url)) return false;
  const u = new URL(t.url);
  return (
    u.origin !== server &&
    !u.username &&
    !u.password &&
    !["chromewebstore.google.com", "microsoftedge.microsoft.com"].includes(
      u.hostname,
    )
  );
}
function stop() {
  cancel?.();
  frame = null;
  ws?.close();
  ws = null;
  if (target) chrome.debugger.detach(target).catch(() => {});
  chrome.action.setBadgeText({ text: "" });
  $("form").hidden = false;
  $("online").hidden = true;
  status("已断开");
}
$("stop").onclick = stop;
window.addEventListener("pagehide", stop);
$("form").onsubmit = (e) => {
  e.preventDefault();
  if (busy) return status("请稍候再连接");
  const u = new URL($("site").value);
  if (
    u.username ||
    u.password ||
    !(
      u.protocol === "https:" ||
      (u.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(u.hostname))
    )
  )
    return status("请使用 HTTPS 服务器");
  server = u.origin;
  chrome.storage.local.set({ site: server });
  const code = $("code").value.trim();
  $("code").value = "";
  const s = (ws = new WebSocket(
    server.replace(/^http/, "ws") + "/desktop/device",
  ));
  $("form").hidden = true;
  $("online").hidden = false;
  status("正在配对…");
  s.onopen = () => s.send(JSON.stringify({ code }));
  s.onclose = (e) => {
    if (s === ws) {
      stop();
      status(e.code === 4001 ? "配对码无效或过期" : "连接已关闭，请重新配对");
    }
  };
  s.onmessage = async (e) => {
    if (s !== ws) return;
    const { ready, name, id, cmd } = JSON.parse(e.data);
    if (ready) {
      status("● 控制中 · " + name + "\n" + server);
      chrome.action.setBadgeText({ text: "ON" });
      return;
    }
    if (busy) return;
    busy = true;
    try {
      const result = await execute(validate(cmd), s);
      if (s === ws) s.send(JSON.stringify({ id, result }));
    } catch (err) {
      if (s === ws) s.send(JSON.stringify({ id, error: err.message }));
    } finally {
      busy = false;
    }
  };
};
function approve(cmd, t, session) {
  if (session !== ws) throw Error("已断开");
  $("details").textContent = [
    t?.title,
    t?.url,
    JSON.stringify({ ...cmd, frame: undefined }, null, 2),
  ]
    .filter(Boolean)
    .join("\n");
  $("review").hidden = false;
  $("preview").hidden = !cmd.frame;
  if (cmd.frame) {
    const preview = $("preview");
    preview.src = "data:image/jpeg;base64," + frame.image;
    $("point").hidden = cmd.x === undefined;
    if (cmd.x !== undefined) {
      $("point").style.left = (100 * cmd.x) / frame.width + "%";
      $("point").style.top = (100 * cmd.y) / frame.height + "%";
    }
  } else $("point").hidden = true;
  chrome.windows
    .getCurrent()
    .then((w) => chrome.windows.update(w.id, { focused: true }));
  return new Promise((resolve, reject) => {
    const done = (ok) => {
      $("review").hidden = true;
      $("details").textContent = "";
      $("preview").removeAttribute("src");
      cancel = null;
      if (ok) resolve();
      else reject(Error("本机已拒绝"));
    };
    cancel = () => done(false);
    $("allow").onclick = () => done(true);
    $("deny").onclick = cancel;
  });
}
// Only this fixed inspection function runs in a fresh isolated world.
function inspect() {
  const controls = [];
  for (const el of document.querySelectorAll(
    'a,button,input,textarea,select,[role="button"],[contenteditable]',
  )) {
    const r = el.getBoundingClientRect(),
      x = Math.floor(r.x + r.width / 2),
      y = Math.floor(r.y + r.height / 2);
    if (
      !r.width ||
      !r.height ||
      x < 0 ||
      y < 0 ||
      x >= innerWidth ||
      y >= innerHeight ||
      !el.contains(document.elementFromPoint(x, y))
    )
      continue;
    controls.push({
      x,
      y,
      role: el.getAttribute("role") || el.type || el.localName,
      label: (
        el.getAttribute("aria-label") ||
        el.placeholder ||
        el.innerText ||
        ""
      )
        .trim()
        .slice(0, 96),
    });
    if (controls.length >= 150) break;
  }
  return {
    width: innerWidth,
    height: innerHeight,
    scrollX,
    scrollY,
    controls,
    password: !!document.querySelector("input[type=password]:focus"),
  };
}
async function execute(c, session) {
  const a = c.action;
  const check = () => {
    if (ws !== session || ws.readyState !== 1) throw Error("连接失效");
  };
  $("last").textContent = "最近操作 · " + a + " " + (c.tab || "");
  if (a === "tabs")
    return (await chrome.tabs.query({}))
      .filter(eligible)
      .map((t) => ({
        tab: t.id,
        title: t.title,
        origin: new URL(t.url).origin,
        active: t.active,
      }));
  if (a === "open") {
    frame = null;
    if (!eligible({ url: c.url })) throw Error("目标不可用");
    await approve(c, null, session);
    check();
    return { tab: (await chrome.tabs.create({ url: c.url })).id };
  }
  const t = await chrome.tabs.get(c.tab);
  if (!eligible(t)) throw Error("目标不可用");
  if (
    c.frame &&
    (!frame ||
      frame.id !== c.frame ||
      frame.tab !== c.tab ||
      frame.url !== t.url ||
      Date.now() - frame.captured > 120000)
  )
    throw Error("截图失效");
  if (!["snapshot", "switch", "move", "scroll"].includes(a))
    await approve(c, t, session);
  const current = await chrome.tabs.get(c.tab);
  check();
  if (!eligible(current) || current.url !== t.url) throw Error("页面已变化");
  const prev = frame;
  frame = null;
  if (a === "switch") {
    await chrome.tabs.update(t.id, { active: true });
    check();
    await chrome.windows.update(t.windowId, { focused: true });
    return true;
  }
  if (a === "navigate") {
    if (!eligible({ url: c.url })) throw Error("目标不可用");
    await chrome.tabs.update(t.id, { url: c.url });
    return true;
  }
  if (["back", "forward", "close", "reload"].includes(a)) {
    await chrome.tabs[
      {
        back: "goBack",
        forward: "goForward",
        close: "remove",
        reload: "reload",
      }[a]
    ](t.id);
    return true;
  }
  const dest = { tabId: t.id };
  await chrome.debugger.attach(dest, "1.3");
  target = dest;
  const run = (method, params = {}) => {
    check();
    return chrome.debugger.sendCommand(dest, method, params);
  };
  try {
    const {
      frameTree: { frame: page },
    } = await run("Page.getFrameTree");
    if (page.url.split("#")[0] !== t.url.split("#")[0])
      throw Error("页面已变化");
    const { executionContextId } = await run("Page.createIsolatedWorld", {
      frameId: page.id,
      worldName: "codex-web-inspect",
    });
    const {
      result: { value: info },
    } = await run("Runtime.evaluate", {
      expression: "(" + inspect.toString() + ")()",
      contextId: executionContextId,
      returnByValue: true,
    });
    const { width, height, scrollX, scrollY } = info;
    const stamp = JSON.stringify([
      page.loaderId,
      width,
      height,
      scrollX,
      scrollY,
    ]);
    if (a === "snapshot") {
      const { data } = await run("Page.captureScreenshot", {
        format: "jpeg",
        quality: 72,
        captureBeyondViewport: false,
      });
      const img = await createImageBitmap(
        await (await fetch("data:image/jpeg;base64," + data)).blob(),
      );
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(img, 0, 0, width, height);
      img.close();
      const image = canvas.toDataURL("image/jpeg", 0.82).split(",")[1];
      if (image.length > 7500000) throw Error("截图过大");
      check();
      frame = {
        captured: Date.now(),
        id: crypto.randomUUID(),
        tab: t.id,
        url: t.url,
        stamp,
        image,
        width,
        height,
      };
      return { ...info, frame: frame.id, image };
    }
    if (!prev || prev.stamp !== stamp) throw Error("请重新截图");
    if (info.password) throw Error("请在本机完成密码输入");
    if (a === "type") await run("Input.insertText", { text: c.text });
    else if (a === "key") {
      const key = c.key === "Space" ? " " : c.key;
      for (const type of ["keyDown", "keyUp"])
        await run("Input.dispatchKeyEvent", {
          type,
          key,
          code: c.key,
          windowsVirtualKeyCode: {
            Enter: 13,
            Tab: 9,
            Escape: 27,
            Backspace: 8,
            Delete: 46,
            Space: 32,
            ArrowDown: 40,
            ArrowUp: 38,
            ArrowLeft: 37,
            ArrowRight: 39,
            Home: 36,
            End: 35,
            PageDown: 34,
            PageUp: 33,
          }[c.key],
        });
    } else {
      const { x, y, toX, toY } = c;
      if (x >= width || y >= height || toX >= width || toY >= height)
        throw Error("坐标超出截图");
      const mouse = (type, params = {}) =>
        run("Input.dispatchMouseEvent", { type, x, y, ...params });
      if (a === "scroll")
        await mouse("mouseWheel", { deltaX: 0, deltaY: c.dy });
      else {
        await mouse("mouseMoved");
        if (a !== "move") {
          await mouse("mousePressed", { button: "left", clickCount: 1 });
          if (a === "drag")
            for (let i = 1; i <= 12; i++)
              await mouse("mouseMoved", {
                buttons: 1,
                button: "left",
                x: x + ((toX - x) * i) / 12,
                y: y + ((toY - y) * i) / 12,
              });
          await mouse("mouseReleased", {
            button: "left",
            clickCount: 1,
            x: toX ?? x,
            y: toY ?? y,
          });
        }
      }
    }
    return true;
  } finally {
    await chrome.debugger.detach(dest).catch(() => {});
    target = null;
  }
}
