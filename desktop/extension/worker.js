import { validate } from "./actions.mjs";
chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL("control.html");
  const found = (await chrome.tabs.query({})).find((t) => t.url === url);
  if (found) return chrome.windows.update(found.windowId, { focused: true });
  await chrome.windows.create({ url, type: "popup", width: 440, height: 670 });
});

let ws,
  target,
  frame,
  server,
  busy = false;
// The panel is a view of the paired session. Closing a view only unsubscribes it.
const panels = new Set();
let keepAlive,
  message = "未连接",
  last = "";
chrome.action.setBadgeText({ text: "" });
function notify() {
  for (const port of panels) {
    try {
      port.postMessage({ connected: !!ws, message, last });
    } catch {
      panels.delete(port);
    }
  }
}
function status(text) {
  message = text;
  notify();
}
chrome.runtime.onConnect.addListener((port) => {
  if (
    port.name !== "control" ||
    port.sender?.url !== chrome.runtime.getURL("control.html")
  ) {
    port.disconnect();
    return;
  }
  panels.add(port);
  port.onDisconnect.addListener(() => panels.delete(port));
  port.onMessage.addListener((request) => {
    if (request.action === "stop") stop();
    if (request.action === "pair" && !ws) {
      try {
        connect(request.site, request.code);
      } catch {
        stop("请检查服务器地址");
      }
    }
  });
  notify();
});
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
  clearProbe(false);
  clearTimeout(idle);
  const old = target;
  target = null;
  if (old) detaching = chrome.debugger.detach(old).catch(() => {});
  return detaching;
}
chrome.debugger.onDetach.addListener((source) => {
  if (target?.tabId === source.tabId) {
    clearProbe(false);
    target = null;
    frame = null;
    clearTimeout(idle);
  }
});
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  // SPA history updates can also report loading. CDP identifies document changes.
  if (
    probe?.dest.tabId === id &&
    (!tab.active ||
      tab.pendingUrl ||
      (change.url &&
        (!eligible(tab) ||
          new URL(change.url).origin !== probe.options.origin)))
  )
    clearProbe();
  if (
    target?.tabId === id &&
    change.url &&
    !eligible({ url: change.url, incognito: tab.incognito })
  ) {
    frame = null;
    release();
  }
});
function stop(reason = "已断开") {
  clearInterval(keepAlive);
  last = "";
  frame = null;
  ws?.close();
  ws = null;
  release();
  chrome.action.setBadgeText({ text: "" });
  status(reason);
}
function connect(site, code) {
  if (busy) return status("请稍候再连接");
  const u = new URL(site);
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
  const s = (ws = new WebSocket(
    server.replace(/^http/, "ws") + "/desktop/device",
  ));
  status("正在配对…");
  s.onopen = () => {
    if (s !== ws) return;
    s.send(JSON.stringify({ code, flow: true }));
    code = "";
  };
  s.onclose = (e) => {
    if (s === ws) {
      stop(e.code === 4001 ? "配对码无效或过期" : "连接已关闭，请重新配对");
    }
  };
  s.onmessage = async (e) => {
    if (s !== ws) return;
    const { ready, name, id, cmd } = JSON.parse(e.data);
    if (ready) {
      // WebSocket activity keeps the extension worker alive in Chrome 116+.
      clearInterval(keepAlive);
      keepAlive = setInterval(() => {
        if (ws === s && s.readyState === WebSocket.OPEN)
          s.send(JSON.stringify({ keepAlive: true }));
      }, 20000);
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
}
// Page inspection and editor identity checks run in an isolated world.
function inspect(listControls) {
  const controls = [];
  if (listControls) {
    globalThis.visibleEditors = new WeakSet();
    globalThis.visibleControls = new Map();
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
      globalThis.visibleControls.set(x + "," + y, el);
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
    truncated: controls.length >= 150,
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
// Run a bounded sequence in the browser. Only observations may be retried.
// Re-resolve every target from the visible page and stop at origin changes.
async function flow(c, session) {
  const origin = c.origin || new URL(c.url).origin;
  let tab = c.tab,
    completed = 0,
    phase = "等待目标";
  if (!tab) ({ tab } = await execute({ action: "open", url: c.url }, session));
  const deadline = Date.now() + 18000;
  try {
    for (const step of c.steps) {
      const end = Math.min(deadline, Date.now() + 4000);
      phase = "等待目标";
      let hit, info;
      while (!hit) {
        if (session !== ws) throw Error("连接已断开");
        if (Date.now() >= end) throw Error("等待控件超时");
        const t = await chrome.tabs.get(tab);
        if (!t.active) throw Error("当前标签页已切换");
        const current = t.pendingUrl || t.url;
        if (
          current &&
          current !== "about:blank" &&
          new URL(current).origin !== origin
        )
          throw Error("网站来源已改变");
        if (!t.pendingUrl && eligible(t)) {
          try {
            info = await execute(
              { action: "snapshot", tab, light: true },
              session,
              origin,
            );
          } catch (e) {
            if (
              !/页面已变化|Cannot find context|Cannot find frame|context was destroyed|目标不可用/.test(
                e.message,
              )
            )
              throw e;
            info = null;
          }
          if (info) {
            if (info.truncated) throw Error("可见控件过多，请分步操作");
            const matches = info.controls.filter(
              (el) =>
                el.label === step.label.trim() &&
                (step.action !== "input" || el.editable),
            );
            if (matches.length > 1) throw Error("同名控件不唯一");
            hit = matches[0];
          }
        }
        if (!hit) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (step.action !== "wait") {
        phase = "操作结果需核对";
        const click = {
          action: "click",
          tab,
          frame: info.frame,
          x: hit.x,
          y: hit.y,
        };
        if (step.action === "input")
          Object.assign(click, { input: step.text, enter: step.enter });
        await execute(validate(click), session, origin);
      }
      completed++;
      if (step.action === "wait" && completed === c.steps.length)
        return { tab, completed, ...info };
    }
    return { tab, completed };
  } catch (e) {
    throw Error(
      "标签页 " +
        tab +
        " 已完成 " +
        completed +
        " 步，第 " +
        (completed + 1) +
        " 步停止（" +
        phase +
        "），" +
        e.message +
        "。请检查现状，不要重放整组操作。",
    );
  }
}

async function settleViewport(run) {
  // Wait for Chrome's debugger bar to finish resizing, not a fixed sleep.
  const until = performance.now() + 450;
  let previous,
    stable = 0;
  do {
    const { cssLayoutViewport: v } = await run("Page.getLayoutMetrics");
    const size = v.clientWidth + "x" + v.clientHeight;
    stable = size === previous ? stable + 1 : 0;
    if (stable >= 3) return;
    previous = size;
    await new Promise((resolve) => setTimeout(resolve, 35));
  } while (performance.now() < until);
  throw Error("窗口尺寸尚未稳定，请重新截图");
}

async function execute(c, session, expectedOrigin) {
  if (c.action === "flow") return flow(c, session);

  const a = c.action;
  const check = () => {
    if (ws !== session || ws.readyState !== 1) throw Error("连接失效");
  };
  last = "最近操作 · " + a + " " + (c.tab || "");
  notify();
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
  if (expectedOrigin && (!t.active || new URL(t.url).origin !== expectedOrigin))
    throw Error("操作目标已改变");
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
  if (
    (expectedOrigin && !current.active) ||
    !eligible(current) ||
    current.url !== t.url
  )
    throw Error("页面已变化");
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
    if (fresh) await settleViewport(run);
    const {
      frameTree: { frame: page },
    } = await run("Page.getFrameTree");
    if (page.url.split("#")[0] !== t.url.split("#")[0])
      throw Error("页面已变化");
    if (c.diagnose) return await diagnose(c.diagnose, current, page, dest, run);
    const reuse = prev && prev.dest === dest && prev.loader === page.loaderId;
    if (c.input !== undefined && !reuse)
      throw Error("输入框已过期，请重新截图");
    const { executionContextId } = reuse
      ? prev
      : await run("Page.createIsolatedWorld", {
          frameId: page.id,
          worldName: "codex-web-inspect",
        });
    if (a === "snapshot" && c.structure) {
      if (!current.active) throw Error("请选择活动标签页");
      if (c.table && new URL(current.url).origin !== c.origin)
        throw Error("表格来源不符");
      if (c.element && new URL(current.url).origin !== c.element.origin)
        throw Error("元素来源不符");
      const { result, exceptionDetails } =
        c.table || c.element
          ? {
              result: await nodeReport(
                run,
                executionContextId,
                c.element
                  ? {
                      ...c.structure,
                      element: { ownership: c.element.ownership === true },
                    }
                  : {
                      selector: c.structure.selector,
                      table: true,
                    },
              ),
            }
          : await run("Runtime.evaluate", {
              expression:
                "(" +
                structureTree.toString() +
                ")(" +
                JSON.stringify(c.structure) +
                ")",
              contextId: executionContextId,
              returnByValue: true,
            });
      if (exceptionDetails || !result.value) throw Error("结构查询失败");
      const now = await chrome.tabs.get(t.id);
      const tree = await run("Page.getFrameTree");
      if (
        !now.active ||
        now.pendingUrl ||
        now.url !== t.url ||
        tree.frameTree.frame.loaderId !== page.loaderId
      )
        throw Error("页面已变化");
      if (result.value.error) throw Error(result.value.error);
      return { structure: result.value };
    }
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
          const canvas = new OffscreenCanvas(width, height);
          canvas.getContext("2d").drawImage(img, 0, 0, width, height);
          const blob = await canvas.convertToBlob({
            type: "image/jpeg",
            quality: 0.82,
          });
          image = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(",")[1]);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          });
        }
        img.close();
      }
      if (image?.length > 7500000) throw Error("截图过大");
      check();
      if (expectedOrigin) {
        const current = await chrome.tabs.get(t.id);
        const tree = await run("Page.getFrameTree");
        if (
          !current.active ||
          current.pendingUrl ||
          current.url !== t.url ||
          tree.frameTree.frame.loaderId !== page.loaderId
        )
          throw Error("页面已变化");
      }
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
          ...(code === "Enter" && type === "keyDown" ? { text: "\r" } : {}),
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
        if (expectedOrigin) {
          const { result } = await run("Runtime.evaluate", {
            expression:
              "globalThis.visibleControls?.get('" +
              x +
              "," +
              y +
              "')?.contains(document.elementFromPoint(" +
              x +
              "," +
              y +
              "))",
            contextId: executionContextId,
            returnByValue: true,
          });
          if (result.value !== true) throw Error("目标控件已移动或被替换");
        }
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

function structureTree({
  selector = "body",
  x,
  y,
  depth = 2,
  table = false,
  element,
}) {
  const contexts = new Map([[document, { x: 0, y: 0, sx: 1, sy: 1 }]]);
  function enter(el) {
    const frame = el.localName === "iframe";
    const inner = frame ? el.contentDocument : el.shadowRoot;
    if (!inner) return null;
    if (!contexts.has(inner)) {
      const base = contexts.get(el.getRootNode());
      let next = { ...base, host: el };
      if (frame) {
        const box = el.getBoundingClientRect();
        const sx = (base.sx * box.width) / (el.offsetWidth || 1);
        const sy = (base.sy * box.height) / (el.offsetHeight || 1);
        next = {
          host: el,
          sx,
          sy,
          x: base.x + box.left * base.sx + el.clientLeft * sx,
          y: base.y + box.top * base.sy + el.clientTop * sy,
        };
      }
      contexts.set(inner, next);
    }
    return inner;
  }
  let root,
    scope = document;
  if (x !== undefined) {
    root = document.elementFromPoint(x, y);
    for (let i = 0; root && i < 12; i++) {
      const inner = enter(root);
      if (!inner) break;
      const c = contexts.get(inner);
      const hit = inner.elementFromPoint((x - c.x) / c.sx, (y - c.y) / c.sy);
      if (!hit || hit.getRootNode() !== inner) break;
      root = hit;
    }
  } else {
    const parts = selector.split(">>>");
    if (parts.length > 13) return { error: "嵌套层数过多" };
    for (const part of parts) {
      if (root) {
        if (
          !root.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true,
          })
        )
          return { error: "未找到可见元素" };
        scope = enter(root);
        if (!scope) return { error: "无法进入该容器" };
      }
      let matches;
      try {
        matches = scope.querySelectorAll(part.trim());
      } catch {
        return { error: "选择器无效" };
      }
      if (matches.length !== 1)
        return {
          error: matches.length ? "选择器匹配多个节点" : "未找到可见元素",
        };
      root = matches[0];
    }
  }
  if (table) return ["table", "tr"].includes(root.localName) ? root : null;
  function parentOf(el) {
    return el.parentElement || contexts.get(el.getRootNode()).host;
  }
  let remaining = 80,
    scanned = 0,
    truncated = false;
  const paths = new WeakMap();
  function path(el) {
    if (paths.has(el)) return paths.get(el);
    const parts = [];
    for (let n = el; n; n = n.parentElement) {
      if (parts.length >= 48) return {};
      let i = 1;
      for (let p = n.previousElementSibling; p; p = p.previousElementSibling)
        if (++i > 5000) return {};
      parts.unshift(i);
    }
    const scope = el.getRootNode();
    const host = contexts.get(scope).host;
    const outer = host && path(host).selector;
    if (host && !outer) return {};
    const css =
      (outer ? outer + " >>> " : "") +
      parts.map((i) => ":nth-child(" + i + ")").join(">");
    const value = {
      selector: css.length <= 1024 ? css : undefined,
      xpath: parts.map((i) => "/*[" + i + "]").join(""),
    };
    paths.set(el, value);
    return value;
  }
  if (element) {
    const unknown = "unknown";
    if (!root || !root.isConnected) return null;
    const tags =
      "html body main section article aside header footer nav div span p label fieldset legend form input textarea select option optgroup datalist button a area img svg path use g i b strong small h1 h2 h3 h4 h5 h6 video audio canvas iframe dialog details summary ul ol li dl dd dt menu table caption thead tbody tfoot tr th td slot progress meter output".split(
        " ",
      );
    const roles =
      "alert alertdialog application article banner button cell checkbox columnheader combobox dialog document feed form grid gridcell group heading img link list listbox listitem main menu menubar menuitem menuitemcheckbox menuitemradio navigation none option presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status switch tab table tablist tabpanel textbox toolbar tooltip tree treegrid treeitem".split(
        " ",
      );
    const controls =
      "button checkbox combobox gridcell link listbox menuitem menuitemcheckbox menuitemradio option radio searchbox slider spinbutton switch tab textbox treeitem".split(
        " ",
      );
    const chain = [],
      levels = [];
    let node = root;
    while (node && chain.length < 24) {
      chain.push(node);
      const slot = node.assignedSlot;
      if (slot && !contexts.has(slot.getRootNode()))
        enter(slot.getRootNode().host);
      node = slot || parentOf(node);
    }
    const truncated = !!node;
    function bounds(n) {
      const c = contexts.get(n.getRootNode()),
        r = n.getBoundingClientRect();
      return {
        x: c.x + r.x * c.sx,
        y: c.y + r.y * c.sy,
        width: r.width * c.sx,
        height: r.height * c.sy,
      };
    }
    const box = bounds(root);
    const px = x ?? box.x + box.width / 2,
      py = y ?? box.y + box.height / 2;
    const visible = (n) =>
      n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      n.getClientRects().length > 0;
    if (!visible(root) || !box.width || !box.height) return null;
    function hitTest() {
      if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight)
        return "outside";
      let scope = root.getRootNode(),
        expected = root;
      while (scope) {
        const c = contexts.get(scope);
        if (!c || !c.sx || !c.sy) return unknown;
        const hit = scope.elementFromPoint(
          (px - c.x) / c.sx,
          (py - c.y) / c.sy,
        );
        if (!hit) return unknown;
        if (
          hit !== expected &&
          !expected.contains(hit) &&
          hit.assignedSlot !== expected
        )
          return getComputedStyle(expected).pointerEvents === "none"
            ? "ignored"
            : "blocked";
        expected = c.host;
        scope = expected?.getRootNode();
      }
      return "hit";
    }
    let row = -1,
      tableIndex = -1;
    for (const [level, n] of chain.entries()) {
      const style = getComputedStyle(n);
      const tag = tags.includes(n.localName) ? n.localName : "other";
      const raw = (n.getAttribute("role") || "")
        .trim()
        .toLowerCase()
        .split(/\s+/);
      const role = raw.find((r) => roles.includes(r)) || unknown;
      const native =
        n.matches(
          "button,input,select,textarea,option,a[href],area[href],summary,label",
        ) || n.isContentEditable;
      const disabled =
        n.matches(":disabled") ||
        n.closest('[inert],[aria-disabled="true" i]') !== null;
      const scrollable = (axis) =>
        n === n.ownerDocument.scrollingElement
          ? !["clip", "hidden"].includes(style[axis])
          : ["auto", "scroll", "overlay"].includes(style[axis]);
      const item = {
        tag,
        role,
        visible: visible(n),
        disabled,
        pointerEvents: style.pointerEvents !== "none",
        control: native || controls.includes(role) || n.tabIndex >= 0,
        scrollX: scrollable("overflowX") && n.scrollWidth > n.clientWidth,
        scrollY: scrollable("overflowY") && n.scrollHeight > n.clientHeight,
      };
      const positional = path(n);
      item.selector = positional.selector || unknown;
      item.xpath = positional.xpath || unknown;
      if (tag === "iframe")
        item.boundary = n.contentDocument ? "iframe" : "inaccessible";
      else if (n.shadowRoot) item.boundary = "shadow";
      levels.push(item);
      if (
        element.ownership &&
        row === -1 &&
        tableIndex === -1 &&
        (tag === "tr" || role === "row" || n.hasAttribute("data-row-key"))
      )
        row = level;
      if (
        element.ownership &&
        tableIndex === -1 &&
        (tag === "table" || ["grid", "table", "treegrid"].includes(role))
      )
        tableIndex = level;
    }
    const info = { levels, truncated, rect: box, hit: hitTest() };
    if (element.ownership) {
      const key = row < 0 ? null : chain[row].getAttribute("data-row-key");
      info.ownership = {
        row: row < 0 ? unknown : row,
        table: tableIndex < 0 ? unknown : tableIndex,
        keyKind:
          row < 0
            ? unknown
            : key === null
              ? "missing"
              : /^\d+$/.test(key)
                ? key.length >= 16
                  ? "longDigits"
                  : "shortDigits"
                : "other",
      };
    }
    return [info, ...chain];
  }
  function describe(el) {
    const c = contexts.get(el.getRootNode());
    const r = el.getBoundingClientRect(),
      style = getComputedStyle(el);
    if (
      !r.width ||
      !r.height ||
      style.visibility !== "visible" ||
      !el.checkVisibility({ checkOpacity: true })
    )
      return null;
    const {
      display,
      position,
      overflow,
      flexDirection,
      alignItems,
      justifyContent,
    } = style;
    return {
      tag: el.localName.slice(0, 64),
      id: el.id.slice(0, 80),
      className: (el.getAttribute("class") || "").slice(0, 160),
      role: el.getAttribute("role")?.slice(0, 40),
      ...path(el),
      boundary:
        el.localName === "iframe"
          ? el.contentDocument
            ? "iframe"
            : "inaccessible"
          : el.shadowRoot
            ? "shadow"
            : undefined,
      rect: {
        x: c.x + r.x * c.sx,
        y: c.y + r.y * c.sy,
        width: r.width * c.sx,
        height: r.height * c.sy,
      },
      style: {
        display,
        position,
        overflow,
        flexDirection,
        alignItems,
        justifyContent,
      },
    };
  }
  function visit(el, level) {
    const node = describe(el);
    if (!node) return null;
    remaining--;
    const container = enter(el) || el;
    if (!level) {
      node.expandable = !!container.firstElementChild;
      return node;
    }
    node.children = [];
    for (const child of container.children) {
      if (!remaining || ++scanned > 500) {
        truncated = true;
        break;
      }
      const item = visit(child, level - 1);
      if (item) node.children.push(item);
    }
    return node;
  }
  const tree = root && visit(root, depth);
  if (!tree) return { error: "未找到可见元素" };
  const ancestors = [];
  let parent = parentOf(root);
  for (let i = 0; parent && i < 12; i++, parent = parentOf(parent)) {
    const item = describe(parent);
    if (item) ancestors.unshift(item);
  }
  return { tree, ancestors, truncated: truncated || !!parent };
}

