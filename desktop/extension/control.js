import { validate } from "./actions.mjs";
const $ = (s) => document.getElementById(s);
let ws,
  target,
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
// Keep one attachment across a short burst so Chrome's infobar stays stable.
let idle,
  detaching = Promise.resolve();
function release() {
  clearTimeout(idle);
  const old = target;
  target = null;
  if (old) detaching = chrome.debugger.detach(old).catch(() => {});
  return detaching;
}
chrome.debugger.onDetach.addListener((source) => {
  if (target?.tabId === source.tabId) {
    target = null;
    frame = null;
    clearTimeout(idle);
  }
});
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (target?.tabId === id && change.url && !eligible(tab)) {
    frame = null;
    release();
  }
});
function stop() {
  frame = null;
  ws?.close();
  ws = null;
  release();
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
      status("● 自动控制中 · " + name + "\n" + server);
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
// Page inspection and editor identity checks run in an isolated world.
function inspect(listControls) {
  const controls = [];
  if (listControls) {
    globalThis.visibleEditors = new WeakSet();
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
      const editable =
        !el.disabled &&
        !el.readOnly &&
        (el.matches(
          "textarea,input[type=search],input[type=text],input:not([type])",
        ) ||
          el.isContentEditable);
      if (editable) globalThis.visibleEditors.add(el);
      controls.push({
        x,
        y,
        editable: editable || undefined,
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
// Only combine text entry on the same visible editor. Never send typed text
// to a replacement control, an iframe, or a password field.
function editorAt(x, y, focused) {
  const el = focused ? document.activeElement : document.elementFromPoint(x, y);
  const editor = el?.closest("textarea,input,[contenteditable]");
  if (
    !editor ||
    !globalThis.visibleEditors?.has(editor) ||
    editor.disabled ||
    editor.readOnly ||
    !(
      editor.isContentEditable ||
      editor.localName === "textarea" ||
      (editor.localName === "input" && ["search", "text"].includes(editor.type))
    )
  )
    return false;
  if (!focused) {
    globalThis.pendingEditor = editor;
    return true;
  }
  return (
    document.activeElement === editor && globalThis.pendingEditor === editor
  );
}
async function execute(c, session) {
  const a = c.action;
  const check = () => {
    if (ws !== session || ws.readyState !== 1) throw Error("连接失效");
  };
  $("last").textContent = "最近操作 · " + a + " " + (c.tab || "");
  if (a === "tabs")
    return (await chrome.tabs.query({})).filter(eligible).map((t) => ({
      tab: t.id,
      title: t.title,
      origin: new URL(t.url).origin,
      active: t.active,
    }));
  if (a === "open") {
    frame = null;
    if (!eligible({ url: c.url })) throw Error("目标不可用");
    check();
    await release();
    check();
    return {
      tab: (await chrome.tabs.create({ url: c.url })).id,
      hint: "优先用 snapshot 加 light:true 获取可见控件，确需图片时再用完整截图。",
    };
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
  if (
    target?.tabId !== t.id ||
    ["close", "navigate", "reload", "back", "forward"].includes(a)
  )
    await release();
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
  clearTimeout(idle);
  const fresh = !target;
  const dest = target || { tabId: t.id };
  if (fresh) {
    await chrome.debugger.attach(dest, "1.3");
    target = dest;
  }
  const run = (method, params = {}) => {
    check();
    if (target !== dest) throw Error("调试连接已断开");
    return chrome.debugger.sendCommand(dest, method, params);
  };
  try {
    // Chrome's debugger infobar can resize the viewport during attachment.
    // Let it settle before sampling or checking CSS coordinates.
    if (fresh) await new Promise((resolve) => setTimeout(resolve, 400));
    const {
      frameTree: { frame: page },
    } = await run("Page.getFrameTree");
    if (page.url.split("#")[0] !== t.url.split("#")[0])
      throw Error("页面已变化");
    const reuse = prev && prev.dest === dest && prev.loader === page.loaderId;
    if (c.input !== undefined && !reuse)
      throw Error("输入框已过期，请重新截图");
    const { executionContextId } = reuse
      ? prev
      : await run("Page.createIsolatedWorld", {
          frameId: page.id,
          worldName: "codex-web-inspect",
        });
    const {
      result: { value: info },
    } = await run("Runtime.evaluate", {
      expression: "(" + inspect.toString() + ")(" + (a === "snapshot") + ")",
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
      let image;
      if (!c.light) {
        const { data } = await run("Page.captureScreenshot", {
          format: "jpeg",
          quality: 72,
          captureBeyondViewport: false,
        });
        const img = await createImageBitmap(
          await (await fetch("data:image/jpeg;base64," + data)).blob(),
        );
        if (img.width === width && img.height === height) {
          image = data;
        } else {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          canvas.getContext("2d").drawImage(img, 0, 0, width, height);
          image = canvas.toDataURL("image/jpeg", 0.82).split(",")[1];
        }
        img.close();
      }
      if (image?.length > 7500000) throw Error("截图过大");
      check();
      frame = {
        captured: Date.now(),
        id: "fast-" + crypto.randomUUID(),
        editors: info.controls.filter((el) => el.editable),
        dest,
        loader: page.loaderId,
        executionContextId,
        tab: t.id,
        url: t.url,
        stamp,
      };
      return {
        ...info,
        frame: frame.id,
        image,
        hint: '可用 snapshot 加 light:true 仅取控件。对 editable 控件用 click 加 input:"文本" 合并输入，明确需要回车时再加 enter:true。',
      };
    }
    if (!prev || prev.stamp !== stamp)
      throw Error("页面加载、窗口尺寸或滚动位置已变，未执行操作，请重新截图");
    if (info.password) throw Error("请在本机完成密码输入");
    async function press(code) {
      const key = code === "Space" ? " " : code;
      for (const type of ["keyDown", "keyUp"])
        await run("Input.dispatchKeyEvent", {
          type,
          key,
          code,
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
          }[code],
        });
    }
    if (a === "type") await run("Input.insertText", { text: c.text });
    else if (a === "key") await press(c.key);
    else {
      const { x, y, toX, toY } = c;
      async function checkEditor(focused) {
        const { result } = await run("Runtime.evaluate", {
          expression:
            "(" +
            editorAt.toString() +
            ")(" +
            x +
            "," +
            y +
            "," +
            focused +
            ")",
          contextId: executionContextId,
          returnByValue: true,
        });
        if (result.value !== true) throw Error("输入框已变化，请重新检查页面");
      }
      if (x >= width || y >= height || toX >= width || toY >= height)
        throw Error("坐标超出截图");
      const mouse = (type, params = {}) =>
        run("Input.dispatchMouseEvent", { type, x, y, ...params });
      if (a === "scroll") {
        // Each wheel event is acknowledged by Chrome. Ease out over a few
        // frames without extra server round trips or losing fractional steps.
        const steps = Math.min(6, Math.max(1, Math.ceil(Math.abs(c.dy) / 90)));
        let sent = 0;
        for (let i = 1; i <= steps; i++) {
          const pos = Math.round(c.dy * (1 - (1 - i / steps) ** 2));
          await mouse("mouseWheel", { deltaX: 0, deltaY: pos - sent });
          sent = pos;
        }
      } else {
        await mouse("mouseMoved");
        if (c.input !== undefined) {
          if (!prev.editors.some((el) => el.x === x && el.y === y))
            throw Error("目标不是可编辑控件");
          await checkEditor(false);
        }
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
          if (c.input !== undefined) {
            await checkEditor(true);
            await run("Input.insertText", { text: c.input });
            if (c.enter) {
              await checkEditor(true);
              await press("Enter");
            }
          }
        }
      }
    }
    return true;
  } finally {
    if (target === dest) {
      if (session !== ws) await release();
      else idle = setTimeout(release, 30000);
    }
  }
}
