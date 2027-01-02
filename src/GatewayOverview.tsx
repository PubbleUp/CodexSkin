import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Activity,
  ArrowRight,
  Clock,
  Globe,
  ImagePlus,
  Monitor,
  Network,
  RefreshCw,
  RotateCw,
  Server,
} from "lucide-react";
import "./gateway.css";

type RequestInfo = {
  end_unix_ms: number;
  status: number | null;
  headers_ms: number | null;
  first_ms: number | null;
  last_ms: number | null;
  duration_ms: number;
  reason: string;
};
type Snapshot = {
  worker?: { version?: string; current: boolean; clientVersion: string; started?: number; restart?: boolean };
  state: "active" | "legacy" | "handoff" | "off" | "drift" | "failed" | "unavailable";
  configured: {
    provider: string;
    address: string | null;
    model: string | null;
    credential: boolean;
    websocket: boolean | null;
    responses: boolean;
  } | null;
  route?: {
    pid?: number;
    provider: string;
    local: string;
    upstream: string;
    temporary: boolean;
    localAuth: boolean;
    defaultLogin: boolean;
    apiLogin: boolean;
  };
  imageEnabled: boolean;
  searchEnabled: boolean;
  image?: { endpoint: string; model: string; quality: string; size: string; hasKey: boolean };
  search?: { endpoint: string; provider: string; mode: string; limit: number; hasKey: boolean };
  timeouts?: { connect: number; headers: number; first: number; idle: number };
  activity?: {
    requests: number;
    inFlight?: number;
    failures?: number;
    images: number;
    searches: number;
    chatSeen: boolean;
    last: RequestInfo | null;
  };
};
const states = {
  active: "运行中",
  legacy: "旧版运行中 · 待升级",
  handoff: "等待网关交接",
  off: "未启用",
  drift: "配置不匹配",
  failed: "启动失败",
  unavailable: "后台状态未知",
};
const reasons: Record<string, string> = {
  cancelled: "已取消",
  headers_timeout: "等待响应头超时",
  connect_error: "连接失败",
  send_error: "发送失败",
  http_error: "上游请求失败",
  first_timeout: "首个有效事件超时",
  idle_timeout: "流空闲超时",
  read_error: "读取失败",
  early_eof: "流提前结束",
  event_error: "上游返回失败事件",
  completed: "已完成",
  done: "流已结束",
  finished: "已结束",
};
const quality: Record<string, string> = { low: "低", medium: "中", high: "高" };
const elapsed = (ms: number | null) =>
  ms == null ? "—" : ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(2) + " 秒";
const time = (date: Date) => date.toLocaleTimeString("zh-CN", { hour12: false });
const masked = "********";

