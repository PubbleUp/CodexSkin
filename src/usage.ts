// @author PubbleUp
import { standard, type Rates } from "./modelPrices";
export { standard, catalog } from "./modelPrices";
export type Usage = {
  input: number;
  output: number;
  cached: number | null;
  reasoning: number | null;
};
export type Sample = {
  record: {
    end_unix_ms: number;
    status?: number | null;
    reason: string;
    duration_ms?: number;
    headers_ms?: number;
    first_ms?: number;
    last_ms?: number;
  };
  thread: string;
  effort?: string;
  turn: string;
  model: string;
  provider: string;
  project: string;
  usage: Usage | null;
  source: string;
};
export type Entry = Sample & {
  at: number;
  ok: boolean | null;
  retry: boolean;
  cost: number | null;
  measured: boolean;
};
export type Price = {
  model: string;
  input: number;
  output: number;
  cached: number;
  month: number;
  tokens: number;
};
export type Config = {
  prices: Price[];
  day: number;
  month: number;
  tokens: number;
};
export type Snapshot = {
  rows: Sample[];
  projects: Record<string, string>;
  threadCreatedAt?: Record<string, number>;
  diagnostics: boolean;
  truncated: boolean;
  skipped: number;
  config: Partial<Config>;
};
export const day = (at: number) =>
  new Date(at + 28800000).toISOString().slice(0, 10);
