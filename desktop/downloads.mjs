import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { zipSync } from "fflate";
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

// Only ship the extension's runtime files. Pairing and server configuration
// stay outside the archive, including on self-hosted installations.
const extensionFiles = [
  "manifest.json",
  "worker.js",
  "actions.mjs",
  "schema.mjs",
  "control.html",
  "control.js",
  "icon16.png",
  "icon32.png",
  "icon48.png",
  "icon128.png",
  "ICON-LICENSE.txt",
];

export async function downloadExtension(req, res, authorized) {
  if (!(await authorized(req))) {
    res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("请先登录网页版");
  }
  try {
    const files = Object.fromEntries(
      await Promise.all(
        extensionFiles.map(async (name) => [
          name,
          await readFile(new URL("./extension/" + name, import.meta.url), {
            flag: constants.O_RDONLY | constants.O_NOFOLLOW,
          }),
        ]),
      ),
    );
    const { version } = JSON.parse(files["manifest.json"]);
    if (!/^\d+(?:\.\d+){0,3}$/.test(version)) throw Error("版本号无效");
    const zip = zipSync(files);
    res.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="Codex-Web-Remote-${version}.zip"`,
      "Content-Length": zip.length,
      "Cache-Control": "private, no-store",
    });
    res.end(zip);
  } catch {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("扩展安装包不可用，请检查部署文件。");
  }
}
