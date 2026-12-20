import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, symlink, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { download } from "./downloads.mjs";

test("authenticated file download preserves names and refuses paths and links", async () => {
  const root = await mkdtemp(tmpdir() + "/web-files-");
  const name = "测试 + #1.zip";
  const server = createServer((req, res) =>
    download(req, res, () => req.headers.cookie === "test=1", root),
  );
  try {
    await writeFile(root + "/" + name, "OK");
    await writeFile(root + "/private", "hidden");
    await symlink("private", root + "/symlink");
    await link(root + "/private", root + "/hardlink");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const get = (file, auth = true) =>
      fetch(
        "http://127.0.0.1:" +
          server.address().port +
          "/desktop/download?name=" +
          encodeURIComponent(file),
        { headers: auth ? { cookie: "test=1" } : {} },
      );
    assert.equal((await get(name, false)).status, 401);
    for (const bad of [
      "../private",
      "x\\private",
      "/private",
      ".env",
      "bad\nname",
    ])
      assert.equal((await get(bad)).status, 400);
    for (const bad of ["symlink", "hardlink", "missing"])
      assert.equal((await get(bad)).status, 404);
    const response = await get(name);
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("content-disposition"),
      "attachment; filename*=UTF-8''" + encodeURIComponent(name),
    );
    assert.equal(await response.text(), "OK");
  } finally {
    server.close();
    await rm(root, { recursive: true });
  }
});
