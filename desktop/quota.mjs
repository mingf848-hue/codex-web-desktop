import { createReadStream } from "node:fs";
import { realpath } from "node:fs/promises";
import { createInterface } from "node:readline";

// This host's Codex daemon formats retry hints in UTC, sometimes omitting
// the date. Use the failed turn's clock, never today's date or browser zone.
export function retryAt(turn) {
  const match = turn.error.message?.match(
    /try again at (?:([A-Za-z]{3,9}) (\d{1,2})(?:st|nd|rd|th)?, (\d{4}) )?(\d{1,2}):(\d{2}) (AM|PM)/i,
  );
  if (!match) return null;
  const [, month, day, year, hour, minute, ampm] = match;
  const reference = turn.completedAt ?? turn.startedAt;
  if (!month && !reference) return null;
  const date = new Date(
    month
      ? Date.parse(month + " " + day + ", " + year + " UTC")
      : reference * 1000,
  );
  date.setUTCHours(
    (Number(hour) % 12) + (ampm.toUpperCase() === "PM" ? 12 : 0),
    Number(minute),
    0,
    0,
  );
  if (!Number.isFinite(+date)) return null;
  if (!month && +date / 1000 + 60 <= reference)
    date.setUTCDate(date.getUTCDate() + 1);
  return +date / 1000;
}

export function selectLimits(turn, windows) {
  const retry = retryAt(turn);
  const matching = windows.filter(
    (w) => retry && Math.floor(w.resetsAt / 60) * 60 === retry,
  );
  if (matching.length)
    return windows.filter(
      (w) =>
        matching.includes(w) ||
        (w.usedPercent >= 100 && w.resetsAt >= turn.completedAt),
    );
  if (retry) return [{ resetsAt: retry }];
  return windows.filter((w) => w.usedPercent >= 100);
}

// The turns API omits quota windows. Only inspect usage events in the
// daemon-selected rollout, and only return matching reset times and periods.
async function readSnapshots(file, wanted) {
  const snapshots = new Map();
  const stream = createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let hasSnapshot = false,
    windows = [];
  try {
    for await (const line of lines) {
      if (
        !line.includes('"task_started"') &&
        !line.includes('"token_count"') &&
        !line.includes('"task_complete"')
      )
        continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry.type !== "event_msg") continue;
      const p = entry.payload;
      if (p.type === "task_started") hasSnapshot = false;
      if (p.type === "token_count" && p.rate_limits) {
        const { primary, secondary } = p.rate_limits;
        const values = [primary, secondary]
          .filter((w) => w?.window_minutes > 0)
          .map((w) => ({
            windowDurationMins: w.window_minutes,
            resetsAt: w.resets_at,
            usedPercent: w.used_percent,
          }));
        if (values.length) {
          windows = values;
          hasSnapshot = true;
        }
      }
      if (p.type === "task_complete" && wanted.has(p.turn_id)) {
        const turn = wanted.get(p.turn_id);
        // A rejected turn may have no snapshot. Only use an earlier
        // snapshot if its reset matches the explicit retry hint.
        const limits = selectLimits(
          turn,
          hasSnapshot
            ? windows
            : windows.filter(
                (w) => Math.floor(w.resetsAt / 60) * 60 === retryAt(turn),
              ),
        );
        snapshots.set(turn.id, limits);
        if (snapshots.size === wanted.size) break;
      }
    }
  } finally {
    stream.destroy();
  }
  return snapshots;
}

export async function addQuotaDetails(rpc, threadId, turns) {
  const failed = turns.filter(
    (t) => t.error?.codexErrorInfo === "usageLimitExceeded",
  );
  if (!failed.length) return;
  let snapshots = new Map();
  try {
    const { thread } = await rpc(
      "thread/read",
      { threadId, includeTurns: false },
      4000,
    );
    const path = await realpath(thread.path);
    if (
      thread.id === threadId &&
      /^\/home\/node\/\.codex\/(sessions|archived_sessions)\//.test(path) &&
      path.endsWith(".jsonl")
    ) {
      snapshots = await readSnapshots(
        path,
        new Map(failed.map((t) => [t.id, t])),
      );
    }
  } catch {
    // Optional history enrichment must not prevent the conversation opening.
    console.warn("Historical quota windows unavailable");
  }
  // A fresh rejection can precede the log flush. Only use a live window
  // if the error is recent and the reset agrees with the retry hint.
  const latest = failed.findLast(
    (t) => t.completedAt && Date.now() / 1000 - t.completedAt < 120,
  );
  if (latest && !snapshots.get(latest.id)?.some((w) => w.windowDurationMins)) {
    try {
      const data = await rpc("account/rateLimits/read", {}, 3000);
      const { primary, secondary } =
        data.rateLimitsByLimitId?.codex ?? data.rateLimits;
      const windows = [primary, secondary].filter(Boolean);
      if (retryAt(latest) || data.ordinaryUsageAllowed === false)
        snapshots.set(latest.id, selectLimits(latest, windows));
    } catch {
      // The error's own retry time is still usable offline.
    }
  }
  for (const turn of failed) {
    turn.error.limits = (snapshots.get(turn.id) ?? selectLimits(turn, [])).map(
      ({ windowDurationMins, resetsAt }) => ({ windowDurationMins, resetsAt }),
    );
  }
}
