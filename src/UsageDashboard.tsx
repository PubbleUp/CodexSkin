// @author PubbleUp
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState, useMemo, useRef, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  RefreshCw,
  ArrowRight,
  Plus,
  Trash2,
  Activity,
  Coins,
  Timer,
  Layers3,
} from "lucide-react";
import {
  day,
  cacheRate,
  start,
  hour,
  stats,
  groups,
  merge,
  warnings,
  reason,
  type Snapshot,
  type Config,
  type Entry,
  type Price,
} from "./usage";
import { catalog, preset } from "./modelPrices";
import "./usage.css";
const api = <T,>(action: string, data: unknown = {}) =>
  invoke<T>("api", { action, data });
const tabs = [
  "数据概览",
  "模型分析",
  "项目分析",
  "会话分析",
  "请求记录",
  "异常分析",
  "每日简报",
  "费用与预算",
  "备用线路",
];
const empty: Config = { prices: [], day: 0, month: 0, tokens: 0 };
const num = (n?: number | null) =>
  n == null ? "—" : n.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
const money = (n: number | null) =>
  n == null ? "—" : "$" + n.toFixed(n > 0 && n < 1 ? 4 : 2);
const pct = (n: number | null) => (n == null ? "—" : num(n * 100) + "%");
const sec = (n?: number | null) => (n == null ? "—" : num(n / 1000) + " 秒");
const stamp = (t: number) =>
  new Date(t + 28800000).toISOString().slice(5, 19).replace("T", " ");
const name = (s: string) => s || "未关联";
function ThreadTime({ id, created }: { id: string; created: Snapshot["threadCreatedAt"] }) {
  const at = created?.[id];
  if (!at || !Number.isFinite(at) || at > 8.63e15 || at < 0) {
    return <span className="ua-thread">{!id || id === "未关联" ? "未关联" : "时间未知"}</span>;
  }
  const full = new Date(at + 28800000).toISOString().slice(0, 19).replace("T", " ");
  return <span className="ua-thread" title={full + "（上海时间）"}>{full.slice(5)}</span>;
}
const sorted = (arr: Entry[], key: (e: Entry) => string) =>
  [...groups(arr, key)].sort((a, b) => b[1].length - a[1].length);
