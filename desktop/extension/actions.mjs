export const actions = [
  "tabs",
  "locate",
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
  if (new TextEncoder().encode(JSON.stringify(c)).length > 32000)
    throw Error("COMMAND_TOO_LARGE 命令超过32000字节");
  if (c.capabilities !== undefined) {
    if (
      c.action !== "snapshot" ||
      c.capabilities !== true ||
      Object.keys(c).some((k) => !["action", "tab", "capabilities"].includes(k))
    )
      throw Error("能力参数无效");
    return c;
  }
  if (
    !["tabs", "open"].includes(c.action) &&
    !(c.action === "flow" && c.tab === undefined) &&
    !(Number.isSafeInteger(c.tab) && c.tab > 0)
  )
    throw Error("请选择标签页");
  if (c.action === "locate") {
    const extra = {
      wait: ["timeoutMs", "until"],
      input: ["text"],
      click: [],
      scrollIntoView: [],
    };
    if (
      !validOrigin(c.origin) ||
      !Object.hasOwn(extra, c.op) ||
      typeof c.op !== "string" ||
      Object.keys(c).some(
        (k) =>
          ![
            "action",
            "tab",
            "origin",
            "op",
            "structure",
            ...extra[c.op],
          ].includes(k),
      ) ||
      !c.structure ||
      Object.keys(c.structure).length !== 1 ||
      (!c.structure.selector && !c.structure.xpath) ||
      (c.op === "input" &&
        (typeof c.text !== "string" ||
          !c.text.length ||
          c.text.length > 1024)) ||
      (c.timeoutMs !== undefined &&
        (!Number.isInteger(c.timeoutMs) ||
          c.timeoutMs < 100 ||
          c.timeoutMs > 15000)) ||
      (c.until !== undefined &&
        !["visible", "gone", "enabled", "hit", "idle"].includes(c.until))
    )
      throw Error("INVALID_ACTION 定位动作参数无效");
    checkLocator(c.structure);
    return c;
  }
  if (c.batch !== undefined) {
    if (
      !Array.isArray(c.batch) ||
      !c.batch.length ||
      c.batch.length > 8 ||
      !c.element ||
      Object.keys(c).some(
        (k) => !["action", "tab", "batch", "element"].includes(k),
      )
    )
      throw Error("批量检查参数无效");
    for (const structure of c.batch)
      validate({ action: c.action, tab: c.tab, structure, element: c.element });
    return c;
  }
  if (c.diagnose !== undefined) {
    const d = c.diagnose;
    if (
      c.action !== "snapshot" ||
      !d ||
      typeof d !== "object" ||
      !["start", "read", "stop"].includes(d.op) ||
      Object.keys(c).some((k) => !["action", "tab", "diagnose"].includes(k))
    )
      throw Error("诊断参数无效");
    if (d.op === "start") {
      const allowed = [
        "origin",
        "durationMs",
        "op",
        ...(d.targets !== undefined
          ? ["targets"]
          : ["path", "fields", "compare"]),
      ];
      if (
        !validOrigin(d.origin) ||
        Object.keys(d).some((k) => !allowed.includes(k)) ||
        (d.durationMs !== undefined &&
          (!Number.isInteger(d.durationMs) ||
            d.durationMs < 1000 ||
            d.durationMs > 90000))
      )
        throw Error("诊断参数无效");
      const targets =
        d.targets === undefined
          ? [{ path: d.path, fields: d.fields, compare: d.compare }]
          : d.targets;
      if (!Array.isArray(targets) || !targets.length || targets.length > 6)
        throw Error("诊断目标无效");
      for (const t of targets) validateTarget(t, d.origin);
      if (new Set(targets.map((t) => t.path)).size !== targets.length)
        throw Error("不能重复指定路径");
    } else if (
      Object.keys(d).some((k) => !["op", "id"].includes(k)) ||
      typeof d.id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(d.id)
    )
      throw Error("诊断编号无效");
    return c;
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
      (!c.structure?.selector && !c.structure?.xpath) ||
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
      (mode.fast !== undefined && typeof mode.fast !== "boolean") ||
      (mode.levels !== undefined &&
        (!Number.isInteger(mode.levels) ||
          mode.levels < 1 ||
          mode.levels > 24)) ||
      Object.keys(mode).some(
        (k) => !["origin", "ownership", "fast", "levels"].includes(k),
      ) ||
      Object.keys(c).some(
        (k) => !["action", "tab", "element", "structure"].includes(k),
      ) ||
      !c.structure ||
      c.structure.depth !== undefined ||
      (c.structure.selector === undefined &&
        c.structure.xpath === undefined &&
        c.structure.x === undefined)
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
        (k) => !["x", "y", "selector", "xpath", "depth"].includes(k),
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
    }
    checkLocator(s);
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

export const features = [
  "structure",
  "element",
  "table",
  "reactCandidates",
  "diagnose",
  "multiNetwork",
  "boundedWait",
  "locate",
  "batch",
  "fast",
  "structuralXPath",
  "scopedCSS",
  "sameRequestInteger",
];
export function capabilities(version) {
  return { protocol: 2, version, features: [...features] };
}
export function peerCapabilities(msg) {
  const c = msg.capabilities;
  if (
    c?.protocol !== 2 ||
    typeof c.version !== "string" ||
    !/^\d{1,5}(\.\d{1,5}){2}$/.test(c.version) ||
    !Array.isArray(c.features)
  )
    return {
      protocol: null,
      version: null,
      features: [],
      status: "CAPABILITIES_UNKNOWN",
    };
  return {
    protocol: 2,
    version: c.version,
    features: features.filter((k) => c.features.includes(k)),
    status: "ok",
  };
}
export function requireSupport(cmd, peer) {
  const need = [];
  if (cmd.action === "locate") need.push("locate");
  if (cmd.diagnose) need.push("diagnose");
  if (cmd.diagnose?.compare || cmd.diagnose?.targets?.some((t) => t.compare))
    need.push("sameRequestInteger");
  if (cmd.diagnose?.targets || cmd.diagnose?.durationMs)
    need.push("multiNetwork");
  if (cmd.op === "wait") need.push("boundedWait");
  if (cmd.element) need.push("element");
  if (cmd.table) need.push("table");
  if (cmd.structure) need.push("structure");
  if (cmd.element?.fast || cmd.element?.levels) need.push("fast");
  if (cmd.batch) need.push("batch");
  for (const s of cmd.batch || [cmd.structure]) {
    if (s?.xpath) need.push("structuralXPath");
    if (s?.selector && /\[|:nth-of-type/.test(s.selector))
      need.push("scopedCSS");
  }
  if (!need.length) return;
  if (peer.status !== "ok")
    throw Error("CAPABILITIES_UNKNOWN 旧端未声明诊断能力，请更新并重新配对");
  if (need.some((f) => !peer.features.includes(f)))
    throw Error("UNSUPPORTED 设备未声明该功能");
}
// Shared by the WebSocket boundary and the CLI before file handling.
export function checkedResult(cmd, result) {
  const diagnostic =
    cmd.capabilities ||
    cmd.diagnose ||
    cmd.element ||
    cmd.table ||
    cmd.batch ||
    cmd.structure ||
    cmd.action === "locate";
  if (!diagnostic) return result;
  const fail = () => {
    throw Error("UNSUPPORTED_RESPONSE 设备返回非诊断结果，已丢弃");
  };
  if (
    !result ||
    typeof result !== "object" ||
    ["image", "frame", "file", "controls"].some((k) => Object.hasOwn(result, k))
  )
    fail();
  if (cmd.capabilities) {
    if (
      result.status !== "CAPABILITIES_UNKNOWN" &&
      peerCapabilities({ capabilities: result }).status !== "ok"
    )
      fail();
    return peerCapabilities({ capabilities: result });
  }
  if (cmd.diagnose) {
    if (!validNetwork(cmd.diagnose, result)) fail();
  } else if (cmd.batch) {
    if (
      !Array.isArray(result.items) ||
      result.items.length !== cmd.batch.length ||
      result.sampling !== "independent" ||
      !result.items.every((item) =>
        item?.ok === true
          ? Array.isArray(item.structure?.levels) &&
            item.structure.levels.length > 0 &&
            typeof item.structure.truncated === "boolean"
          : item?.ok === false && typeof item.code === "string",
      ) ||
      result.completed !== result.items.filter((item) => item.ok).length ||
      result.incomplete !==
        result.items.some((item) => !item.ok || item.structure.truncated)
    )
      fail();
  } else if (cmd.action === "locate") {
    if (result.op !== cmd.op || result.dispatched !== (cmd.op !== "wait"))
      fail();
  } else if (
    cmd.table
      ? !Array.isArray(result.structure?.rows)
      : cmd.element
        ? !Array.isArray(result.structure?.levels)
        : !result.structure?.tree
  )
    fail();
  return result;
}

const roles = new Set(
  "alert alertdialog application article banner button cell checkbox columnheader combobox dialog document feed form grid gridcell group heading img link list listbox listitem main menu menubar menuitem menuitemcheckbox menuitemradio navigation none option presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox separator slider spinbutton status switch tab table tablist tabpanel textbox toolbar tooltip tree treegrid treeitem".split(
    " ",
  ),
);
const labels = /^[\p{L}\p{M}\p{N} ._()（）·、：:，,！？!?+\/-]{1,64}$/u;
export function checkLocator(s) {
  if (!s || typeof s !== "object" || Array.isArray(s))
    throw Error("INVALID_LOCATOR 结构参数无效");
  if (s.xpath !== undefined) {
    if (
      s.selector !== undefined ||
      s.x !== undefined ||
      s.y !== undefined ||
      typeof s.xpath !== "string" ||
      s.xpath.length > 1024 ||
      s.xpath.split(">>>").length > 13 ||
      !s.xpath
        .split(">>>")
        .every((p) => /^(?:\/\*\[[1-9]\d{0,3}\]){1,96}$/.test(p.trim()))
    )
      throw Error("INVALID_XPATH 只支持结构路径");
    return;
  }
  if (s.selector === undefined) return;
  if (
    typeof s.selector !== "string" ||
    !s.selector.trim() ||
    s.selector.length > 1024 ||
    s.selector.split(">>>").length > 13
  )
    throw Error("INVALID_SELECTOR 结构选择器无效");
  const rest = s.selector
    .replace(
      /\[(role|aria-label|data-row-key)=(["'])([^"'\]\r\n]{1,64})\2\]/g,
      (_, k, q, v) => {
        if (
          !(k === "role"
            ? roles.has(v)
            : k === "aria-label"
              ? labels.test(v) &&
                v.trim() &&
                !/\d{6}|password|secret|token|credential|密码|密钥|验证码/i.test(
                  v,
                )
              : /^(?:0|[1-9]\d{0,2})$/.test(v))
        )
          throw Error("INVALID_SELECTOR 非白名单定位");
        return "*";
      },
    )
    .replace(/:nth-(?:child|of-type)\([1-9]\d{0,4}\)/g, "*");
  if (
    !/^[a-zA-Z0-9_#. >*-]+$/.test(rest) ||
    rest.split(">>>").some((p) => !p.trim())
  )
    throw Error("INVALID_SELECTOR 结构选择器无效");
}
export function locator(s) {
  if (s.xpath === undefined) return s;
  const { xpath, ...rest } = s;
  const selector = xpath
    .split(">>>")
    .map((p) =>
      p
        .trim()
        .split("/")
        .slice(1)
        .map((x) => ":nth-child(" + x.slice(2, -1) + ")")
        .join(">"),
    )
    .join(" >>> ");
  return { ...rest, selector };
}
function validateTarget(t, origin) {
  if (
    !t ||
    typeof t !== "object" ||
    Array.isArray(t) ||
    Object.keys(t).some((k) => !["path", "fields", "compare"].includes(k)) ||
    typeof t.path !== "string" ||
    !/^\/[a-zA-Z0-9._/-]{1,200}$/.test(t.path) ||
    t.path.includes("//") ||
    new URL(t.path, origin).pathname !== t.path ||
    !t.fields ||
    typeof t.fields !== "object" ||
    Array.isArray(t.fields) ||
    Object.keys(t.fields).length > 24 ||
    !Object.keys(t.fields).length ||
    (t.compare !== undefined && !["id", "memberId"].includes(t.compare))
  )
    throw Error("请指定同源接口和预期字段");
  for (const [key, type] of Object.entries(t.fields))
    if (
      !/^(query|body|response)(\.[a-zA-Z0-9_-]{1,40}){1,6}$/.test(key) ||
      /token|password|cookie|secret|authorization|credential|session|__proto__|constructor|prototype/i.test(
        key,
      ) ||
      !["string", "boolean", "number", "object", "array", "null"].includes(type)
    )
      throw Error("诊断字段无效");
  if (
    t.compare &&
    (!t.fields["body." + t.compare] || !t.fields["response.data." + t.compare])
  )
    throw Error("仅允许同次请求对应的预期字段");
}
const validOrigin = (o) =>
  typeof o === "string" && /^https?:/.test(o) && new URL(o).origin === o;
const wireKeys = (o, names) =>
  o &&
  typeof o === "object" &&
  !Array.isArray(o) &&
  Object.keys(o).every((k) => names.includes(k));
const int = (n) => Number.isSafeInteger(n) && n >= 0;
const bool = (x) => typeof x === "boolean";
function validMeta(m) {
  return (
    wireKeys(m, ["format", "topLevelCount", "duplicateKeys"]) &&
    ["empty", "json", "nonJson", "unavailable"].includes(m.format) &&
    (m.duplicateKeys === undefined || bool(m.duplicateKeys)) &&
    (m.topLevelCount === undefined ||
      (m.format === "json" &&
        !m.duplicateKeys &&
        int(m.topLevelCount) &&
        m.topLevelCount <= 65536))
  );
}
function validField(f) {
  const types = ["number", "object", "string", "array", "boolean", "null"];
  return (
    f === null ||
    (wireKeys(f, ["expected", "actual", "match", "numberKind"]) &&
      types.includes(f.expected) &&
      [...types, "missing", "unavailable"].includes(f.actual) &&
      f.match ===
        (f.actual === "unavailable" ? null : f.actual === f.expected) &&
      (f.numberKind === undefined ||
        (f.actual === "number" &&
          [
            "unsafeInteger",
            "safeInteger",
            "fractional",
            "decimal",
            "exponent",
            "outOfRange",
            "unknown",
          ].includes(f.numberKind))))
  );
}
function validRow(r) {
  if (
    !wireKeys(r, [
      "state",
      "method",
      "urlShape",
      "body",
      "response",
      "status",
      "ms",
      "fields",
      "occurrence",
      "integer",
    ]) ||
    ![
      "pending",
      "incomplete",
      "timeout",
      "finished",
      "failed",
      "redirect",
    ].includes(r.state) ||
    !["GET", "POST", "PATCH", "PUT", "HEAD", "DELETE", "other"].includes(
      r.method,
    ) ||
    !int(r.occurrence) ||
    r.occurrence < 1 ||
    r.occurrence > 10 ||
    !validMeta(r.body) ||
    !validMeta(r.response) ||
    (r.status !== undefined && (!int(r.status) || r.status > 599)) ||
    (r.ms !== undefined && (!int(r.ms) || r.ms > 120000)) ||
    (r.state === "finished" &&
      (!(r.status >= 100) || r.status >= 400 || !int(r.ms))) ||
    !Array.isArray(r.fields) ||
    !r.fields.length ||
    r.fields.length > 24 ||
    !r.fields.every(
      (f) => validField(f) && (r.state !== "finished" || f !== null),
    )
  )
    return false;
  const shape = r.urlShape;
  if (
    !wireKeys(shape, [
      "exact",
      "emptyQueryOnly",
      "hasNonEmptyQuery",
      "paramCount",
      "fragment",
    ]) ||
    !bool(shape.exact) ||
    !bool(shape.emptyQueryOnly) ||
    !bool(shape.hasNonEmptyQuery) ||
    !int(shape.paramCount) ||
    !["unobserved", "nonEmpty", "empty"].includes(shape.fragment)
  )
    return false;
  return (
    r.integer === undefined ||
    (wireKeys(r.integer, ["requestResponse", "react", "reason"]) &&
      ["unavailable", "equal", "different"].includes(
        r.integer.requestResponse,
      ) &&
      r.integer.react === "unavailable" &&
      r.integer.reason === "noDirectRowBinding")
  );
}
function validGroup(g) {
  if (
    !wireKeys(g, [
      "count",
      "missing",
      "pending",
      "overflow",
      "rows",
      "completed",
      "failed",
      "redirected",
      "incomplete",
      "timedOut",
      "expired",
    ]) ||
    !Array.isArray(g.rows) ||
    g.rows.length > 10 ||
    g.count !== g.rows.length ||
    g.missing !== (g.count === 0) ||
    !bool(g.overflow) ||
    !bool(g.expired) ||
    !g.rows.every(
      (r) => validRow(r) && r.fields.length === g.rows[0].fields.length,
    )
  )
    return false;
  return Object.entries({
    completed: "finished",
    failed: "failed",
    pending: "pending",
    redirected: "redirect",
    incomplete: "incomplete",
    timedOut: "timeout",
  }).every(
    ([k, state]) => g[k] === g.rows.filter((r) => r.state === state).length,
  );
}
function validNetwork(d, r) {
  if (d.op === "start")
    return (
      wireKeys(r, ["id", "expiresMs", "collectMs"]) &&
      typeof r.id === "string" &&
      /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(r.id) &&
      r.expiresMs === (d.durationMs ?? 30000) &&
      r.collectMs === 30000
    );
  if (!Array.isArray(r.targets)) return validGroup(r);
  return (
    wireKeys(r, ["targets", "expired"]) &&
    bool(r.expired) &&
    r.targets.length >= 1 &&
    r.targets.length <= 6 &&
    r.targets.every((g) => validGroup(g) && g.expired === r.expired)
  );
}
const diagnosticErrors = [
  "请选择活动页",
  "诊断来源不符",
  "EXPIRED 诊断已失效",
  "诊断已失效",
  "无法确认主文档",
  "操作目标已改变",
  "页面已变化",
  "目标不可用",
  "设备忙或已断开",
  "CAPABILITIES_UNKNOWN 旧端未声明诊断能力，请更新并重新配对",
  "UNSUPPORTED 设备未声明该功能",
  "UNSUPPORTED_RESPONSE 设备返回非诊断结果，已丢弃",
];
export function networkError(msg) {
  return diagnosticErrors.includes(msg)
    ? msg
    : "DIAGNOSTIC_FAILED 诊断失败或已失效";
}