// One short-lived schema check per paired browser. Only expected paths and
// type classifications survive the event callback, never the HAR or values.
let probe;
function clearProbe(disable = true) {
  const p = probe;
  probe = null;
  if (!p) return;
  clearTimeout(p.timer);
  if (disable && target === p.dest)
    return Promise.allSettled(
      ["Network.disable", "Page.disable"].map((method) =>
        chrome.debugger.sendCommand(p.dest, method),
      ),
    );
}
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  if (probe && windowId === probe.windowId && tabId !== probe.dest.tabId)
    clearProbe();
});

async function verifyProbe(p, run) {
  const [tab, tree] = await Promise.all([
    chrome.tabs.get(p.dest.tabId),
    run("Page.getFrameTree"),
  ]);
  const current = tree.frameTree.frame;
  if (
    probe !== p ||
    performance.now() >= p.deadline ||
    !tab.active ||
    tab.windowId !== p.windowId ||
    tab.pendingUrl ||
    !eligible(tab) ||
    current.id !== p.frame ||
    current.loaderId !== p.loader ||
    new URL(tab.url).origin !== p.options.origin ||
    new URL(current.url).origin !== p.options.origin
  ) {
    if (probe === p) await clearProbe();
    throw Error("诊断已失效");
  }
}
async function diagnose(options, tab, page, dest, run) {
  if (!tab.active || tab.pendingUrl) throw Error("请选择活动页");
  if (options.op === "start") {
    if (new URL(tab.url).origin !== options.origin) throw Error("诊断来源不符");
    await clearProbe();
    if (!page.loaderId || !page.id) throw Error("无法确认主文档");
    await run("Page.enable");
    await run("Network.enable", {
      maxPostDataSize: 65536,
      maxResourceBufferSize: 262144,
      maxTotalBufferSize: 1048576,
    });
    const p = (probe = {
      dest,
      windowId: tab.windowId,
      frame: page.id,
      loader: page.loaderId,
      deadline: performance.now() + 30000,
      options,
      id: crypto.randomUUID(),
      pending: new Map(),
      rows: [],
      overflow: false,
    });
    p.timer = setTimeout(() => {
      if (probe === p) clearProbe();
    }, 30000);
    await verifyProbe(p, run);
    return { id: p.id, expiresMs: 30000 };
  }
  const p = probe;
  if (!p || p.id !== options.id || p.dest !== dest) throw Error("诊断已失效");
  await verifyProbe(p, run);
  const out = {
    count: p.rows.length,
    pending: p.pending.size,
    overflow: p.overflow,
    rows: structuredClone(p.rows).map((row) => ({
      ...row,
      fields: Object.keys(p.options.fields).map(
        (key) => row.fields[key] ?? null,
      ),
    })),
  };
  if (options.op === "stop") await clearProbe();
  return out;
}

