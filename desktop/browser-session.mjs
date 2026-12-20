import { WebSocketServer, WebSocket } from "ws";
import { createConnection } from "node:net";
import { spawn } from "node:child_process";
import { Duplex } from "node:stream";
import { slug } from "./connector.mjs";

export function browserTransport(command) {
  if (!command) return createConnection("/run/codex-browser/channel");
  const proc = spawn(command, [], {
    stdio: ["pipe", "pipe", "ignore"],
    env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin" },
  });
  const stream = Duplex.from({ readable: proc.stdout, writable: proc.stdin });
  proc.on("error", (e) => stream.destroy(e));
  proc.on("exit", () => stream.destroy());
  stream.on("close", () => {
    proc.stdin.end();
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill();
    }, 2500).unref();
  });
  return stream;
}
export function attachBrowser(
  server,
  { authorized, origin, apps, command, connect = browserTransport },
) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 262144,
    perMessageDeflate: false,
  });
  let active;
  const stop = () => active?.terminate();
  server.on("upgrade", async (req, socket, head) => {
    if (req.url === "/desktop/device") return;
    socket.on("error", () => socket.destroy());
    try {
      const protocol = req.headers["sec-websocket-protocol"] || "";
      if (
        req.url !== "/desktop/browser" ||
        req.headers.origin !== origin ||
        !/^codex\.connector_[a-zA-Z0-9_-]+$/.test(protocol) ||
        !(await authorized(req))
      )
        return socket.destroy();
      const app = apps.find(protocol.slice(6));
      if (active || !app || !slug(app) || socket.destroyed)
        return socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => {
        active = ws;
        let io,
          alive = true;
        const lifetime = setTimeout(() => ws.terminate(), 600000);
        const pulse = setInterval(() => {
          if (!alive) return ws.terminate();
          alive = false;
          ws.ping();
        }, 20000);
        ws.on("pong", () => (alive = true));
        ws.on("error", () => ws.terminate());
        ws.once("close", () => {
          clearInterval(pulse);
          clearTimeout(lifetime);
          io?.end();
          io?.destroy();
          if (active === ws) active = null;
        });
        try {
          io = connect(command);
          io.on("error", () => ws.terminate());
          io.on("close", () => ws.close());
          io.on("end", () => ws.close());
          io.write(app.link + "\n");
          io.on("data", (data) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            if (ws.bufferedAmount > 8 * 1024 * 1024) return ws.terminate();
            ws.send(data, { binary: true });
          });
          ws.on("message", (data, binary) => {
            if (!binary || io.writableLength > 524288) return ws.terminate();
            io.write(data);
          });
        } catch {
          ws.terminate();
        }
      });
    } catch {
      socket.destroy();
    }
  });
  return stop;
}