export const start = (date: string) => Date.parse(date + "T00:00:00+08:00");
export const hour = (at: number) => new Date(at + 28800000).getUTCHours();
export const reason: Record<string, string> = {
  headers_timeout: "响应头超时",
  connect_error: "连接失败",
  send_error: "发送失败",
  http_error: "上游异常",
  first_timeout: "首个事件超时",
  idle_timeout: "流空闲超时",
  read_error: "读取失败",
  early_eof: "提前断开",
  event_error: "上游失败事件",
  completed: "已完成",
  done: "已结束",
  finished: "已结束",
  cancelled: "取消",
  usage: "用量记录",
  headers: "收到响应头",
};
export function cost(u: Usage | null, p?: Rates) {
  if (!u || !p || (u.cached == null && p.input !== p.cached)) return null;
  return (
    ((u.input - (u.cached ?? 0)) * p.input +
      (u.cached ?? 0) * p.cached +
      u.output * p.output) /
    1e6
  );
}
export function groups<T>(rows: T[], key: (r: T) => string) {
  const m = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(row);
  }
  return m;
}
function close(
  rows: Entry[],
  at: number,
  margin: number,
  match: (e: Entry) => boolean,
) {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].at < at - margin) lo = mid + 1;
    else hi = mid;
  }
  let found: Entry | undefined;
  for (let i = lo; i < rows.length && rows[i].at <= at + margin; i++) {
    const row = rows[i];
    if (!match(row)) continue;
    if (found) return;
    found = row;
  }
  return found;
}
function link(a: Entry, b: Entry) {
  if (!a.thread) a.thread = b.thread;
  if (!a.turn) a.turn = b.turn;
  if (!a.model) a.model = b.model;
  if (!a.effort) a.effort = b.effort;
  if (!a.provider) a.provider = b.provider;
  if (!a.project) a.project = b.project;
  if (!a.usage) a.usage = b.usage;
  else if (
    a.usage.cached == null &&
    b.usage?.cached != null &&
    a.usage.input === b.usage.input &&
    a.usage.output === b.usage.output
  ) {
    a.usage = { ...a.usage, cached: b.usage.cached };
  }
}
export function merge(data: Snapshot, config: Config) {
  const rows = data.rows
    .map((s): Entry => ({
      ...s,
      at: s.record.end_unix_ms,
      measured: s.source === "gateway" || s.source === "legacy",
      cost: null,
      retry: false,
      ok: ["completed", "done", "finished"].includes(s.record.reason)
        ? true
        : ["cancelled", "headers", "usage"].includes(s.record.reason)
          ? null
          : false,
    }))
    .sort((a, b) => a.at - b.at);
  const gw = rows.filter((r) => r.source === "gateway");
  const exact = new Set(
    gw.map((r) => [r.at, r.record.duration_ms, r.record.status].join("/")),
  );
  const calls = gw
    .concat(
      rows.filter(
        (r) =>
          r.source === "legacy" &&
          !exact.has([r.at, r.record.duration_ms, r.record.status].join("/")),
      ),
    )
    .sort((a, b) => a.at - b.at);
  const headers = calls
    .map((r) => ({
      ...r,
      origin: r,
      at:
        r.at -
        (r.record.duration_ms ?? 0) +
        (r.record.headers_ms ?? r.record.duration_ms ?? 0),
    }))
    .sort((a, b) => a.at - b.at);
  const seen = new Set<Entry>();
  const others: Entry[] = [];
  const compatible = (a: Entry, b: Entry) =>
    (!a.thread || !b.thread || a.thread === b.thread) &&
    (!a.turn || !b.turn || a.turn === b.turn);
  for (const r of rows.filter((r) => r.source === "http")) {
    const h = close(
      headers,
      r.at,
      350,
      (x) =>
        !seen.has(x) && compatible(x, r) && x.record.status === r.record.status,
    ) as (typeof headers)[number] | undefined;
    if (h) {
      seen.add(h);
      link(h.origin, r);
    } else others.push(r);
  }
  const byTurn = groups(
    others.filter((r) => r.ok === null),
    (r) => r.thread + "/" + r.turn,
  );
  // History may enrich an actual request, but never creates a billable row.
  const used = new Set<Entry>();
  const usageKey = (r: Entry) =>
    JSON.stringify([r.thread, r.turn, r.model, r.usage?.input, r.usage?.output]);
  const metered = groups(
    calls.filter((x) => x.ok && x.thread && x.turn && x.model && x.usage),
    usageKey,
  );
  for (const list of byTurn.values()) list.reverse();
  for (const r of rows) {
    if (r.source !== "history" || !r.usage) continue;
    const exact = metered.get(usageKey(r));
    if (exact) {
      // Even a late or ambiguous duplicate must not fill another request.
      if (exact.length === 1) link(exact[0], r);
      continue;
    }
    const match = close(
      calls,
      r.at,
      2500,
      (x) =>
        !used.has(x) &&
        x.ok === true &&
        compatible(x, r) &&
        (!x.model || !r.model || x.model === r.model) &&
        (x.usage
          ? x.usage.input === r.usage?.input &&
            x.usage.output === r.usage?.output
          : !!x.thread),
    );
    if (match) {
      link(match, r);
      used.add(match);
      continue;
    }
    if (!r.thread || !r.turn) continue;
    const http = byTurn.get(r.thread + "/" + r.turn)?.find(
      (x) => !used.has(x) && !x.usage && (!x.model || !r.model || x.model === r.model) &&
        x.at <= r.at + 350 && x.at >= r.at - 3600000,
    );
    if (http) {
      link(http, r);
      http.ok = true;
      http.record = { ...http.record, reason: "completed" };
      used.add(http);
    }
  }
  const out = calls.concat(others).sort((a, b) => a.at - b.at);
  const turnEfforts = new Map<string, string>();
  for (const r of rows) {
    if (r.source !== "history" || !r.effort || !r.thread || !r.turn) continue;
    const key = r.thread + "/" + r.turn;
    const previous = turnEfforts.get(key);
    turnEfforts.set(key, previous === undefined || previous === r.effort ? r.effort : "");
  }
  const prev = new Map<string, Entry>(),
    prices = new Map(config.prices.map((p) => [p.model, p]));
  for (const e of out) {
    if (!e.effort && e.thread && e.turn) e.effort = turnEfforts.get(e.thread + "/" + e.turn);
    e.project = e.project || data.projects[e.thread] || "";
    e.cost = cost(
      e.usage,
      prices.get(e.model) ?? standard(e.model, e.usage?.input ?? 0),
    );
    if (e.turn && e.thread && e.source !== "history") {
      const k = e.thread + "/" + e.turn,
        last = prev.get(k);
      e.retry =
        !!last &&
        last.ok === false &&
        e.at - (e.record.duration_ms ?? 0) >= last.at - 350 &&
        e.at - (e.record.duration_ms ?? 0) - last.at < 120000;
      prev.set(k, e);
    }
  }
  return out.reverse();
}
export const sum = (rows: Entry[], value: (e: Entry) => number) =>
  rows.reduce((s, e) => s + value(e), 0);