function classify(fields, group, source, valid = true) {
  const output = {};
  for (const [key, expected] of Object.entries(fields)) {
    if (!key.startsWith(group + ".")) continue;
    let value = source;
    if (valid)
      for (const part of key.split(".").slice(1)) {
        if (
          !value ||
          typeof value !== "object" ||
          value instanceof NumericKind ||
          !Object.hasOwn(value, part)
        ) {
          value = undefined;
          break;
        }
        value = value[part];
      }
    const actual = !valid
      ? "unavailable"
      : value === undefined
        ? "missing"
        : value === null
          ? "null"
          : Array.isArray(value)
            ? "array"
            : value instanceof NumericKind
              ? "number"
              : typeof value;
    output[key] = {
      expected,
      actual,
      match: valid ? expected === actual : null,
      ...(value instanceof NumericKind ? { numberKind: value.kind } : {}),
    };
  }
  return output;
}
// Classify the original JSON token before a rounded Number can look integral.
class NumericKind {
  constructor(value, raw) {
    this.kind = !Number.isFinite(value)
      ? "outOfRange"
      : !raw
        ? "unknown"
        : /[eE]/.test(raw)
          ? "exponent"
          : raw.includes(".")
            ? "decimal"
            : Number.isSafeInteger(value)
              ? "safeInteger"
              : "unsafeInteger";
  }
}
function jsonTypes(fields, group, text, meta) {
  meta.format = "unavailable";
  if (typeof text === "string" && text.length <= 65536) {
    try {
      const data = JSON.parse(text, (_, v, ctx) =>
        typeof v === "number" ? new NumericKind(v, ctx?.source) : v,
      );
      meta.format = "json";
      if (
        data &&
        typeof data === "object" &&
        !Array.isArray(data) &&
        !(data instanceof NumericKind)
      )
        meta.topLevelCount = Object.keys(data).length;
      return classify(fields, group, data);
    } catch (err) {
      if (err instanceof SyntaxError) meta.format = "nonJson";
    }
  }
  return classify(fields, group, null, false);
}
// Compare CDP's network string directly. URL.search drops a bare '?'.
function urlShape(request, url, base) {
  const raw = request.url;
  const fragment = request.urlFragment;
  const q = raw.indexOf("?");
  return {
    exact: raw === base,
    emptyQueryOnly: raw === base + "?",
    hasNonEmptyQuery: q >= 0 && q + 1 < raw.length,
    paramCount: url.searchParams.size,
    fragment:
      typeof fragment !== "string" || !fragment.startsWith("#")
        ? "unobserved"
        : fragment === "#"
          ? "empty"
          : "nonEmpty",
  };
}