const health = (rows: Entry[]) => {
  const s = stats(rows);
  return s.success == null
    ? "样本不足"
    : s.failed >= 3 && s.success < 0.5
      ? "持续异常"
      : s.success < 0.9
        ? "频繁失败"
        : s.success < 0.98 || (s.first ?? 0) > 10000
          ? "性能下降"
          : "正常";
};
function Card({
  title,
  children,
  aside,
}: {
  title: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <section className="ua-card">
      <div className="ua-title">
        <h3>{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}
function Table({ heads, rows }: { heads: string[]; rows: ReactNode[][] }) {
  const [limit, set] = useState(40);
  return rows.length ? (
    <>
      <div className="ua-scroll">
        <table>
          <thead>
            <tr>
              {heads.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((line, i) => (
              <tr key={i}>
                {line.map((v, j) => (
                  <td key={j}>{v}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {limit < rows.length && (
        <button type="button" onClick={() => set(limit + 60)}>
          再显示 60 条
        </button>
      )}
    </>
  ) : (
    <small>所选范围暂无记录</small>
  );
}
function Timeline({ rows, created }: { rows: Entry[]; created: Snapshot["threadCreatedAt"] }) {
  const [filter, set] = useState("全部");
  const visible = rows.filter(
    (r) =>
      filter === "全部" ||
      (filter === "失败"
        ? r.ok === false
        : filter === "重试"
          ? r.retry
          : r.usage),
  );
  return (
    <Card
      title={"请求时间线 · " + visible.length}
      aside={
        <select
          aria-label="请求类型"
          value={filter}
          onChange={(e) => set(e.target.value)}
        >
          {["全部", "失败", "重试", "有用量"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      }
    >
      <Table
        heads={[
          "结束时间",
          "模型 / 线路",
          "思考等级",
          "状态",
          "首事件",
          "耗时",
          "Token",
          "缓存命中率",
          "预估费用",
          "会话创建时间",
        ]}
        rows={visible.map((e) => [
          <span title={day(e.at)}>{stamp(e.at)}</span>,
          <>
            {name(e.model)}
            <small>{name(e.provider)}</small>
          </>,
          e.effort || "—",
          <span className={e.ok === false ? "ua-bad" : e.ok ? "ua-good" : ""}>
            {e.retry ? "重试 · " : ""}
            {e.record.status} {reason[e.record.reason] || "未知"}
            <small>
              {
                {
                  http: "诊断记录",
                  legacy: "网关日志",
                  gateway: "本地网关",
                }[e.source]
              }
            </small>
          </span>,
          sec(e.ok === false ? null : e.record.first_ms),
          sec(e.record.duration_ms),
          num(e.usage ? e.usage.input + e.usage.output : null),
          <span
            title={
              "缓存读取 " +
              num(e.usage?.cached) +
              " / 输入 " +
              num(e.usage?.input)
            }
          >
            {pct(cacheRate(e.usage))}
          </span>,
          money(e.cost),
          <ThreadTime id={e.thread} created={created} />,
        ])}
      />
      <small>
        按结束时间倒序排列。仅有响应头的记录按收到响应头的时间展示。重试由同一轮失败后的相邻请求推断。
      </small>
    </Card>
  );
}
function Overview({
  rows,
  from,
  to,
  jump,
}: {
  rows: Entry[];
  from: string;
  to: string;
  jump: (tab: number) => void;
}) {
  const s = stats(rows);
  const [unit, setUnit] = useState("日");
  const dateKey = (t: number) => {
    const d = day(t);
    if (from === to) return String(hour(t)).padStart(2, "0") + " 时";
    if (unit === "月") return d.slice(0, 7);
    if (unit === "周")
      return day(
        start(d) -
          ((new Date(start(d) + 28800000).getUTCDay() + 6) % 7) * 86400000,
      );
    return d;
  };
  const buckets = groups(rows, (e) => dateKey(e.at));
  const axis = new Set<string>();
  if (from === to) {
    for (let i = 0; i < 24; i++) axis.add(String(i).padStart(2, "0") + " 时");
  } else
    for (let t = start(from); t <= start(to); t += 86400000)
      axis.add(dateKey(t));
  const bars = [...axis].map((k) => [k, stats(buckets.get(k) || [])] as const);
  const peak = Math.max(1, ...bars.map(([, v]) => v.tokens ?? 0));
  const models = sorted(rows, (e) => name(e.model))
    .map(([k, v]) => [k, stats(v).tokens] as const)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
    .slice(0, 6);
  const hours = groups(rows, (e) => String(hour(e.at)));
  const high = Math.max(1, ...[...hours.values()].map((v) => v.length));
  return (
    <>
      <div className="ua-metrics">
        {[
          [
            Activity,
            "HTTP 请求",
            num(s.calls),
            num(s.turns) + " 轮 · " + s.retries + " 次疑似重试",
          ],
          [
            Layers3,
            "Token 用量",
            num(s.tokens),
            "缓存命中率 " + pct(s.cacheRate),
          ],
          [
            Coins,
            "预估费用",
            money(s.cost),
            s.unpriced
              ? "缺少计价信息 " + s.unpriced + " 条"
              : "按当前单价估算",
          ],
          [
            Timer,
            "成功率",
            pct(s.success),
            s.failed + " 次失败 · 耗时 " + sec(s.lost),
          ],
        ].map(([Icon, k, v, detail], i) => {
          const I = Icon as typeof Activity;
          return (
            <button key={i} onClick={() => jump([4, 1, 7, 5][i])}>
              <span>
                <I size={15} />
                {String(k)}
              </span>
              <strong>{String(v)}</strong>
              <small>{String(detail)}</small>
            </button>
          );
        })}
      </div>
      <div className="ua-pair">
        <Card
          title="Token 使用趋势"
          aside={
            from !== to ? (
              <select
                aria-label="趋势粒度"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
              >
                {["日", "周", "月"].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            ) : (
              <small>按小时</small>
            )
          }
        >
          <div className="ua-legend">
            <i />
            输入 <i />
            输出 <span>峰值 {num(peak === 1 && !s.tokens ? null : peak)}</span>
          </div>
          <div className="ua-chart">
            {bars.map(([k, v]) => (
              <div
                className="ua-column"
                key={k}
                title={
                  k +
                  " · 输入 " +
                  num(v.tokens == null ? null : v.input) +
                  " · 输出 " +
                  num(v.tokens == null ? null : v.output) +
                  " · " +
                  v.calls +
                  " 次请求"
                }
              >
                <i style={{ height: (v.input / peak) * 100 + "%" }} />
                <i style={{ height: (v.output / peak) * 100 + "%" }} />
              </div>
            ))}
          </div>
          <div className="ua-title">
            <small>{bars[0]?.[0]}</small>
            <small>{bars.at(-1)?.[0]}</small>
          </div>
        </Card>
        <Card
          title="模型占比"
          aside={
            <button className="ua-link" onClick={() => jump(1)}>
              查看详情 <ArrowRight size={13} />
            </button>
          }
        >
          {models.map(([model, n]) => (
            <div className="ua-rank" key={model}>
              <div className="ua-title">
                <span>{model}</span>
                <small>
                  {pct(s.tokens && n != null ? n / s.tokens : null)}
                </small>
              </div>
              <progress value={n ?? 0} max={s.tokens || 1} />
            </div>
          ))}
          {!models.length && <small>暂无模型用量</small>}
        </Card>
      </div>
      <Card title="每小时活跃度" aside={<small>上海时间 · 按记录数</small>}>
        <div className="ua-heat">
          {Array.from({ length: 24 }, (_, h) => {
            const n = hours.get(String(h))?.length ?? 0;
            return (
              <div key={h} title={h + " 时 · " + n + " 条"}>
                <i style={{ opacity: 0.06 + (0.94 * n) / high }} />
                <small>{String(h).padStart(2, "0")}</small>
              </div>
            );
          })}
        </div>
      </Card>
      <Card
        title="用量构成"
        aside={<small>缓存命中率按缓存读取量 ÷ 已上报缓存的输入量计算</small>}
      >
        <div className="ua-rank">
          <div className="ua-title">
            <strong>缓存命中率 {pct(s.cacheRate)}</strong>
            <small>
              缓存读取 {num(s.cached)} / 可统计输入 {num(s.cacheInput || null)}{" "}
              Token · {s.cacheMissing} 条用量未计入
            </small>
          </div>
          {s.cacheRate != null && (
            <progress aria-label="缓存命中率" value={s.cacheRate} max={1} />
          )}
        </div>
        <Table
          heads={[
            "输入",
            "其中缓存",
            "缓存命中率",
            "输出",
            "其中推理",
            "平均首事件",
            "P95 首事件",
            "已记录耗时",
          ]}
          rows={[
            [
              num(s.tokens == null ? null : s.input),
              num(s.cached),
              pct(s.cacheRate),
              num(s.tokens == null ? null : s.output),
              num(s.reasoning),
              sec(s.first),
              sec(s.p95),
              sec(s.wait),
            ],
          ]}
        />
      </Card>
    </>
  );
}
function Report({ rows }: { rows: Entry[] }) {
  return (
    <>
      {[...groups(rows, (r) => day(r.at))]
        .slice(0, 366)
        .map(([date, items]) => {
          const s = stats(items),
            busy = sorted(
              items.filter((e) => e.ok === false),
              (r) => hour(r.at) + " 时",
            )[0];
          const top = sorted(
            items.filter((e) => e.usage),
            (e) => name(e.project),
          ).sort(
            (a, b) => (stats(b[1]).tokens ?? 0) - (stats(a[1]).tokens ?? 0),
          )[0];
          return (
            <Card
              key={date}
              title={date}
              aside={
                <small>
                  {s.threads} 个会话 · {s.turns} 轮
                </small>
              }
            >
              <p>
                {s.calls} 次 HTTP 请求，使用 {num(s.tokens)} Token，预估费用{" "}
                {money(s.cost)}。缓存命中率 {pct(s.cacheRate)}。
                {top &&
                  "用量最多的项目为 " +
                    top[0] +
                    "，共 " +
                    num(stats(top[1]).tokens) +
                    " Token。"}
              </p>
              <p>
                {s.failed
                  ? "失败 " +
                    s.failed +
                    " 次，失败耗时 " +
                    sec(s.lost) +
                    "，最集中的时段为 " +
                    busy?.[0] +
                    "。"
                  : "未记录到 HTTP 失败。"}
                {s.retries ? "推测重试 " + s.retries + " 次。" : ""}
                {s.unpriced || s.missing ? "用量或单价不完整。" : ""}
              </p>
            </Card>
          );
        })}
      {!rows.length && <small>暂无日报数据</small>}
    </>
  );
}
function Pricing({
  config,
  models,
  save,
}: {
  config: Config;
  models: string[];
  save: (c: Config) => Promise<void>;
}) {
  const [draft, set] = useState(config);
  const [msg, notice] = useState("");
  const [brand, filterBrand] = useState("gpt");
  function add(model: string) {
    const p = preset(model);
    set({
      ...draft,
      prices: [
        ...draft.prices,
        {
          model,
          input: p?.input ?? NaN,
          cached: p?.cached ?? NaN,
          output: p?.output ?? NaN,
          month: 0,
          tokens: 0,
        },
      ],
    });
    notice("修改后请保存设置");
  }
  function numeric(value: number, update: (n: number) => void, label: string) {
    return (
      <input
        aria-label={label}
        type="number"
        min="0"
        step="any"
        required
        value={Number.isFinite(value) ? value : ""}
        onChange={(e) => update(e.target.valueAsNumber)}
      />
    );
  }
  function change(i: number, patch: Partial<Price>) {
    set({
      ...draft,
      prices: draft.prices.map((p, j) => (j === i ? { ...p, ...patch } : p)),
    });
  }
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const names = draft.prices.map((p) => p.model.trim());
        if (names.some((n) => !n) || new Set(names).size !== names.length)
          return notice("模型名不能为空或重复");
        try {
          await save({
            ...draft,
            prices: draft.prices.map((p, i) => ({ ...p, model: names[i] })),
          });
          notice("费用设置已保存");
        } catch {
          notice("保存失败");
        }
      }}
    >
      <Card
        title="预算提醒"
        aside={<small>达到 80%、90%、100% 时提示，不中断请求</small>}
      >
        <div className="ua-form">
          {(["day", "month", "tokens"] as const).map((key, i) => (
            <label key={key}>
              {["每日费用 · USD", "每月费用 · USD", "每月 Token"][i]}
              {numeric(draft[key], (v) => set({ ...draft, [key]: v }), key)}
            </label>
          ))}
        </div>
        <small>预算填 0 表示关闭提醒。按上海时间的自然日和自然月统计。</small>
      </Card>
      <Card
        title="内置标准价"
        aside={<small>2027-01-01 · 美元 / 百万 Token</small>}
      >
        <div className="ua-tools">
          {[
            ["gpt", "GPT"],
            ["claude", "Claude"],
            ["gemini", "Gemini"],
          ].map(([id, title]) => (
            <button
              type="button"
              key={id}
              aria-pressed={brand === id}
              onClick={() => filterBrand(id)}
            >
              {title}
            </button>
          ))}
        </div>
        <Table
          heads={[
            "模型",
            "输入",
            "缓存读取",
            "输出",
            "长上下文 · 输入 / 缓存读取 / 输出",
            "操作",
          ]}
          rows={catalog
            .filter((p) => p.model.startsWith(brand))
            .map((p) => [
              p.model,
              "$" + p.input,
              "$" + p.cached,
              "$" + p.output,
              p.long
                ? "> " +
                  num(p.long.above) +
                  " · $" +
                  p.long.input +
                  " / $" +
                  p.long.cached +
                  " / $" +
                  p.long.output
                : "—",
              <button
                type="button"
                disabled={draft.prices.some((x) => x.model === p.model)}
                onClick={() => add(p.model)}
              >
                {draft.prices.some((x) => x.model === p.model)
                  ? "已自定义"
                  : "自定义"}
              </button>,
            ])}
        />
        <small>
          直接按标准文本价估算，单次输入含缓存，超过阈值时整次按长上下文价计费。未计缓存写入附加费、存储费、工具和加速等费用。
        </small>
      </Card>
      <Card
        title="自定义价格与模型预算"
        aside={
          <button
            type="button"
            onClick={() =>
              add(
                models.find((m) => !draft.prices.some((p) => p.model === m)) ||
                  "",
              )
            }
          >
            <Plus size={14} />
            添加模型
          </button>
        }
      >
        <datalist id="ua-models">
          {[...new Set([...models, ...catalog.map((p) => p.model)])].map(
            (m) => (
              <option key={m}>{m}</option>
            ),
          )}
        </datalist>
        <Table
          heads={[
            "模型",
            "输入",
            "缓存输入",
            "输出",
            "月费用预算",
            "月 Token 预算",
            "操作",
          ]}
          rows={draft.prices.map((p, i) => [
            <input
              aria-label="模型名称"
              required
              list="ua-models"
              value={p.model}
              onChange={(e) => change(i, { model: e.target.value })}
            />,
            ...(["input", "cached", "output", "month", "tokens"] as const).map(
              (k) => numeric(p[k], (n) => change(i, { [k]: n }), k),
            ),
            <button
              type="button"
              aria-label="移除单价"
              onClick={() =>
                set({
                  ...draft,
                  prices: draft.prices.filter((_, j) => i !== j),
                })
              }
            >
              <Trash2 size={14} />
            </button>,
          ])}
        />
        <small>
          自定义单价按完整模型名优先匹配，所有长度均使用该价格。删除并保存可恢复内置价。单价单位为美元
          / 百万
          Token。缓存输入从普通输入中扣除，推理包含在输出中。调整单价会重新估算历史费用。
        </small>
        <div className="ua-tools">
          <button className="ua-primary">保存设置</button>
          <span role="status">{msg}</span>
        </div>
      </Card>
    </form>
  );
}
type Route = { url: string; mode: string; threshold: number; cooldown: number };
type Gateway = {
  state: string;
  route?: { upstream: string };
  activity?: { standby?: { failed: number; remaining: number } };
};
function Standby({ gw }: { gw?: Gateway }) {
  const [cfg, set] = useState<Route>(),
    [key, secret] = useState(""),
    [msg, notice] = useState(""),
    [busy, lock] = useState(false);
  async function apply(data: unknown, done: string) {
    lock(true);
    try {
      set(await api<Route>("usage_route", data));
      secret("");
      notice(done);
    } catch (e) {
      notice(String(e));
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    void apply({}, "");
  }, []);
  const health = gw?.activity?.standby;
  return (
    <Card
      title="对话备用线路"
      aside={
        <small>
          {health
            ? "主线路连续失败 " +
              health.failed +
              " 次 · 冷却剩余 " +
              health.remaining +
              " 秒"
            : "当前网关未接入线路管理"}
        </small>
      }
    >
      <p>主线路　{gw?.route?.upstream || "未接管"}</p>
      <small>
        仅影响经过本地网关的 HTTP
        对话。启用后，后续符合条件的请求会把对话内容和工具结果发送给你指定的服务。请确认它可信并支持相同模型及
        Responses 协议。
      </small>
      {cfg && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void apply(
              { config: cfg, key },
              "线路设置已保存，将在下次符合条件的请求生效",
            );
          }}
        >
          <div className="ua-form">
            <label>
              策略
              <select
                value={cfg.mode}
                onChange={(e) => set({ ...cfg, mode: e.target.value })}
              >
                <option value="primary">仅主线路</option>
                <option value="manual">使用备用线路</option>
                <option value="auto">异常时自动切换</option>
              </select>
            </label>
            <label>
              连续失败次数
              <input
                required
                type="number"
                min="1"
                max="10"
                value={cfg.threshold}
                onChange={(e) => set({ ...cfg, threshold: +e.target.value })}
              />
            </label>
            <label>
              冷却秒数
              <input
                required
                type="number"
                min="10"
                max="3600"
                value={cfg.cooldown}
                onChange={(e) => set({ ...cfg, cooldown: +e.target.value })}
              />
            </label>
          </div>
          <div className="ua-form">
            <label>
              备用地址
              <input
                required
                type="url"
                placeholder="https://example.com/v1"
                value={cfg.url}
                onChange={(e) => set({ ...cfg, url: e.target.value })}
              />
            </label>
            <label>
              备用 API Key
              <input
                type="password"
                autoComplete="new-password"
                placeholder="留空保留原密钥"
                value={key}
                onChange={(e) => secret(e.target.value)}
              />
            </label>
          </div>
          <small>
            连续 5xx
            或流异常达到阈值后，下一个符合条件的请求走备用线路。冷却结束后恢复主线路。不会重发已提交的请求。带查询参数、压缩或续接状态头的请求沿用主线路。
          </small>
          <div className="ua-tools">
            <button disabled={busy} className="ua-primary">
              保存线路
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void apply({ clear: true }, "已清除备用线路和密钥")
              }
            >
              清除备用线路
            </button>
          </div>
        </form>
      )}
      <span role="status">{msg}</span>
    </Card>
  );
}

const DAY = 86400000;
function useUsageActivity(budget: boolean, enabled = true) {
  const [active, setActive] = useState(budget || !document.hidden);
  const [generation, update] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const visibility = () => setActive(!document.hidden);
    if (!budget) {
      visibility();
      document.addEventListener("visibilitychange", visibility);
    }
    const off = listen("usage-gateway-changed", () => update((n) => n + 1));
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      void off.then((stop) => stop()).catch(console.error);
    };
  }, [budget, enabled]);
  return { active, generation };
}

function subscribeUsage(load: () => Promise<void>, budget: boolean, status?: (label: string) => void) {
  let disposed = false, pending = false, dirty = false;
  let timer: number | undefined;
  let stop: (() => void) | undefined;
  async function run() {
    if (disposed || pending) return;
    dirty = false;
    pending = true;
    try {
      await load();
    } finally {
      pending = false;
      if (dirty && !disposed) schedule();
    }
  }
  function schedule() {
    if (disposed) return;
    dirty = true;
    if (pending || timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      void run();
    }, 200);
  }
  let id: string | null = null;
  function release() {
    stop?.();
    stop = undefined;
    if (id) void api("usage_watch", { stop: id }).catch(console.error);
    id = null;
  }
  async function startWatching() {
    try {
      stop = await listen("usage-changed", schedule);
      if (disposed) return release();
      const result = await api<string | null>("usage_watch", { budget });
      if (result === "disabled") return release();
      id = result;
      if (disposed) return release();
      if (!id) release();
      status?.(id ? "实时监听" : "网关未启用");
    } catch {
      release();
      if (disposed) return;
      status?.("监听失败，请手动刷新");
    }
    await run();
  }
  void startWatching();
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    release();
  };
}

