export const actions = [
  "tabs",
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
    !(Number.isSafeInteger(c.tab) && c.tab > 0)
  )
    throw Error("请选择标签页");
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
  return c;
}