chrome.debugger.onEvent.addListener(async (source, event, e) => {
  const p = probe;
  if (!p || source.tabId !== p.dest.tabId || source.sessionId) return;
  if (
    performance.now() >= p.deadline ||
    (event === "Page.frameNavigated" && !e.frame.parentId) ||
    (event === "Page.documentOpened" && e.frame.id === p.frame) ||
    (event === "Page.frameDetached" && e.frameId === p.frame) ||
    (event === "Page.navigatedWithinDocument" &&
      e.frameId === p.frame &&
      (e.navigationType !== "historyApi" ||
        new URL(e.url).origin !== p.options.origin)) ||
    (event === "Network.requestWillBeSent" &&
      e.frameId === p.frame &&
      e.type === "Document")
  ) {
    clearProbe();
    return;
  }
  if (!event.startsWith("Network.")) return;
  const { fields, origin, path } = p.options;
  const id = e.requestId;
  const item = p.pending.get(id);
  if (event === "Network.requestWillBeSent") {
    if (item) {
      item.row.state = "redirect";
      p.pending.delete(id);
    }
    if (
      e.redirectResponse ||
      e.frameId !== p.frame ||
      e.loaderId !== p.loader ||
      !["Fetch", "XHR"].includes(e.type)
    )
      return;
    const url = new URL(e.request.url);
    if (url.origin !== origin || url.pathname !== path) return;
    if (p.rows.length >= 10) {
      p.overflow = true;
      return;
    }
    const method = e.request.method;
    const body = { format: "empty" };
    const row = {
      urlShape: urlShape(e.request, url, origin + path),
      body,
      response: { format: "unavailable" },
      occurrence:
        1 + p.rows.filter((previous) => previous.method === method).length,
      state: "pending",
      method: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(method)
        ? method
        : "other",
      fields: {
        ...classify(fields, "query", Object.fromEntries(url.searchParams)),
        ...(e.request.hasPostData
          ? jsonTypes(fields, "body", e.request.postData, body)
          : classify(fields, "body", {})),
      },
    };
    p.rows.push(row);
    p.pending.set(id, { row, start: e.timestamp });
    return;
  }
  if (!item) return;
  const { row, start } = item;
  if (event === "Network.responseReceived") {
    row.status = e.response.status;
    item.json = /[/+]json$/i.test(e.response.mimeType);
    if (!item.json) row.response.format = "nonJson";
    return;
  }
  if (!["Network.loadingFinished", "Network.loadingFailed"].includes(event))
    return;
  row.ms = Math.round((e.timestamp - start) * 1000);
  const failed = event === "Network.loadingFailed";
  let types = classify(fields, "response", null, false);
  if (
    !failed &&
    item.json &&
    Object.keys(types).length &&
    e.encodedDataLength <= 262144
  ) {
    try {
      const result = await chrome.debugger.sendCommand(
        p.dest,
        "Network.getResponseBody",
        { requestId: id },
      );
      if (!result.base64Encoded)
        types = jsonTypes(fields, "response", result.body, row.response);
    } catch {}
  }
  if (probe !== p || p.pending.get(id) !== item) return;
  Object.assign(row.fields, types);
  row.state = failed ? "failed" : "finished";
  p.pending.delete(id);
});

