import fs from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

const MiB = 1024 * 1024;
const chunkSize = 4 * MiB,
  maxSize = 512 * MiB;
const ttl = 12 * 60 * 60 * 1000;
const validId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function filename(value) {
  const clean = path
    .basename(String(value).replaceAll("\\", "/"))
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}._ ()-]/gu, "_")
    .replace(/^[. -]+/, "")
    .trim();
  if (!clean) return "attachment";
  if (Buffer.byteLength(clean) <= 220) return clean;
  return [...clean].slice(0, 44).join("") + path.extname(clean).slice(0, 10);
}
export function createUploads(root) {
  const writing = new Set();
  async function space(bytes) {
    const stat = await fs.statfs(root);
    if (stat.bavail * stat.bsize < bytes + 3 * 1024 * MiB)
      throw Error("服务器可用空间不足，请先清理空间");
  }
  async function begin({ name, size }) {
    if (!Number.isSafeInteger(size) || size <= 0 || size > maxSize)
      throw Error("请选择非空且不超过 512 MB 的文件");
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    await space(size);
    const id = randomUUID(),
      dir = path.join(root, id);
    await fs.mkdir(dir, { mode: 0o700 });
    await fs.writeFile(
      path.join(dir, ".meta"),
      JSON.stringify({ name: filename(name), size }),
      { flag: "wx", mode: 0o600 },
    );
    await fs.writeFile(path.join(dir, ".part"), "", {
      flag: "wx",
      mode: 0o600,
    });
    return { id, chunkSize, offset: 0 };
  }
  async function describe(id) {
    if (typeof id !== "string" || !validId.test(id))
      throw Error("无效附件编号");
    const dir = path.join(root, id);
    const { name, size } = JSON.parse(
      await fs.readFile(path.join(dir, ".meta"), "utf8"),
    );
    if (
      !name ||
      name !== filename(name) ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > maxSize
    )
      throw Error("附件信息错误");
    return {
      name,
      size,
      file: path.join(dir, name),
      part: path.join(dir, ".part"),
    };
  }
  async function chunk(req) {
    const id = req.headers["x-upload-id"],
      offset = Number(req.headers["x-upload-offset"]);
    const bytes = Number(req.headers["content-length"] ?? req.headers["x-chunk-size"]);
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset % chunkSize !== 0 ||
      !Number.isInteger(bytes) ||
      bytes <= 0 ||
      bytes > chunkSize
    )
      throw Error("上传分块大小或位置错误");
    if (writing.has(id)) throw Error("该文件仍在上传");
    writing.add(id);
    try {
      const { part, file, size } = await describe(id);
      if (bytes !== Math.min(size - offset, chunkSize))
        throw Error("分块与文件大小不匹配");
      const chunks = [];
      let n = 0;
      for await (const c of req) {
        n += c.length;
        if (n > bytes) throw Error("分块过大");
        chunks.push(c);
      }
      const data = Buffer.concat(chunks);
      if (
        data.length !== bytes ||
        createHash("sha256").update(data).digest("hex") !==
          req.headers["x-chunk-sha256"]
      )
        throw Error("文件传输校验失败");
      const end = offset + bytes;
      const stat = await fs.lstat(part).catch((e) => {
        if (e.code !== "ENOENT") throw e;
        return null;
      });
      const current = stat ?? (await fs.lstat(file));
      if (!current.isFile()) throw Error("文件不可用");
      // A retried chunk may already be on disk if only its reply was lost.
      if (current.size === end) {
        const f = await fs.open(stat ? part : file, "r");
        try {
          const saved = Buffer.alloc(bytes);
          const read = await f.read(saved, 0, bytes, offset);
          if (read.bytesRead !== bytes || !saved.equals(data))
            throw Error("重复分块内容不一致");
        } finally {
          await f.close();
        }
      } else {
        if (!stat || stat.size !== offset)
          throw Error("上传进度不一致，请重新选择文件");
        await space(bytes);
        await fs.appendFile(part, data);
      }
      if (stat && end === size) {
        await fs.rename(part, file);
        const now = new Date();
        await fs.utimes(path.join(path.dirname(file), ".meta"), now, now);
      }
      return { offset: end };
    } finally {
      writing.delete(id);
    }
  }
  async function resolve(ids) {
    if (!Array.isArray(ids) || ids.length > 32)
      throw Error("每条消息最多 32 个文件");
    let total = 0;
    const result = [];
    for (const id of ids) {
      const { file, size } = await describe(id);
      const stat = await fs.lstat(file).catch(() => null);
      if (
        !stat?.isFile() ||
        stat.size !== size ||
        Date.now() -
          (await fs.stat(path.join(path.dirname(file), ".meta"))).mtimeMs >=
          ttl
      )
        throw Error("附件上传未完成或已失效，请重新选择文件");
      if ((total += size) > 1024 * MiB)
        throw Error("每条消息的文件合计不能超过 1 GB");
      result.push({ file, size });
    }
    return result;
  }
  // Reap only this uploader's temporary files. Never recursively remove a directory.
  async function sweep() {
    for (const id of await fs.readdir(root).catch(() => [])) {
      if (!validId.test(id) || writing.has(id)) continue;
      try {
        const dir = path.join(root, id);
        const stat = await fs.lstat(dir);
        if (
          !stat.isDirectory() ||
          Date.now() - (await fs.stat(path.join(dir, ".meta"))).mtimeMs < ttl
        )
          continue;
        const { file, part } = await describe(id);
        for (const f of [file, part, path.join(dir, ".meta")])
          await fs.rm(f, { force: true });
        await fs.rmdir(dir);
      } catch {
        console.warn("Unable to expire a desktop upload");
      }
    }
  }
  return { begin, chunk, resolve, sweep };
}
