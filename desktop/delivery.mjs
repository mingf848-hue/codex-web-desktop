import { resolveMentions } from "./mentions.mjs";
import { createHash, randomUUID } from "node:crypto";

export function writerConflict(e) {
  return /already has an active writer/i.test(e.message);
}

// A missing reply is not evidence that a turn failed. Keep only receipts and
// payload digests here, never the original text or image data.
export function createDelivery({
  rpc,
  projects,
  active,
  opened,
  resume,
  resolveFiles,
  mentions,
}) {
  const receipts = new Map();

  async function lookup(id, requestId) {
    if (!id) return;
    const { data } = await rpc(
      "thread/turns/list",
      {
        threadId: id,
        limit: 3,
        itemsView: "full",
      },
      5000,
    );
    for (const turn of data) {
      const users = turn.items.filter((i) => i.type === "userMessage");
      const index = users.findIndex((i) => i.clientId === requestId);
      if (index >= 0) return { id, turn: turn.id, steered: index > 0 };
    }
  }

  async function open(id) {
    if (opened.has(id)) return id;
    try {
      await resume(id);
      return id;
    } catch (e) {
      if (!writerConflict(e)) throw e;
      // Only fork when a separate writer refused the resume, before any
      // user input was submitted. Never interrupt or unlock the other CLI.
      const { thread } = await rpc("thread/fork", {
        threadId: id,
        excludeTurns: true,
      });
      opened.add(thread.id);
      console.info("Continued a locked thread in a fork");
      return thread.id;
    }
  }

  async function submit(
    { id, cwd, text, images = [], uploads = [], model, effort, targetTurn },
    requestId,
  ) {
    const references = await resolveMentions(text, () => mentions(cwd));
    const attachments = uploads.length ? await resolveFiles(uploads) : [];
    if (attachments.length) {
      text = [
        text,
        "网页上传的附件（本机路径，保留 12 小时）：",
        ...attachments.map((a) => a.file),
      ]
        .filter(Boolean)
        .join("\n");
    }
    const source = id;
    if (!id) {
      if (!(await projects()).includes(cwd)) throw Error("请选择工作目录");
      id = (await rpc("thread/start", { cwd })).thread.id;
      opened.add(id);
    } else id = await open(id);
    const receipt = (result) =>
      source && source !== id ? { ...result, forked: true } : result;

    const params = {
      clientUserMessageId: requestId,
      input: [
        { type: "text", text, text_elements: [] },
        ...references,
        ...attachments
          .filter(
            (a) =>
              a.size <= 9 * 1024 * 1024 &&
              /\.(png|jpe?g|webp|gif)$/i.test(a.file),
          )
          .map((a) => ({ type: "localImage", path: a.file })),
        ...images
          .filter((url) => /^data:image\/(png|jpeg|webp|gif);base64,/.test(url))
          .map((url) => ({ type: "image", url })),
      ],
    };

    // Only a definite rejection can trigger a second write. A timed-out
    // turn/start or turn/steer may already have executed.
    for (let attempt = 0; ; attempt++) {
      const current = active.get(id);
      if (current && targetTurn && targetTurn !== current.id)
        throw Error("任务已切换，请确认后重新发送");
      try {
        if (current) {
          const result = await rpc("turn/steer", {
            threadId: id,
            ...params,
            expectedTurnId: current.id,
          });
          return receipt({ id, turn: result.turnId, steered: true });
        }
        const result = await rpc("turn/start", {
          threadId: id,
          ...params,
          model: model || undefined,
          effort: effort || undefined,
        });
        return receipt({ id, turn: result.turn.id });
      } catch (e) {
        if (e.code === "RPC_TIMEOUT") {
          const found = await lookup(id, requestId).catch(() => null);
          if (found) return receipt(found);
          throw e;
        }
        if (/^cannot steer a (review|compact) turn\b/i.test(e.message)) {
          // These turn types reject input. The browser can wait for idle
          // without holding a write request open or losing queued messages.
          return receipt({ id, waitForIdle: true });
        }
        if (attempt) throw e;
        if (current && /^no active turn to steer\b/i.test(e.message)) {
          targetTurn = current.id;
          if (active.get(id) === current) active.delete(id);
        } else if (/^thread not found:/i.test(e.message)) {
          opened.delete(id);
          if (active.get(id) === current) active.delete(id);
          id = await open(id);
        } else throw e;
      }
    }
  }

  return async (body) => {
    const requestId = body.requestId ?? randomUUID();
    if (typeof requestId !== "string" || !/^[\da-f-]{36}$/i.test(requestId))
      throw Error("无效消息编号");
    const saved = receipts.get(requestId);
    if (body.op === "delivery") {
      if (saved) return saved.result;
      // The web process may have restarted since the POST.
      return (await lookup(body.id, requestId)) || { unknown: true };
    }
    const digest = createHash("sha256")
      .update(JSON.stringify(body))
      .digest("hex");
    if (saved) {
      if (digest !== saved.digest) throw Error("消息编号已被使用");
      return saved.result;
    }
    const result = submit(body, requestId);
    receipts.set(requestId, { digest, result });
    setTimeout(() => receipts.delete(requestId), 10 * 60_000).unref();
    return result;
  };
}