// This runs only in the extension's isolated world. DOM references stay in a
// short-lived debugger object group, never in the wire representation.
function tableLayout() {
  const selected = this;
  const one = selected.localName === "tr";
  const table = selected.closest("table");
  const visible = (el) =>
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    el.getClientRects().length > 0;
  if (!table || !selected.isConnected || !visible(selected) || !visible(table))
    return null;
  const kind = (el) =>
    [
      "table",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "td",
      "th",
      "div",
      "section",
      "main",
      "button",
      "span",
      "svg",
      "i",
      "a",
    ].includes(el.localName)
      ? el.localName
      : "other";
  const parents = [];
  let parent = selected.parentElement;
  while (parent && parents.length < 10) {
    parents.push(kind(parent));
    parent = parent.parentElement;
  }
  const rows = [],
    refs = [],
    seen = new Set();
  const count = one ? 1 : table.rows.length;
  let scanned = 0,
    duplicates = false,
    zero = true,
    first = true,
    missing = 0,
    columns = 0;
  while (scanned < count && scanned < 500 && rows.length < 40) {
    const tr = one ? selected : table.rows[scanned];
    scanned++;
    if (!one && ["thead", "tfoot"].includes(tr.parentElement.localName))
      continue;
    if (!visible(tr)) continue;
    const key = tr.getAttribute("data-row-key");
    const duplicate = key !== null && seen.has(key);
    if (key === null) missing++;
    else seen.add(key);
    duplicates ||= duplicate;
    zero &&= key === String(rows.length);
    first &&= key === String(rows.length + 1);
    const cells = tr.cells.length;
    columns = Math.max(columns, cells);
    const item = {
      section: kind(tr.parentElement),
      cells,
      children: [],
      keyPresent: key !== null,
      keyKind:
        key === null
          ? "missing"
          : /^\d+$/.test(key)
            ? key.length >= 16
              ? "longDigits"
              : "shortDigits"
            : "other",
      duplicate,
      eye: { found: false, levels: [], truncated: false },
    };
    for (let j = 0; j < Math.min(cells, 64); j++)
      item.children.push(kind(tr.cells[j]));
    item.cellsTruncated = cells > 64;
    refs.push(tr);
    const icons = tr.querySelectorAll(
      '.anticon-eye,.anticon-eye-invisible,[data-icon="eye"],[data-icon="eye-invisible"],.lucide-eye,.lucide-eye-off,[aria-label="eye"],[aria-label="eye-invisible"]',
    );
    let eye;
    for (let j = 0; j < Math.min(icons.length, 64); j++) {
      const icon = icons[j];
      if (icon.closest("tr") !== tr || !visible(icon)) continue;
      if (eye && eye.contains(icon)) continue;
      if (eye) {
        item.eye.truncated = true;
        break;
      }
      eye = icon;
    }
    if (icons.length > 64) item.eye.truncated = true;
    if (eye) {
      item.eye.found = true;
      for (let el = eye; el; el = el.parentElement) {
        if (item.eye.levels.length === 10) {
          item.eye.truncated = true;
          break;
        }
        refs.push(el);
        item.eye.levels.push({ tag: kind(el) });
        if (el === tr) break;
      }
    }
    rows.push(item);
  }
  const incomplete = scanned < count;
  return [
    {
      parents,
      parentsTruncated: !!parent,
      rows,
      rowCount: rows.length,
      columnCount: columns,
      missing,
      duplicates: one ? null : duplicates,
      sequence:
        one || incomplete || !rows.length
          ? "unknown"
          : zero
            ? "zero"
            : first
              ? "one"
              : "neither",
      truncated:
        incomplete || rows.some((r) => r.cellsTruncated || r.eye.truncated),
    },
    ...refs,
  ];
}

