export const terminal = false;
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const origin = process.env.WEB_ORIGIN || "http://localhost:17684";
const site = new URL(origin);
if (
  site.origin !== origin ||
  (site.protocol !== "https:" &&
    !(
      site.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(site.hostname)
    ))
)
  throw Error("WEB_ORIGIN must be a bare HTTPS origin or loopback HTTP origin");
const digest = (s) => createHash("sha256").update(s).digest();
if (
  !process.env.WEB_PASSWORD ||
  Buffer.byteLength(process.env.WEB_PASSWORD) < 16
)
  throw Error("Set a random WEB_PASSWORD of at least 16 bytes");
const expected = digest(process.env.WEB_PASSWORD);
delete process.env.WEB_PASSWORD;
const sessions = new Map(),
  ttl = 86400000;
const secure = site.protocol === "https:";
const key = secure ? "__Host-codexWeb" : "codexWeb";
let failures = [];
function token(req) {
  return (req.headers.cookie || "")
    .split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(key + "="))
    ?.slice(key.length + 1);
}
export function authorized(req) {
  return (sessions.get(token(req)) || 0) > Date.now();
}
export async function routeAccess(req, res) {
  if (req.url === "/" || req.url === "/desktop") {
    res.writeHead(302, { Location: "/desktop/" });
    res.end();
    return true;
  }
  if (req.url !== "/auth" && req.url !== "/desktop/logout") return false;
  function reply(code, ok = false) {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok }));
    return true;
  }
  if (req.method !== "POST" || req.headers.origin !== origin) return reply(403);
  const cookie = (value, age) =>
    res.setHeader(
      "Set-Cookie",
      key +
        "=" +
        value +
        "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
        age +
        (secure ? "; Secure" : ""),
    );
  if (req.url === "/desktop/logout") {
    sessions.delete(token(req));
    cookie("", 0);
    return reply(200, true);
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 2048) return reply(413);
    chunks.push(c);
  }
  let password;
  try {
    password = JSON.parse(Buffer.concat(chunks)).password;
  } catch {
    return reply(400);
  }
  const now = Date.now();
  failures = failures.filter((t) => now - t < 60000);
  if (failures.length >= 10) return reply(429);
  if (
    typeof password !== "string" ||
    !timingSafeEqual(digest(password), expected)
  ) {
    failures.push(now);
    return reply(401);
  }
  sessions.delete(token(req));
  for (const [id, until] of sessions) if (now >= until) sessions.delete(id);
  while (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
  const id = randomBytes(32).toString("hex");
  sessions.set(id, now + ttl);
  cookie(id, ttl / 1000);
  return reply(200, true);
}
export const browserCommand = null;
