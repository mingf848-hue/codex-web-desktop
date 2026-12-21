// One initial snapshot, then only the changed item or new text. A slow
// connection catches up with a snapshot on drain instead of queuing tokens.
export function liveUpdates(active, requests) {
  const listeners = new Map();
  const prompts = (thread) =>
    [...requests.values()].filter((a) => a.thread === thread);
  const snapshot = (thread) => ({
    live: active.get(thread),
    requests: prompts(thread),
  });
  function notify(thread, event) {
    for (const emit of listeners.get(thread) || []) emit(event);
  }
  function subscribe(res, { id, turn, incremental }) {
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-store, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    let dirty = false,
      timer;
    const set = listeners.get(id) || new Set();
    listeners.set(id, set);
    function emit(event) {
      if (res.destroyed || res.writableEnded) return;
      if (!turn || active.get(id)?.id !== turn) {
        cleanup();
        res.end('{"refresh":true}\n');
        return;
      }
      if (dirty || res.writableNeedDrain) {
        dirty = true;
        return;
      }
      if (!incremental && event) {
        timer ??= setTimeout(() => {
          timer = null;
          emit();
        }, 100);
        return;
      }
      const payload = event?.prompts
        ? { requests: prompts(id) }
        : event || snapshot(id);
      res.write(JSON.stringify(payload) + "\n");
    }
    function drain() {
      if (dirty) {
        dirty = false;
        emit();
      }
    }
    const heartbeat = setInterval(
      () => emit(incremental ? { ping: true } : undefined),
      10000,
    );
    // Reopen through the authenticated HTTP route periodically, including
    // when the user has logged out in a different tab.
    const renew = setTimeout(() => {
      cleanup();
      if (!res.destroyed && !res.writableEnded) res.end();
    }, 30000);
    function cleanup() {
      set.delete(emit);
      if (!set.size) listeners.delete(id);
      clearInterval(heartbeat);
      clearTimeout(renew);
      clearTimeout(timer);
      res.off("drain", drain);
      res.off("close", cleanup);
    }
    res.on("drain", drain);
    res.once("close", cleanup);
    set.add(emit);
    emit();
  }
  return { subscribe, notify, snapshot };
}

export function userPrompt({ id, params: p }) {
  if (
    !p?.threadId ||
    !p.turnId ||
    !Array.isArray(p.questions) ||
    !p.questions.length
  )
    return;
  const keys = new Set();
  for (const q of p.questions) {
    if (
      !q ||
      typeof q.id !== "string" ||
      keys.has(q.id) ||
      typeof q.question !== "string"
    )
      return;
    keys.add(q.id);
  }
  return {
    kind: "input",
    id,
    thread: p.threadId,
    turn: p.turnId,
    questions: p.questions,
  };
}

export function userReply(prompt, body) {
  if (
    !prompt ||
    prompt.kind !== "input" ||
    prompt.thread !== body.thread ||
    prompt.turn !== body.turn
  )
    throw Error("问题已失效，请查看最新消息");
  const values = body.values;
  if (!Array.isArray(values) || values.length !== prompt.questions.length)
    throw Error("请完整回答问题");
  const answers = Object.create(null);
  prompt.questions.forEach((q, index) => {
    const value = values[index];
    if (typeof value !== "string" || !value.trim())
      throw Error("请先选择或填写答案");
    answers[q.id] = { answers: [value] };
  });
  return { id: prompt.id, result: { answers } };
}