// Only own data descriptors. Never invoke a getter, React component or handler.
// Executed with V8 side-effect checks in the selected node's page context.
function bindingSummary(eye, handlerNames) {
  const read = (obj, k) => {
    if (obj === null || typeof obj !== "object") return undefined;
    const d = Object.getOwnPropertyDescriptor(obj, k);
    return d && Object.hasOwn(d, "value") ? d.value : undefined;
  };
  const keys = Object.getOwnPropertyNames(this);
  // Distinguish a missing key from an accessor or ambiguous renderer.
  // Do not join host and fiber data from unrelated React roots.
  const findBinding = (modern, legacy, modernKind, legacyKind) => {
    let kind = "missing",
      value,
      suffix,
      status = "missing";
    for (const k of keys) {
      const prefix = k.startsWith(modern)
        ? modern
        : k.startsWith(legacy)
          ? legacy
          : null;
      if (!prefix) continue;
      const d = Object.getOwnPropertyDescriptor(this, k);
      if (kind !== "missing") return { kind: "multiple", status: "ambiguous" };
      kind = prefix === modern ? modernKind : legacyKind;
      suffix = k.slice(prefix.length);
      if (!d || !Object.hasOwn(d, "value")) status = "accessor";
      else if (!d.value || typeof d.value !== "object") status = "unavailable";
      else {
        value = d.value;
        status = "ok";
      }
    }
    return { kind, status, value, suffix };
  };
  const h = findBinding(
    "__reactProps$",
    "__reactEventHandlers$",
    "props",
    "eventHandlers",
  );
  const f = findBinding(
    "__reactFiber$",
    "__reactInternalInstance$",
    "fiber",
    "internalInstance",
  );
  const host = h.value;
  if (eye === true) {
    const click = host && Object.getOwnPropertyDescriptor(host, "onClick");
    return click && !Object.hasOwn(click, "value")
      ? null
      : typeof read(host, "onClick") === "function";
  }
  const mismatch = host && f.value && h.suffix !== f.suffix;
  const fiber = mismatch ? null : f.value;
  const diagnostic = {
    hostKey: h.kind,
    fiberKey: f.kind,
    hostStatus: h.status,
    fiberStatus: mismatch ? "ambiguous" : f.status,
  };
  const key = eye === "element" ? null : this.getAttribute("data-row-key");
  const type = (v) =>
    v === undefined
      ? "missing"
      : v === null
        ? "null"
        : Array.isArray(v)
          ? "array"
          : typeof v;
  const comparable = (v) =>
    typeof v === "string" || typeof v === "bigint" || Number.isSafeInteger(v);
  function shape(v) {
    if (type(v) !== "object") return null;
    if (Object.hasOwn(v, "c") && Object.hasOwn(v, "e") && Object.hasOwn(v, "s"))
      return "ces";
    if (Object.hasOwn(v, "digits")) return "digits";
    if (Object.hasOwn(v, "d") && Object.hasOwn(v, "e") && Object.hasOwn(v, "s"))
      return "des";
    return "other";
  }
  function identity(v, compare) {
    return {
      type: type(v),
      numberKind:
        typeof v !== "number"
          ? null
          : !Number.isFinite(v)
            ? "nonFinite"
            : !Number.isInteger(v)
              ? "fractional"
              : Number.isSafeInteger(v)
                ? "safeInteger"
                : "unsafeInteger",
      shape: shape(v),
      matchesKey:
        compare && key !== null && comparable(v) ? String(v) === key : null,
    };
  }
  const record = (props) => read(props, "record");
  const present = (v) => type(v) === "object";
  function summary(v, compare = true) {
    if (!present(v)) return { hasRecord: false };
    return {
      hasRecord: true,
      id: identity(read(v, "id"), compare),
      memberId: identity(read(v, "memberId"), compare),
      siteId: type(read(v, "siteId")),
      status: type(read(v, "status")),
      createdAt: type(read(v, "createdAt")),
      isSensitive: type(read(v, "isSensitive")),
      isTop: type(read(v, "isTop")),
      isSpec: type(read(v, "isSpec")),
    };
  }
  const result = {
    diagnostic,
    host: summary(record(host)),
    fiber: !!fiber,
    current: null,
    alternate: null,
    sameRecord: null,
    idsMatch: null,
    componentLevel: null,
  };
  const alt = (f) => read(f, "alternate");
  const up = (f) => read(f, "return");
  const props = (f) => read(f, "memoizedProps");
  // Candidates use the host's own links, regardless of root resolution.
  const node = this;
  function candidate(branch) {
    if (!branch || typeof branch !== "object") return null;
    const state = read(branch, "stateNode"),
      memo = props(branch);
    const out = {
      stateNodeMatch: state == null ? null : state === node,
      propsMatch: !host || memo == null ? null : memo === host,
      recordLevel: null,
      recordType: null,
      record: null,
      stop: "depthLimit",
    };
    let cursor = branch;
    for (let n = 1; n <= 64; n++) {
      const next = up(cursor);
      if (!next) {
        out.stop = "end";
        break;
      }
      if (next === cursor || next === branch) {
        out.stop = "cycle";
        break;
      }
      cursor = next;
      const tag = read(cursor, "tag");
      if (
        [3, 4, 5, 6, 26, 27].includes(tag) ||
        typeof read(cursor, "type") === "string"
      ) {
        out.stop = "boundary";
        break;
      }
      const data = props(cursor);
      if (!data || typeof data !== "object") continue;
      const own = Object.getOwnPropertyDescriptor(data, "record");
      if (!own) continue;
      out.recordLevel = n;
      if (!Object.hasOwn(own, "value")) {
        out.stop = "accessor";
        break;
      }
      out.stop = "record";
      out.recordType = own.value === undefined ? "undefined" : type(own.value);
      out.record = summary(own.value, false);
      break;
    }
    return out;
  }
  const twin = alt(fiber);
  diagnostic.candidates = {
    attached: candidate(fiber),
    alternate: candidate(twin),
  };
  diagnostic.rootStatus = !fiber
    ? mismatch
      ? "rendererMismatch"
      : "noFiber"
    : "notChecked";
  diagnostic.rootLevel = null;
  function unresolved(reason) {
    diagnostic.rootStatus = reason;
    return null;
  }
  // A shared return pointer does not imply that both branches are mounted.
  // Trace membership in both child lists, then require a matching root.current.
  function position(parent, a, b) {
    let child = read(parent, "child"),
      found = 0;
    for (let i = 0; child && i < 200; i++, child = read(child, "sibling")) {
      if (child === a || child === b) {
        if (found) return -1;
        found = child === a ? 1 : 2;
      }
    }
    return child ? -1 : found;
  }
  function current(start, level) {
    diagnostic.rootLevel = level;
    let a = start,
      b = alt(start),
      left = start,
      right = b,
      fixed = null;
    for (let depth = 0; depth < 100; depth++) {
      if (b && b === a) return unresolved("cycle");
      if (b && alt(b) !== a) return unresolved("alternateMismatch");
      const parent = up(a);
      if (!parent) {
        if (read(a, "tag") !== 3) return unresolved("disconnected");
        const mounted = read(read(a, "stateNode"), "current");
        if (!mounted) return unresolved("rootUnavailable");
        if (mounted !== a && mounted !== b) return unresolved("rootMismatch");
        const chosen = fixed || (mounted === a ? left : right);
        if (!chosen) return unresolved("branchUnavailable");
        diagnostic.rootStatus = "resolved";
        return chosen;
      }
      const other = alt(parent);
      if (parent === a) return unresolved("cycle");
      if (
        b &&
        (up(b) === parent ||
          (other && read(parent, "child") === read(other, "child")))
      ) {
        const first = position(parent, a, b),
          second = other ? position(other, a, b) : 0;
        if (first < 0 || second < 0) return unresolved("childAmbiguous");
        if (!first || (other && !second)) return unresolved("childMissing");
        if (first === second || !other) {
          if (!fixed) fixed = first === 1 ? left : right;
          if (!fixed) return unresolved("branchUnavailable");
        } else if (first === 2 || second === 1) {
          const tmp = left;
          left = right;
          right = tmp;
        }
      } else if (b && up(b) !== other) return unresolved("parentMismatch");
      a = parent;
      b = other;
    }
    return unresolved("depthLimit");
  }
  if (fiber) current(fiber, 0);
  if (eye === "element") {
    const describe = (props) => {
      if (!props) return "unknown";
      const d = Object.getOwnPropertyDescriptor(props, "record");
      if (!d) return "missing";
      if (!Object.hasOwn(d, "value")) return "unknown";
      return d.value === undefined ? "undefined" : type(d.value);
    };
    const handlers = host ? [] : null;
    let handlerStatus = h.status;
    if (host)
      for (const k of handlerNames) {
        const descriptor = Object.getOwnPropertyDescriptor(host, k);
        if (!descriptor) continue;
        if (!Object.hasOwn(descriptor, "value")) handlerStatus = "accessor";
        else if (typeof descriptor.value === "function") handlers.push(k);
      }
    const summary = {
      diagnostic,
      handlerStatus,
      handlers,
      hostRecord: describe(host),
      currentRecord: "unknown",
      alternateRecord: "unknown",
      componentLevel: null,
    };
    if (!fiber) return summary;
    for (let n = 1, f = up(fiber); f && n <= 20; f = up(f), n++) {
      if (read(f, "tag") === 3) {
        summary.currentRecord = "missing";
        break;
      }
      if (![0, 1, 11, 14, 15].includes(read(f, "tag"))) continue;
      const mounted = current(f, n);
      if (!mounted) return summary;
      const left = describe(props(mounted)),
        right = alt(mounted) ? describe(props(alt(mounted))) : "missing";
      if (left === "missing" && right === "missing") continue;
      summary.currentRecord = left;
      summary.alternateRecord = alt(mounted) ? right : "unknown";
      summary.componentLevel = n;
      return summary;
    }
    return summary;
  }
  for (let level = 1, f = up(fiber); f && level <= 20; level++, f = up(f)) {
    if (![0, 1, 11, 14, 15].includes(read(f, "tag"))) continue;
    if (!present(record(props(f))) && !present(record(props(alt(f))))) continue;
    result.componentLevel = level;
    const mounted = current(f, level);
    if (!mounted) break;
    const a = record(props(mounted)),
      b = record(props(alt(mounted)));
    result.current = summary(a);
    if (alt(mounted)) result.alternate = summary(b);
    if (present(a) && present(b)) {
      result.sameRecord = a === b;
      const pairs = ["id", "memberId"]
        .map((k) => [read(a, k), read(b, k)])
        .filter(([x, y]) => x !== undefined || y !== undefined);
      const checks = pairs.map(([x, y]) =>
        comparable(x) && comparable(y) ? String(x) === String(y) : null,
      );
      if (checks.includes(false)) result.idsMatch = false;
      else if (checks.length && checks.every(Boolean)) result.idsMatch = true;
    }
    break;
  }
  return result;
}

