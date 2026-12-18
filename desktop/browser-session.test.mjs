import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Duplex } from "node:stream";
import { once } from "node:events";
import WebSocket from "ws";
import { attachBrowser } from "./browser-session.mjs";
test("browser stream requires an authenticated same-origin session and catalog ID; closing it closes the channel", async (t) => {
  const server = http.createServer();
  const origin = "https://example.test";
  const row = {
    id: "connector_sample",
    link: "https://chatgpt.com/apps/example/connector_sample",
  };
  let count = 0,
    io;
  const chunks = [];
  const stop = attachBrowser(server, {
    origin,
    authorized: (req) => req.headers.cookie === "sample=ok",
    apps: { find: (id) => (id === row.id ? row : null) },
    connect() {
      count++;
      io = new Duplex({
        read() {},
        write(data, enc, cb) {
          chunks.push(data.toString());
          cb();
        },
      });
      return io;
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    stop();
    server.close();
  });
  const url = "ws://127.0.0.1:" + server.address().port + "/desktop/browser";
  function open(site = origin, cookie = "sample=ok", id = row.id) {
    const ws = new WebSocket(url, "codex." + id, {
      origin: site,
      headers: { cookie },
      handshakeTimeout: 2000,
    });
    return once(ws, "open").then(() => ws);
  }
  await assert.rejects(open(origin, ""));
  await assert.rejects(open("https://other.test"));
  await assert.rejects(open(origin, "sample=ok", "connector_other"));
  assert.equal(count, 0);
  const first = await open();
  assert.equal(chunks[0], row.link + "\n");
  await assert.rejects(open());
  assert.equal(count, 1);
  const closed = once(io, "close");
  first.terminate();
  await closed;
  assert(io.destroyed);
});
