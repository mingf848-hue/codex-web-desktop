export const actions = [
  "tabs",
  "flow",
  "open",
  "switch",
  "back",
  "forward",
  "reload",
  "close",
  "navigate",
  "snapshot",
  "click",
  "move",
  "drag",
  "scroll",
  "type",
  "key",
];
export function validate(c) {
  if (!c || !actions.includes(c.action)) throw Error("未知操作");
  if (
    !["tabs", "open"].includes(c.action) &&
    !(c.action === "flow" && c.tab === undefined) &&
    !(Number.isSafeInteger(c.tab) && c.tab > 0)
  )
    throw Error("请选择标签页");
  if (c.diagnose !== undefined) {
    const d = c.diagnose;
    if (
      c.action !== "snapshot" ||
      c.structure !== undefined ||
      !d ||
      typeof d !== "object" ||
      !["start", "read", "stop"].includes(d.op)
    )
      throw Error("诊断参数无效");
    const allowed =
      d.op === "start" ? ["op", "origin", "path", "fields"] : ["op", "id"];
    if (Object.keys(d).some((k) => !allowed.includes(k)))
      throw Error("诊断参数无效");
    if (d.op === "start") {
      if (
        typeof d.origin !== "string" ||
        !/^https?:/.test(d.origin) ||
        new URL(d.origin).origin !== d.origin ||
        typeof d.path !== "string" ||
        !/^\/[a-zA-Z0-9._/-]{1,200}$/.test(d.path) ||
        d.path.includes("//") ||
        new URL(d.path, d.origin).pathname !== d.path ||
        !d.fields ||
        typeof d.fields !== "object" ||
        Array.isArray(d.fields) ||
        Object.keys(d.fields).length > 24 ||
        !Object.keys(d.fields).length
      )
        throw Error("请指定同源接口和预期字段");
      for (const [key, type] of Object.entries(d.fields))
        if (
          !/^(query|body|response)(\.[a-zA-Z0-9_-]{1,40}){1,6}$/.test(key) ||
          /token|password|cookie|secret|authorization|credential|session|__proto__|constructor|prototype/i.test(
            key,
          ) ||
          !["string", "boolean", "number", "object", "array", "null"].includes(
            type,
          )
        )
          throw Error("诊断字段无效");
    } else if (typeof d.id !== "string" || !/^[a-f0-9-]{36}$/.test(d.id))
      throw Error("诊断编号无效");
  }
  if (
    c.table !== undefined ||
    (c.action === "snapshot" && c.origin !== undefined)
  ) {
    if (
      c.action !== "snapshot" ||
      c.table !== true ||
      typeof c.origin !== "string" ||
      !/^https?:/.test(c.origin) ||
      new URL(c.origin).origin !== c.origin ||
      typeof c.structure?.selector !== "string" ||
      Object.keys(c.structure).length !== 1 ||
      Object.keys(c).some(
        (k) => !["action", "tab", "origin", "table", "structure"].includes(k),
      )
    )
      throw Error("表格诊断须指定来源和唯一选择器");
  }
  if (c.element !== undefined) {
    const mode = c.element;
    if (
      c.action !== "snapshot" ||
      !mode ||
      typeof mode.origin !== "string" ||
      !/^https?:/.test(mode.origin) ||
      new URL(mode.origin).origin !== mode.origin ||
      (mode.ownership !== undefined && typeof mode.ownership !== "boolean") ||
      Object.keys(mode).some((k) => !["origin", "ownership"].includes(k)) ||
      Object.keys(c).some(
        (k) => !["action", "tab", "element", "structure"].includes(k),
      ) ||
      !c.structure ||
      c.structure.depth !== undefined ||
      (c.structure.selector === undefined && c.structure.x === undefined)
    )
      throw Error("元素诊断须指定来源和唯一选择器或坐标");
  }
  if (c.structure !== undefined) {
    const s = c.structure;
    if (
      c.action !== "snapshot" ||
      !s ||
      typeof s !== "object" ||
      Array.isArray(s) ||
      Object.keys(s).some(
        (k) => !["x", "y", "selector", "depth"].includes(k),
      ) ||
      (s.depth !== undefined &&
        (!Number.isInteger(s.depth) || s.depth < 0 || s.depth > 5))
    )
      throw Error("结构参数无效");
    if (s.x !== undefined || s.y !== undefined) {
      if (
        s.selector !== undefined ||
        ![s.x, s.y].every((n) => Number.isInteger(n) && n >= 0 && n < 32768)
      )
        throw Error("结构坐标无效");
    } else if (
      s.selector !== undefined &&
      (typeof s.selector !== "string" ||
        !s.selector.trim() ||
        s.selector.length > 1024 ||
        !/^[a-zA-Z0-9_#. >*-]+$/.test(
          s.selector.replace(/:nth-child\(\d+\)/g, "*"),
        ))
    )
      throw Error("结构选择器无效");
  }
  if (["open", "navigate"].includes(c.action)) {
    if (typeof c.url !== "string") throw Error("地址无效");
    const u = new URL(c.url);
    if (
      !/^https?:$/.test(u.protocol) ||
      u.username ||
      u.password ||
      c.url.length > 2048
    )
      throw Error("仅支持普通网页");
  }
  if (["click", "move", "drag", "scroll", "type", "key"].includes(c.action)) {
    if (!c.frame || typeof c.frame !== "string") throw Error("请先截图");
    if (!["type", "key"].includes(c.action)) {
      for (const k of c.action === "drag"
        ? ["x", "y", "toX", "toY"]
        : ["x", "y"])
        if (!Number.isInteger(c[k]) || c[k] < 0 || c[k] > 32768)
          throw Error("坐标无效");
    }
  }
  if (c.action !== "drag" && (c.toX !== undefined || c.toY !== undefined))
    throw Error("拖动参数无效");
  if (
    c.action === "scroll" &&
    (!Number.isInteger(c.dy) || Math.abs(c.dy) > 5000)
  )
    throw Error("滚动距离无效");
  if (
    c.action === "type" &&
    (typeof c.text !== "string" || c.text.length > 4096)
  )
    throw Error("文本过长");
  if (
    c.action === "key" &&
    ![
      "Enter",
      "Tab",
      "Escape",
      "Backspace",
      "Delete",
      "ArrowDown",
      "ArrowUp",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "PageDown",
      "PageUp",
      "Space",
    ].includes(c.key)
  )
    throw Error("按键无效");
  if (
    c.light !== undefined &&
    (c.action !== "snapshot" || typeof c.light !== "boolean")
  )
    throw Error("控件模式无效");
  if (c.input !== undefined || c.enter !== undefined) {
    if (
      c.action !== "click" ||
      !c.frame.startsWith("fast-") ||
      typeof c.input !== "string" ||
      !c.input.length ||
      c.input.length > 4096 ||
      (c.enter !== undefined && typeof c.enter !== "boolean")
    )
      throw Error("连续输入参数无效");
  }
  if (c.action === "flow") {
    if (c.tab === undefined) {
      validate({ action: "open", url: c.url });
      if (c.origin !== undefined) throw Error("新标签页请只提供网址");
    } else {
      if (
        typeof c.origin !== "string" ||
        new URL(c.origin).origin !== c.origin ||
        !/^https?:/.test(c.origin) ||
        c.url !== undefined
      )
        throw Error("请指定标签页的准确来源");
    }
    if (!Array.isArray(c.steps) || !c.steps.length || c.steps.length > 6)
      throw Error("连续操作需要 1 至 6 步");
    for (const s of c.steps) {
      if (
        !s ||
        !["click", "wait", "input"].includes(s.action) ||
        typeof s.label !== "string" ||
        !s.label.trim() ||
        s.label.length > 95 ||
        Object.keys(s).some(
          (key) => !["action", "label", "text", "enter"].includes(key),
        )
      )
        throw Error("连续操作只支持按名称点击、输入和等待");
      if (s.action === "input") {
        if (
          typeof s.text !== "string" ||
          !s.text.length ||
          s.text.length > 1024 ||
          (s.enter !== undefined && typeof s.enter !== "boolean")
        )
          throw Error("连续输入参数无效");
      } else if (s.text !== undefined || s.enter !== undefined)
        throw Error("无需输入参数");
    }
    if (new TextEncoder().encode(JSON.stringify(c)).length > 30000)
      throw Error("连续操作过长");
  }
  return c;
}