// Rebuild a fixed schema at the extension boundary. Page objects are never
// merged into the response, even if the page has replaced built-ins.
function bindingMetadata(value, failure = "unknown") {
  const status = (v) =>
    ["ok", "missing", "accessor", "unavailable", "ambiguous"].includes(v)
      ? v
      : failure;
  return {
    hostKey: ["props", "eventHandlers", "multiple", "missing"].includes(
      value?.hostKey,
    )
      ? value.hostKey
      : "unknown",
    fiberKey: ["fiber", "internalInstance", "multiple", "missing"].includes(
      value?.fiberKey,
    )
      ? value.fiberKey
      : "unknown",
    hostStatus: status(value?.hostStatus),
    fiberStatus: status(value?.fiberStatus),
  };
}
function fixedBinding(value) {
  if (!value || typeof value !== "object") return null;
  const flag = (v) => (typeof v === "boolean" ? v : null);
  const type = (v) =>
    [
      "missing",
      "null",
      "array",
      "string",
      "number",
      "bigint",
      "boolean",
      "object",
      "function",
      "symbol",
    ].includes(v)
      ? v
      : null;
  const id = (v) => ({
    type: type(v?.type),
    matchesKey: flag(v?.matchesKey),
    shape: ["ces", "des", "digits", "other"].includes(v?.shape)
      ? v.shape
      : null,
    numberKind: [
      "nonFinite",
      "fractional",
      "safeInteger",
      "unsafeInteger",
    ].includes(v?.numberKind)
      ? v.numberKind
      : null,
  });
  function summary(s) {
    if (!s) return null;
    if (s.hasRecord !== true) return { hasRecord: flag(s.hasRecord) };
    return {
      hasRecord: true,
      id: id(s.id),
      memberId: id(s.memberId),
      siteId: type(s.siteId),
      createdAt: type(s.createdAt),
      isSensitive: type(s.isSensitive),
      isTop: type(s.isTop),
      isSpec: type(s.isSpec),
      status: type(s.status),
    };
  }
  function candidate(c) {
    if (!c || typeof c !== "object") return null;
    return {
      stateNodeMatch: flag(c.stateNodeMatch),
      propsMatch: flag(c.propsMatch),
      recordLevel:
        Number.isInteger(c.recordLevel) &&
        c.recordLevel >= 1 &&
        c.recordLevel <= 64
          ? c.recordLevel
          : null,
      recordType:
        c.recordType === "undefined" ? "undefined" : type(c.recordType),
      record: summary(c.record),
      stop: [
        "depthLimit",
        "end",
        "cycle",
        "boundary",
        "accessor",
        "record",
      ].includes(c.stop)
        ? c.stop
        : "unknown",
    };
  }
  const d = value.diagnostic;
  const rootStatus = [
    "resolved",
    "rendererMismatch",
    "noFiber",
    "notChecked",
    "disconnected",
    "rootUnavailable",
    "rootMismatch",
    "branchUnavailable",
    "cycle",
    "alternateMismatch",
    "childAmbiguous",
    "childMissing",
    "parentMismatch",
    "depthLimit",
  ].includes(d?.rootStatus)
    ? d.rootStatus
    : "unknown";
  const candidates = {
    attached: candidate(d?.candidates?.attached),
    alternate: candidate(d?.candidates?.alternate),
  };
  const rootLevel =
    Number.isInteger(d?.rootLevel) && d.rootLevel >= 0 && d.rootLevel <= 20
      ? d.rootLevel
      : null;
  const n = value.componentLevel;
  return {
    ...bindingMetadata(value.diagnostic),
    rootStatus,
    rootLevel,
    candidates,
    host: summary(value.host),
    fiber: flag(value.fiber),
    current: summary(value.current),
    alternate: summary(value.alternate),
    sameRecord: flag(value.sameRecord),
    idsMatch: flag(value.idsMatch),
    componentLevel: Number.isInteger(n) && n >= 1 && n <= 20 ? n : null,
  };
}

