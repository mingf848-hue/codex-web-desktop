import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { createUploads } from "./uploads.mjs";
import { createUpdater, newer } from "./versions.mjs";

async function directory(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
function request(id, offset, data) {
  return Object.assign(Readable.from([data]), {
    headers: {
      "x-upload-id": id,
      "x-upload-offset": String(offset),
      "content-length": String(data.length),
      "x-chunk-sha256": createHash("sha256").update(data).digest("hex"),
    },
  });
}
test("binary chunks are checked, replay-safe, private, and expire at twelve hours", async (t) => {
  const root = await directory(t),
    storage = createUploads(root);
  const size = 4 * 1024 * 1024 + 7;
  const { id, chunkSize } = await storage.begin({
    name: "../../报表.xlsx",
    size,
  });
  const a = Buffer.alloc(chunkSize, 0xfb),
    b = Buffer.from("1234567");
  const broken = request(id, 0, a);
  broken.headers["x-chunk-sha256"] = "bad";
  await assert.rejects(storage.chunk(broken), /校验/);
  await assert.rejects(storage.chunk(request(id, chunkSize, b)), /进度/);
  await storage.chunk(request(id, 0, a));
  await assert.rejects(storage.resolve([id]), /未完成/);
  await storage.chunk(request(id, 0, a));
  await storage.chunk(request(id, chunkSize, b));
  await storage.chunk(request(id, chunkSize, b));
  await assert.rejects(
    storage.chunk(request(id, chunkSize, Buffer.alloc(7))),
    /不一致/,
  );
  const [{ file }] = await storage.resolve([id]);
  assert.equal(file, path.join(root, id, "报表.xlsx"));
  assert.deepEqual(await fs.readFile(file), Buffer.concat([a, b]));
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  const stamp = async (hours) => {
    const time = new Date(Date.now() - hours * 3600000);
    await fs.utimes(path.join(root, id, ".meta"), time, time);
  };
  await stamp(11.99);
  await storage.sweep();
  assert.equal((await storage.resolve([id])).length, 1);
  await stamp(12.01);
  await assert.rejects(storage.resolve([id]), /失效/);
  await storage.sweep();
  assert.deepEqual(await fs.readdir(root), []);
});
test("reject oversized or empty files and arbitrary paths", async (t) => {
  const storage = createUploads(await directory(t));
  for (const size of [0, -1, 512 * 1024 * 1024 + 1]) {
    await assert.rejects(storage.begin({ name: "a", size }), /512/);
  }
  await assert.rejects(storage.resolve(["../../etc/hosts"]), /无效/);
});
test("CLI upgrade uses only verified stable releases and coalesces duplicate requests", async (t) => {
  assert.equal(newer("0.180.0", "0.99.2"), true);
  assert.equal(newer("0.180.0-rc1", "0.99.2"), false);
  const prefix = await directory(t);
  await fs.mkdir(path.join(prefix, "bin"));
  async function version(v) {
    await fs.writeFile(
      path.join(prefix, "bin/codex"),
      "#!/bin/sh\necho '" +
        JSON.stringify({ cliVersion: v, appServerVersion: "0.99.0" }) +
        "'\n",
      { mode: 0o700 },
    );
  }
  await version("0.99.0");
  let busy = true,
    installs = 0;
  const update = createUpdater({
    prefix,
    latest: async () => "0.100.0",
    busy: () => busy,
    install: async (dir, v) => {
      assert.equal(prefix, dir);
      installs++;
      await version(v);
    },
  });
  const cmd = { op: "updateCLI", version: "0.100.0" };
  assert.equal((await update({ op: "cliVersion" })).available, true);
  await assert.rejects(update(cmd), /运行/);
  busy = false;
  await assert.rejects(update({ ...cmd, version: "latest" }), /重新检查/);
  const results = await Promise.all([update(cmd), update(cmd)]);
  assert.equal(installs, 1);
  assert.equal(results[0].available, false);
  assert.equal(results[1].current, "0.100.0");
  await update(cmd);
  assert.equal(installs, 1);
});