function Details({ rows }: { rows: [string, string][] }) {
  return (
    <dl>
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Overview({ data, openSettings }: { data: Snapshot; openSettings: () => void }) {
  const { state, configured: config, route, timeouts, activity, image, search } = data;
  const last = activity?.last;
  const connected = state === "active" || state === "legacy";
  const pending = state === "legacy" || state === "handoff";
  const upgrade = "请保持 Codex Skin 打开，完全退出 Codex，等此处显示「运行中」后再打开 Codex。";
  const notice = {
    off: "生图和联网搜索均未启用。Codex Skin 当前没有接管对话。",
    legacy: "旧版网关仍在转发对话。升级后可查看超时策略和请求统计。" + upgrade,
    handoff: "暂时无法确认旧版网关的转发状态。" + upgrade,
    unavailable: "无法读取后台状态。请检查扩展设置或稍后刷新。",
    failed: "已启用的服务未能启动，请到扩展设置检查配置并重新连接。",
    drift: "网关仍在监听，但 Codex 配置与网关不匹配。下方显示后台进程保留的路由。",
    active: activity?.chatSeen ? "" : "尚未收到 Codex 对话。如果已经发起新对话，请完全退出并重启 Codex。",
  }[state];
  const service = (loaded: boolean, enabled: boolean) =>
    loaded ? (connected ? "已启用" : "已加载") : !enabled ? "未启用" : pending || state === "unavailable" ? "状态未知" : "未连接";
  const missing = pending || state === "unavailable" ? "暂时无法确认服务状态。" : "尚未加载服务。";
  const protocol = config?.responses ? "Responses" : "其他协议";
  const ws = config?.websocket == null ? "未指定" : config.websocket ? "开启" : "关闭";
  return (
    <>
      <section className="gw-card gw-routing" aria-label="对话路由">
        <div className="gw-top">
          <h3>对话路由</h3>
          <span role="status" className={"gw-badge " + state}>
            {states[state]}
          </span>
          <button onClick={openSettings}>
            扩展设置 <ArrowRight />
          </button>
        </div>
        {state === "active" && data.worker && !data.worker.current && (
          <small className="gw-notice">
            {data.worker.version ? "网关与客户端的构建不同。" : "旧网关未报告版本，可能不支持实时刷新。"}
            建议空闲时重启网关，切换到当前客户端 v{data.worker.clientVersion}。
          </small>
        )}
        {notice && <small className="gw-notice">{notice}</small>}
        {route && (
          <div className="gw-flow">
            <div>
              <Monitor />
              <div>
                <small>Codex 供应商</small>
                <strong>{route.provider}</strong>
              </div>
            </div>
            <ArrowRight />
            <div>
              <Network />
              <div>
                <small>Codex Skin · 本机网关</small>
                <strong>{route.local.split("/codex-skin/")[0]}</strong>
              </div>
            </div>
            <ArrowRight />
            <div>
              <Server />
              <div>
                <small>对话上游</small>
                <strong>{route.upstream}</strong>
              </div>
            </div>
          </div>
        )}
        <Details
          rows={[
            [
              "Codex 当前地址",
              !config ? "无法读取 config.toml" : config.address || "未指定，使用供应商默认值",
            ],
            ["配置模型", config ? config.model || "由会话选择" : "—"],
            [
              "当前供应商",
              config ? config.provider + (connected && route?.temporary ? "（临时切换）" : "") : "—",
            ],
            ...(config
              ? ([
                  ["接口协议", protocol + " · WebSocket " + ws],
                  [
                    "上游认证",
                    config.credential
                      ? "已配置凭据  " + masked
                      : route?.defaultLogin && connected
                        ? route.apiLogin
                          ? "API Key"
                          : "ChatGPT 登录"
                        : "由 Codex 管理",
                  ],
                ] as [string, string][])
              : []),
            ...(route
              ? ([
                  ...(route.pid ? [["网关进程", "PID " + route.pid]] : []),
                  ...(data.worker ? [["网关版本", data.worker.version
                    ? "v" + data.worker.version + (data.worker.current ? " · 与客户端一致" : " · 构建不同")
                    : "未报告"]] : []),
                  ...(data.worker?.started ? [["启动时间", new Date(data.worker.started * 1000).toLocaleString("zh-CN", { hour12: false })]] : []),
                  ["本机认证", route.localAuth ? "请求头  " + masked : "专用路径  " + masked],
                ] as [string, string][])
              : []),
          ]}
        />
      </section>

      <div className="gw-services">
        <section className="gw-card">
          <div className="gw-top">
            <ImagePlus />
            <h3>生图工具</h3>
            <small>{service(!!image, data.imageEnabled)}</small>
          </div>
          {image ? (
            <Details
              rows={[
                ["服务地址", image.endpoint],
                ["生图模型", image.model || "默认"],
                ["尺寸与质量", (image.size || "自动") + " · " + (quality[image.quality] || "自动")],
                ["API Key", image.hasKey ? masked : "未配置"],
              ]}
            />
          ) : (
            <small>{data.imageEnabled ? missing : "当前由 Codex 处理生图请求。"}</small>
          )}
        </section>
        <section className="gw-card">
          <div className="gw-top">
            <Globe />
            <h3>联网搜索</h3>
            <small>{service(!!search, data.searchEnabled)}</small>
          </div>
          {search ? (
            <Details
              rows={[
                ["搜索服务", search.provider],
                ["服务地址", search.endpoint],
                [
                  "搜索模式",
                  (search.mode === "direct" ? "直接替换" : "原生优先") + " · 最多 " + search.limit + " 条",
                ],
                ["API Key", search.hasKey ? masked : "未配置"],
              ]}
            />
          ) : (
            <small>{data.searchEnabled ? missing : "当前由 Codex 处理搜索请求。"}</small>
          )}
        </section>
      </div>

      {timeouts && (
        <section className="gw-card">
          <div className="gw-top">
            <Clock />
            <h3>对话超时</h3>
            <small>HTTP · POST /responses</small>
          </div>
          <div className="gw-metrics">
            {[
              ["建立连接", timeouts.connect],
              ["等待响应头", timeouts.headers],
              ["首个有效事件", timeouts.first],
              ["流空闲", timeouts.idle],
            ].map(([label, value]) => (
              <div key={label}>
                <small>{label}</small>
                <strong>{value} 秒</strong>
              </div>
            ))}
          </div>
          <small>心跳不重置计时。超时后由 Codex 决定是否重试，持续输出不限总时长。</small>
        </section>
      )}

      {activity && (
        <section className="gw-card">
          <div className="gw-top">
            <Activity />
            <h3>请求记录</h3>
            <small>
              本次运行 · 对话 {activity.requests} 次 · 生图 {activity.images} 次 · 搜索 {activity.searches}{" "}
              次
            </small>
          </div>
          {activity.inFlight != null && (
            <div className="gw-top" role="status">
              <span className={"gw-badge " + (activity.inFlight ? "active" : "off")}>
                进行中 {activity.inFlight} 次
              </span>
              {!!activity.failures && <span className="gw-badge">累计失败 {activity.failures} 次</span>}
              <small>统计所有会话，每次重试单独计数</small>
            </div>
          )}
          {last ? (
            <Details
              rows={[
                ["上次请求结束时间", new Date(last.end_unix_ms).toLocaleString("zh-CN", { hour12: false })],
                [
                  "结束原因",
                  (last.status ? "HTTP " + last.status + " · " : "") + (reasons[last.reason] || "未知"),
                ],
                ["收到响应头", elapsed(last.headers_ms)],
                ["首个有效事件", elapsed(last.reason === "http_error" ? null : last.first_ms)],
                ["最后有效事件", elapsed(last.reason === "http_error" ? null : last.last_ms)],
                ["总耗时", elapsed(last.duration_ms)],
              ]}
            />
          ) : (
            <small>暂无已结束的 HTTP 对话请求。</small>
          )}
        </section>
      )}
      <small>密钥和非标准路径已隐藏。{activity && "各阶段耗时均从请求开始计算。"}</small>
    </>
  );
}

export function GatewayOverview({
  isolated,
  openSettings,
}: {
  isolated: boolean;
  openSettings: () => void;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [updated, setUpdated] = useState<Date>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirmPid, confirm] = useState<number>();
  const [restarting, setRestarting] = useState(false);
  const [message, setMessage] = useState("");
  const restartingRef = useRef(false);
  const pid = snapshot?.route?.pid;
  const active = !isolated && snapshot?.state === "active" && !!pid;
  const inFlight = snapshot?.activity?.inFlight;
  const blocked = busy || restarting || inFlight !== 0;
  async function restart() {
    if (!active || blocked || restartingRef.current || pid !== confirmPid) return;
    restartingRef.current = true;
    setRestarting(true);
    confirm(undefined);
    setMessage("");
    try {
      const next = await invoke<Snapshot>("api", { action: "gateway_restart", data: { pid } });
      setSnapshot(next);
      setUpdated(new Date());
      setMessage("网关已重启，路由已验证。新进程 PID " + next.route?.pid);
    } catch (error) {
      setMessage("重启未完成 · " + String(error));
      restartingRef.current = false;
      refresh.current();
    } finally {
      restartingRef.current = false;
      setRestarting(false);
    }
  }
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    if (isolated) return;
    let disposed = false;
    let pending = false;
    async function load(manual = true) {
      if (pending || disposed || restartingRef.current) return;
      pending = true;
      if (manual) setBusy(true);
      try {
        const result = await invoke<Snapshot>("api", { action: "gateway_overview", data: {} });
        if (!disposed && !restartingRef.current) {
          confirm((id) => id === result.route?.pid && result.activity?.inFlight === 0 && result.state === "active" ? id : undefined);
          setSnapshot(result);
          setUpdated(new Date());
          setFailed(false);
        }
      } catch {
        if (!disposed && !restartingRef.current) {
          setSnapshot(undefined);
          setUpdated(undefined);
          setFailed(true);
        }
      } finally {
        pending = false;
        if (!disposed) setBusy(false);
      }
    }
    refresh.current = load;
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(false);
    }, 5000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [isolated]);
  return (
    <div className="gw-view">
      <header>
        <h1>网关配置</h1>
        <div className="actions">
          {updated && <small>{time(updated)} 更新 · 每 5 秒刷新</small>}
          {active && (
            <button disabled={blocked || !!confirmPid} onClick={() => { setMessage(""); confirm(pid); }}>
              <RotateCw />{restarting ? "正在重启…" : "重启网关"}
            </button>
          )}
          <button onClick={() => refresh.current()} disabled={isolated || busy || restarting}>
            <RefreshCw />
            刷新
          </button>
        </div>
      </header>
      {active && !restarting && inFlight !== 0 && (
        <small role="status">{inFlight == null ? "无法确认请求状态，暂不可重启。" : "有 " + inFlight + " 个对话请求进行中，结束后可重启。"}</small>
      )}
      {active && confirmPid === pid && (
        <section className="gw-card" aria-label="确认重启网关">
          <div className="gw-top">
            <h3>重启网关？</h3>
            <button onClick={() => confirm(undefined)}>取消</button>
            <button disabled={blocked} onClick={restart}>确认重启</button>
          </div>
          <small>将保留配置并使用当前客户端启动网关，期间连接会短暂中断。
            {!snapshot?.worker?.restart && "旧网关需要强制退出，请先确认生图、搜索等任务已结束。"}
          </small>
        </section>
      )}
      {message && <small role="status">{message}</small>}
      {snapshot ? (
        <Overview data={snapshot} openSettings={openSettings} />
      ) : (
        <p role="status">
          {isolated
            ? "隔离模式下无法读取网关配置。"
            : failed
              ? "无法读取网关配置，请刷新重试。"
              : "正在读取网关配置…"}
        </p>
      )}
    </div>
  );
}
