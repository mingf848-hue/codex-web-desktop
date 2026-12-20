import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

export async function download(req, res, authorized, root = "/mnt/data") {
  function fail(status, message) {
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(message);
  }
  if (!(await authorized(req))) return fail(401, "请先登录网页版");
  const name = new URL(req.url, "http://localhost").searchParams.get("name");
  if (!name || name.startsWith(".") || /[\/\\\x00-\x1f\x7f]/.test(name))
    return fail(400, "文件名无效");
  let file;
  try {
    file = await open(
      root + "/" + name,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1) return fail(404, "文件不可用");
    const encoded = encodeURIComponent(name).replace(
      /['()*]/g,
      (c) => "%" + c.charCodeAt(0).toString(16),
    );
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": info.size,
      "Content-Disposition": "attachment; filename*=UTF-8''" + encoded,
      "Cache-Control": "private, no-store",
    });
    await pipeline(file.createReadStream(), res);
  } catch {
    if (!res.headersSent) fail(404, "文件不存在或已过期");
    else res.destroy();
  } finally {
    await file?.close();
  }
}
