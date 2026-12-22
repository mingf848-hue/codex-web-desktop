// Parse the bounded JSON grammar after JSON.parse has checked syntax.
// Preserve duplicate keys, including escaped spellings, as ambiguity. Never
// use a rounded JS Number as evidence of equality.
const ambiguous = Symbol();
class NumericKind {
  constructor(raw) {
    this.token = raw;
    const n = Number(raw);
    this.kind = !Number.isFinite(n)
      ? "outOfRange"
      : /[eE]/.test(raw)
        ? "exponent"
        : raw.includes(".")
          ? "decimal"
          : Number.isSafeInteger(n)
            ? "safeInteger"
            : "unsafeInteger";
  }
}
function insert(obj, key, v) {
  obj[key] = Object.hasOwn(obj, key) ? ambiguous : v;
}
function parse(text) {
  if (typeof text !== "string" || text.length > 65536) throw Error("limit");
  JSON.parse(text);
  const scan =
    /"(?:[^"\\]|\\.)*"|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null|[{}[\],:]/g;
  const next = () => scan.exec(text)?.[0];
  function read(t, depth) {
    if (depth > 64) throw Error("limit");
    if (t === "[") {
      const a = [];
      let part = next();
      while (part !== "]") {
        a.push(read(part, depth + 1));
        part = next();
        if (part === ",") part = next();
      }
      return a;
    }
    if (t === "{") {
      const o = Object.create(null);
      let part = next();
      while (part !== "}") {
        const k = JSON.parse(part);
        next();
        insert(o, k, read(next(), depth + 1));
        part = next();
        if (part === ",") part = next();
      }
      return o;
    }
    return /^[-0-9]/.test(t) ? new NumericKind(t) : JSON.parse(t);
  }
  return read(next(), 0);
}
function classify(fields, group, source) {
  const out = {};
  for (const [key, expected] of Object.entries(fields)) {
    if (!key.startsWith(group + ".")) continue;
    let v = source;
    for (const part of key.split(".").slice(1)) {
      if (v === ambiguous) break;
      if (
        !v ||
        typeof v !== "object" ||
        v instanceof NumericKind ||
        !Object.hasOwn(v, part) ||
        (Array.isArray(v) && !/^(0|[1-9]\d*)$/.test(part))
      ) {
        v = undefined;
        break;
      }
      v = v[part];
    }
    const actual =
      v === ambiguous
        ? "unavailable"
        : v === undefined
          ? "missing"
          : v === null
            ? "null"
            : Array.isArray(v)
              ? "array"
              : v instanceof NumericKind
                ? "number"
                : typeof v;
    out[key] = {
      expected,
      actual,
      match: v === ambiguous ? null : actual === expected,
      ...(v instanceof NumericKind ? { numberKind: v.kind } : {}),
    };
  }
  return out;
}
export function queryTypes(fields, params) {
  const q = Object.create(null);
  for (const [k, v] of params) insert(q, k, v);
  return classify(fields, "query", q);
}
export function jsonTypes(fields, group, text, meta, empty = false) {
  if (empty) {
    meta.format = "empty";
    return classify(fields, group, {});
  }
  meta.format = "unavailable";
  try {
    const data = parse(text);
    meta.format = "json";
    if (
      data &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      !(data instanceof NumericKind)
    ) {
      if (Object.values(data).includes(ambiguous)) meta.duplicateKeys = true;
      else meta.topLevelCount = Object.keys(data).length;
    }
    return classify(fields, group, data);
  } catch (err) {
    if (err instanceof SyntaxError) meta.format = "nonJson";
    return classify(fields, group, ambiguous);
  }
}
// Only a single, directly bound POST and its response. No literal operand,
// arbitrary path, reusable fingerprint, or cross-request comparison.
export function sameInteger(field, request, response) {
  if (!["id", "memberId"].includes(field)) return "unavailable";
  const token = (v) => {
    const raw = v instanceof NumericKind ? v.token : v;
    return typeof raw === "string" && /^[1-9][0-9]{15,63}$/.test(raw)
      ? raw
      : null;
  };
  try {
    const a = token(parse(request)?.[field]),
      b = token(parse(response)?.data?.[field]);
    return a && b ? (a === b ? "equal" : "different") : "unavailable";
  } catch {
    return "unavailable";
  }
}