export function cacheRate(u: Usage | null) {
  return u &&
    u.input > 0 &&
    u.cached != null &&
    u.cached >= 0 &&
    u.cached <= u.input
    ? u.cached / u.input
    : null;
}
export function stats(rows: Entry[]) {
  const calls = rows.filter((r) => r.source !== "history"),
    ok = calls.filter((r) => r.ok === true).length,
    fail = calls.filter((r) => r.ok === false);
  const metered = rows.filter((r) => r.usage),
    priced = metered.filter((e) => e.cost != null);
  const input = sum(metered, (r) => r.usage!.input),
    output = sum(metered, (r) => r.usage!.output);
  const cache = metered.filter((r) => cacheRate(r.usage) != null),
    cacheInput = sum(cache, (r) => r.usage!.input),
    cached = sum(cache, (r) => r.usage!.cached!);
  const first = calls
    .filter((r) => r.ok && r.record.first_ms != null)
    .map((r) => r.record.first_ms!)
    .sort((a, b) => a - b);
  const streams = calls.filter(
    (r) =>
      r.ok &&
      r.usage &&
      r.record.last_ms != null &&
      r.record.first_ms != null &&
      r.record.last_ms - r.record.first_ms > 0,
  );
  const duration = calls.filter((r) => r.record.duration_ms != null);
  return {
    calls: calls.length,
    ok,
    failed: fail.length,
    success: ok + fail.length ? ok / (ok + fail.length) : null,
    retries: calls.filter((r) => r.retry).length,
    turns: new Set(rows.filter((e) => e.turn).map((e) => e.turn)).size,
    threads: new Set(rows.filter((e) => e.thread).map((e) => e.thread)).size,
    tokens: metered.length ? input + output : null,
    input,
    output,
    cached: cache.length ? cached : null,
    cacheInput,
    cacheSamples: cache.length,
    cacheMissing: metered.length - cache.length,
    cacheRate: cacheInput > 0 ? cached / cacheInput : null,
    reasoning: metered.some((r) => r.usage!.reasoning != null)
      ? sum(metered, (r) => r.usage!.reasoning ?? 0)
      : null,
    cost: priced.length ? sum(priced, (r) => r.cost!) : null,
    unpriced: metered.length - priced.length,
    missing: rows.filter((e) => !e.usage && e.ok !== false).length,
    wait: duration.length ? sum(duration, (r) => r.record.duration_ms!) : null,
    lost: fail.some((e) => e.record.duration_ms != null)
      ? sum(fail, (r) => r.record.duration_ms ?? 0)
      : null,
    first: first.length ? first.reduce((a, b) => a + b) / first.length : null,
    p95: first.length ? first[Math.ceil(first.length * 0.95) - 1] : null,
    speed: streams.length
      ? (1000 * sum(streams, (r) => r.usage!.output)) /
        sum(streams, (r) => r.record.last_ms! - r.record.first_ms!)
      : null,
  };
}
export function warnings(rows: Entry[], cfg: Config, today: string) {
  const month = rows.filter((e) => day(e.at).slice(0, 7) === today.slice(0, 7)),
    result: string[] = [];
  function check(name: string, value: number | null, max: number) {
    if (value == null || !(max > 0)) return;
    const percent = Math.floor((100 * value) / max);
    if (percent >= 80)
      result.push(
        name +
          "已用 " +
          percent +
          "%" +
          (percent >= 100 ? "，已达上限" : percent >= 90 ? "，接近上限" : ""),
      );
  }
  const now = stats(month);
  check(
    "今日费用",
    stats(month.filter((e) => day(e.at) === today)).cost,
    cfg.day,
  );
  check("本月费用", now.cost, cfg.month);
  check("本月 Token", now.tokens, cfg.tokens);
  for (const p of cfg.prices) {
    const s = stats(month.filter((e) => e.model === p.model));
    check(p.model + " 月费用", s.cost, p.month);
    check(p.model + " 月 Token", s.tokens, p.tokens);
  }
  return result;
}