const commonEvents = [
  "click",
  "dblclick",
  "contextmenu",
  "pointerdown",
  "pointerup",
  "pointermove",
  "pointerover",
  "pointerout",
  "pointerenter",
  "pointerleave",
  "mousedown",
  "mouseup",
  "mousemove",
  "mouseover",
  "mouseout",
  "mouseenter",
  "mouseleave",
  "touchstart",
  "touchend",
  "touchmove",
  "keydown",
  "keyup",
  "focus",
  "blur",
  "focusin",
  "focusout",
  "input",
  "beforeinput",
  "change",
  "submit",
  "reset",
  "scroll",
  "wheel",
  "dragstart",
  "dragover",
  "drop",
  "dragend",
  "toggle",
];
const handlerNames =
  "Click DoubleClick ContextMenu PointerDown PointerUp PointerMove PointerOver PointerOut PointerEnter PointerLeave MouseDown MouseUp MouseMove MouseOver MouseOut MouseEnter MouseLeave TouchStart TouchEnd TouchMove KeyDown KeyUp Focus Blur Input BeforeInput Change Submit Reset Scroll Wheel DragStart DragOver Drop DragEnd Toggle"
    .split(" ")
    .flatMap((n) => ["on" + n, "on" + n + "Capture"]);
function fixedElementReact(value, failure) {
  const kind = (v) =>
    [
      "missing",
      "undefined",
      "null",
      "array",
      "string",
      "number",
      "bigint",
      "boolean",
      "object",
      "function",
      "symbol",
    ].includes(v)
      ? v
      : "unknown";
  const level = value?.componentLevel;
  const evidence = fixedBinding(value);
  return {
    ...bindingMetadata(value?.diagnostic, failure),
    rootStatus: evidence?.rootStatus ?? "unknown",
    rootLevel: evidence?.rootLevel ?? null,
    candidates: evidence?.candidates ?? null,
    handlerStatus:
      value?.handlerStatus === "accessor"
        ? "accessor"
        : bindingMetadata(value?.diagnostic, failure).hostStatus,
    handlers: Array.isArray(value?.handlers)
      ? handlerNames.filter((k) => value.handlers.includes(k))
      : "unknown",
    hostRecord: kind(value?.hostRecord),
    currentRecord: kind(value?.currentRecord),
    alternateRecord: kind(value?.alternateRecord),
    componentLevel:
      Number.isInteger(level) && level >= 1 && level <= 20 ? level : "unknown",
  };
}
async function nodeReport(run, executionContextId, structure) {
  const objectGroup = "inspect-" + crypto.randomUUID();
  async function call(objectId, fn, params = {}) {
    return (
      await run("Runtime.callFunctionOn", {
        objectId,
        objectGroup,
        functionDeclaration: fn.toString(),
        ...params,
      })
    ).result;
  }
  try {
    const root = await run("Runtime.evaluate", {
      expression:
        "(" + structureTree.toString() + ")(" + JSON.stringify(structure) + ")",
      contextId: executionContextId,
      objectGroup,
    });
    if (root.exceptionDetails) throw Error("结构检查失败");
    const list = structure.element
      ? root.result
      : root.result.subtype === "node"
        ? await call(root.result.objectId, tableLayout)
        : null;
    if (list?.subtype !== "array") throw Error("未找到可见元素");
    const { result } = await run("Runtime.getProperties", {
      objectId: list.objectId,
      ownProperties: true,
    });
    const refs = new Map(result.map((p) => [p.name, p.value?.objectId]));
    const report = (
      await call(
        refs.get("0"),
        function () {
          return this;
        },
        { returnByValue: true },
      )
    ).value;
    let index = 1;
    async function inspect(ref, eye, level) {
      const { node } = await run("DOM.describeNode", {
        objectId: ref,
        depth: 0,
      });
      const { object } = await run("DOM.resolveNode", {
        backendNodeId: node.backendNodeId,
        objectGroup,
      });
      if (level) {
        const { listeners } = await run("DOMDebugger.getEventListeners", {
          objectId: object.objectId,
          depth: 1,
        });
        if (eye === "element")
          level.nativeEvents = commonEvents.filter((name) =>
            listeners.some((l) => l.type === name),
          );
        else level.nativeClick = listeners.some((l) => l.type === "click");
      }
      const { result: out, exceptionDetails } = await run(
        "Runtime.callFunctionOn",
        {
          objectId: object.objectId,
          objectGroup,
          functionDeclaration: bindingSummary.toString(),
          arguments: [
            { value: eye },
            { value: eye === "element" ? handlerNames : [] },
          ],
          returnByValue: true,
          throwOnSideEffect: true,
        },
      );
      if (exceptionDetails || (!out?.value && eye !== true)) {
        const failure =
          exceptionDetails?.exception?.className === "EvalError" &&
          /side.effect/i.test(exceptionDetails.exception.description || "")
            ? "sideEffectBlocked"
            : "evaluationFailed";
        if (eye === "element") return fixedElementReact(null, failure);
        return eye ? null : bindingMetadata(null, failure);
      }
      if (eye === "element") return fixedElementReact(out.value);
      return eye
        ? typeof out.value === "boolean"
          ? out.value
          : null
        : fixedBinding(out.value);
    }
    if (structure.element) {
      for (const level of report.levels) {
        level.nativeEvents = "unknown";
        try {
          level.react = await inspect(
            refs.get(String(index++)),
            "element",
            level,
          );
        } catch {
          level.react = fixedElementReact(null, "inspectionFailed");
        }
      }
      report.scrollLevels = [];
      report.controlLevel = "unknown";
      let inDocument = true;
      for (const [i, l] of report.levels.entries()) {
        if (l.scrollX || l.scrollY) report.scrollLevels.push(i);
        if (i && l.tag === "iframe") inDocument = false;
        if (
          inDocument &&
          report.controlLevel === "unknown" &&
          l.visible &&
          !l.disabled &&
          l.pointerEvents &&
          (l.control ||
            (Array.isArray(l.nativeEvents) &&
              l.nativeEvents.includes("click")) ||
            (Array.isArray(l.react.handlers) &&
              l.react.handlers.includes("onClick")))
        )
          report.controlLevel = i;
      }
    } else
      for (const row of report.rows) {
        row.react = await inspect(refs.get(String(index++)), false);
        for (const level of row.eye.levels) {
          const ref = refs.get(String(index++));
          level.reactClick = await inspect(ref, true, level);
        }
      }
    const stable = await call(
      list.objectId,
      function () {
        return this.slice(1).every((el) => el.isConnected);
      },
      { returnByValue: true },
    );
    if (stable.value !== true) throw Error("表格已变化");
    return { value: report };
  } catch {
    if (structure.element)
      throw Error("元素诊断失败，请确认来源、可见性和唯一定位");
    throw Error("表格诊断失败，请确认来源和唯一可见的 table 或 tr");
  } finally {
    await run("Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});
  }
}