export function UsageDashboard({ isolated }: { isolated: boolean }) {
  const [watchStatus, setWatchStatus] = useState("");
  const { active, generation } = useUsageActivity(false, !isolated);
  const today = day(Date.now());
  const [from, since] = useState(day(Date.now() - 6 * DAY)),
    [to, until] = useState(today),
    [tab, show] = useState(0);
  const [model, select] = useState(""),
    [project, scope] = useState(""),
    [thread, focus] = useState("");
  const [snapshot, set] = useState<Snapshot>(),
    [gw, gateway] = useState<Gateway>(),
    [error, notice] = useState(""),
    [busy, lock] = useState(false);
  const [cfg, config] = useState<Config>(empty),
    [updated, time] = useState(0);
  const [revision, refresh] = useState(0);
  const serial = useRef(0);
  const valid =
    from &&
    to &&
    from <= to &&
    to <= today &&
    start(to) - start(from) < 366 * DAY;
  useEffect(() => {
    if (isolated || !valid || !active) return;
    let live = true;
    setWatchStatus("");
    async function load() {
      const version = ++serial.current;
      lock(true);
      try {
        const data = await api<Snapshot>("usage_snapshot", {
          sync: true,
          from: Math.min(start(from), start(today.slice(0, 7) + "-01")) - DAY,
        });
        if (live && version === serial.current) {
          set(data);
          config({ ...empty, ...data.config });
          time(Date.now());
          notice("");
        }
        const current = await api<Gateway>("gateway_overview").catch(
          () => undefined,
        );
        if (live) gateway(current);
      } catch (e) {
        if (live) notice("读取失败，" + String(e));
      } finally {
        if (live) lock(false);
      }
    }
    const stop = subscribeUsage(load, false, setWatchStatus);
    return () => {
      live = false;
      stop();
    };
  }, [from, to, revision, isolated, today, valid, active, generation]);
  const all = useMemo(
    () => (snapshot ? merge(snapshot, cfg) : []),
    [snapshot, cfg],
  );
  const base = useMemo(
    () => all.filter((r) => r.at >= start(from) && r.at < start(to) + DAY),
    [all, from, to],
  );
  const models = [...new Set(all.map((e) => e.model).filter(Boolean))];
  const projects = [...new Set(base.map((e) => name(e.project)))];
  const rows = base.filter(
    (r) =>
      (!model || name(r.model) === model) &&
      (!project || name(r.project) === project) &&
      (!thread || name(r.thread) === thread),
  );
  const alerts = useMemo(() => warnings(all, cfg, today), [all, cfg, today]);
  const s = stats(rows);
  function reset() {
    select("");
    scope("");
    focus("");
  }
  function range(n: number) {
    since(day(Date.now() - (n - 1) * DAY));
    until(today);
    reset();
  }
  const period = tab < 7;
  const performance = (label: string, key: (e: Entry) => string) => (
    <Card title={label + "表现"}>
      <Table
        heads={[
          label,
          "健康度",
          "请求",
          "成功率",
          "缓存命中率",
          "疑似重试率",
          "平均首事件",
          "P95 首事件",
          "输出 t/s",
          "Token",
          "预估费用",
        ]}
        rows={sorted(rows, key).map(([k, v]) => {
          const t = stats(v);
          return [
            <button
              className="ua-link"
              onClick={() => {
                if (label === "模型") select(k);
                show(4);
              }}
              disabled={label !== "模型"}
            >
              {k}
            </button>,
            health(v),
            t.calls,
            pct(t.success),
            pct(t.cacheRate),
            pct(t.calls ? t.retries / t.calls : null),
            sec(t.first),
            sec(t.p95),
            num(t.speed),
            num(t.tokens),
            money(t.cost),
          ];
        })}
      />
    </Card>
  );
  if (isolated)
    return (
      <section>
        <h1>使用分析</h1>
        <small>隔离模式下不读取本机会话和网关数据。</small>
      </section>
    );
  return (
    <div className="ua">
      <header>
        <h1>使用分析</h1>
        <div className="ua-tools">
          <small>
            {busy
              ? "同步中…"
              : updated
                ? stamp(updated).slice(-8) + " 更新"
                : ""}
          </small>
          <small>{active && valid ? watchStatus : "监听已暂停"}</small>
          <button disabled={busy} onClick={() => refresh(revision + 1)}>
            <RefreshCw size={14} />
            刷新
          </button>
        </div>
      </header>
      <div className="ua-tabs">
        {tabs.map((v, i) => (
          <button
            key={i}
            aria-pressed={tab === i}
            onClick={() => {
              show(i);
              reset();
            }}
          >
            {v}
          </button>
        ))}
      </div>
      {period && (
        <div className="ua-tools">
          {[1, 7, 30].map((n) => (
            <button
              key={n}
              aria-pressed={
                from === day(Date.now() - (n - 1) * DAY) && to === today
              }
              onClick={() => range(n)}
            >
              {n === 1 ? "今天" : "近 " + n + " 天"}
            </button>
          ))}
          <input
            aria-label="开始日期"
            type="date"
            value={from}
            max={to}
            onChange={(e) => since(e.target.value)}
          />
          至
          <input
            aria-label="结束日期"
            type="date"
            max={today}
            min={from}
            value={to}
            onChange={(e) => until(e.target.value)}
          />
          <select
            aria-label="筛选模型"
            value={model}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">全部模型</option>
            {[...models, "未关联"].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          <select
            aria-label="筛选项目"
            value={project}
            onChange={(e) => {
              scope(e.target.value);
              focus("");
            }}
          >
            <option value="">全部项目</option>
            {projects.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          {thread && (
            <button onClick={() => focus("")}>
              <ThreadTime id={thread} created={snapshot?.threadCreatedAt} /> ×
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="ua-warn" role="alert">
          {error}
        </p>
      )}
      {alerts.length > 0 && (
        <p className="ua-warn" role="status">
          {alerts.join(" · ")}
        </p>
      )}
      {snapshot &&
        (snapshot.truncated ||
          snapshot.skipped > 0 ||
          !snapshot.diagnostics) && (
          <p className="ua-warn">
            {snapshot.truncated ? "记录超过 10 万条，仅展示最近部分。" : ""}
            {snapshot.skipped
              ? "有 " + snapshot.skipped + " 个历史文件无法读取。"
              : ""}
            {!snapshot.diagnostics ? "诊断日志不可用，部分请求无法关联。" : ""}
          </p>
        )}
      {!valid ? (
        <p>请选择不超过 366 天的有效日期范围。</p>
      ) : !snapshot ? (
        <small>正在合并本地用量和请求记录…</small>
      ) : (
        <>
          {period && rows.length === 0 && (
            <p className="ua-note">
              该范围暂无记录。请检查筛选条件或稍后刷新。
            </p>
          )}
          {tab === 0 && (
            <Overview rows={rows} from={from} to={to} jump={show} />
          )}
          {tab === 1 && (
            <>
              {performance("模型", (r) => name(r.model))}
              {performance("供应商", (r) => name(r.provider))}
              <small>
                健康度按所选时段计算。成功率低于 90% 为频繁失败，低于 50% 且至少
                3 次失败为持续异常。成功率低于 98% 或平均首事件超过 10
                秒为性能下降。
              </small>
            </>
          )}
          {(tab === 2 || tab === 3) && (
            <Card
              title={tab === 2 ? "项目用量" : "会话用量"}
              aside={
                <small>{tab === 2 ? "点击项目查看会话" : "点击创建时间查看请求记录"}</small>
              }
            >
              <Table
                heads={[
                  tab === 2 ? "项目" : "会话创建时间",
                  tab === 2 ? "会话数" : "项目",
                  "轮次",
                  "请求",
                  "Token",
                  "缓存命中率",
                  "失败",
                  "耗时",
                  "预估费用",
                ]}
                rows={sorted(rows, (r) =>
                  name(tab === 2 ? r.project : r.thread),
                ).map(([k, v]) => {
                  const t = stats(v);
                  return [
                    <button
                      className="ua-link"
                      title={tab === 2 ? k : undefined}
                      onClick={() => {
                        if (tab === 2) scope(k);
                        else focus(k);
                        show(tab + 1);
                      }}
                    >
                      {tab === 2 ? k : <ThreadTime id={k} created={snapshot.threadCreatedAt} />}
                    </button>,
                    tab === 2 ? t.threads : name(v[0].project),
                    t.turns,
                    t.calls,
                    num(t.tokens),
                    pct(t.cacheRate),
                    t.failed,
                    sec(t.wait),
                    money(t.cost),
                  ];
                })}
              />
            </Card>
          )}
          {tab === 4 && <Timeline created={snapshot.threadCreatedAt} rows={rows} />}
          {tab === 5 && (
            <>
              <Card
                title="异常分布"
                aside={
                  <small>
                    失败 {s.failed} 次 · 累计耗时 {sec(s.lost)}
                  </small>
                }
              >
                <Table
                  heads={["失败原因", "次数", "累计耗时", "最近出现"]}
                  rows={sorted(
                    rows.filter((e) => e.ok === false),
                    (e) =>
                      (e.record.status ?? "") +
                      " " +
                      (reason[e.record.reason] || "未知"),
                  ).map(([k, v]) => [
                    k,
                    v.length,
                    sec(stats(v).lost),
                    stamp(v[0].at),
                  ])}
                />
              </Card>
              <Card
                title="近一小时线路状态"
                aside={<button onClick={() => show(8)}>管理备用线路</button>}
              >
                <Table
                  heads={["线路", "健康度", "请求", "失败", "较前一小时成功率"]}
                  rows={sorted(
                    all.filter(
                      (r) =>
                        r.at > Date.now() - 3600000 && r.source !== "history",
                    ),
                    (r) => name(r.provider),
                  ).map(([k, v]) => {
                    const t = stats(v),
                      prev = stats(
                        all.filter(
                          (r) =>
                            name(r.provider) === k &&
                            r.at > Date.now() - 7200000 &&
                            r.at <= Date.now() - 3600000,
                        ),
                      );
                    return [
                      k,
                      health(v),
                      t.calls,
                      t.failed,
                      t.success != null && prev.success != null
                        ? num((t.success - prev.success) * 100) + " 个百分点"
                        : "—",
                    ];
                  })}
                />
              </Card>
              <Timeline created={snapshot.threadCreatedAt} rows={rows.filter((r) => r.retry || r.ok === false)} />
            </>
          )}
          {tab === 6 && <Report rows={rows} />}
          {tab === 7 && (
            <Pricing
              config={cfg}
              models={models}
              save={async (c) => {
                await api("usage_save", { config: c });
                config(c);
              }}
            />
          )}
          {tab === 8 && <Standby gw={gw} />}
          {period && (
            <small>
              上海时间 · 仅本机统计 · 费用按已知用量估算 · 缺少用量 {s.missing}{" "}
              条 · 无法计价 {s.unpriced}{" "}
              条。未确认结果和取消请求不参与成功率计算。首事件可能包含推理，输出速度为估算值。
            </small>
          )}
        </>
      )}
    </div>
  );
}

export function BudgetNotice({ open }: { open: () => void }) {
  const [alerts, set] = useState<string[]>([]);
  const { generation } = useUsageActivity(true);
  useEffect(() => {
    let live = true;
    async function load() {
      try {
        const today = day(Date.now());
        const data = await api<Snapshot | null>("usage_budget", {
          sync: true,
          from: start(today.slice(0, 7) + "-01") - DAY,
        });
        if (live && data) {
          const cfg = { ...empty, ...data.config };
          set(warnings(merge(data, cfg), cfg, today));
        }
      } catch {
      }
    }
    const stop = subscribeUsage(load, true);
    return () => {
      live = false;
      stop();
    };
  }, [generation]);
  return alerts.length ? (
    <button
      className="ua-budget"
      onClick={open}
      title={alerts.join(" · ")}
      role="status"
    >
      {alerts[0]} · 查看预算
    </button>
  ) : null;
}
