import packageInfo from "../package.json";
import { UsageDashboard, BudgetNotice } from "./UsageDashboard";
import { GatewayOverview } from "./GatewayOverview";
import { ExtensionChoice } from "./ExtensionChoice";
import { ThemeOrder, type Theme, HOME_THEME_LIMIT } from "./ThemeOrder";
import logLabels from "../runtime/log-labels.json";
import { getPalette } from "./palette.js";
import React, {
  useState as use,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save, confirm } from "@tauri-apps/plugin-dialog";
import {
  House,
  Layers3,
  SlidersHorizontal,
  Orbit,
  Store,
  SunMoon,
  Plug,
  Puzzle,
  Network,
  ChartColumn,
  Settings,
  Info,
  Sun,
  Moon,
  RefreshCw,
  RotateCcw,
  PanelTop,
  MessageSquare,
  MessagesSquare,
  SquareTerminal,
  MousePointer2,
  TextCursorInput,
  Menu,
  ArrowUpRight,
  Check,
  ImagePlus,
  Globe,
  Eye,
  EyeOff,
  Download,
  Copy,
  Ellipsis,
  FileArchive,
  HardDriveDownload,
  X,
  Trash2,
  Plus,
  ArrowUp,
  ArrowUpDown,
  Palette,
  ChevronRight,
  ChevronDown,
  Film,
  FlaskConical,
  Search,
  Power,
  CloudDownload,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  UserRound,
  Mail,
  AtSign,
  Link2,
  KeyRound,
} from "lucide-react";
import "./style.css";
type Dict = Record<string, any>;
const logStyles = ["formal", "friendly", "playful"];

const defaultWindowSize = { min_width: 940, min_height: 660, width: 1150, height: 785 };
type WindowSize = typeof defaultWindowSize;
const windowSizeGroups = [
  { label: "默认尺寸", hint: "下次启动生效", fields: [["width", "默认宽度", 720], ["height", "默认高度", 480]] },
  { label: "最小尺寸", hint: "保存后生效", fields: [["min_width", "最小宽度", 720], ["min_height", "最小高度", 480]] },
] as const;
const windowSizeFields = windowSizeGroups.map(({ fields }) => fields).flat();

function WindowSizeSettings({ saved = defaultWindowSize, save }: {
  saved?: WindowSize;
  save: (size: WindowSize) => Promise<void>;
}) {
  const [draft, edit] = use<WindowSize | null>(null);
  const [busy, setBusy] = use(false);
  const [error, setError] = use("");
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const node = form.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input !== document.activeElement ||
          input.disabled || event.ctrlKey || event.metaKey || !event.deltaY) return;
      const field = windowSizeFields.find(([key]) => key === input.name);
      if (!field) return;
      event.preventDefault();
      const [key, , min] = field;
      const step = event.deltaY < 0 ? 1 : -1;
      edit(previous => {
        const current = previous ?? saved;
        const value = Math.min(16384, Math.max(min, Math.round(current[key]) + step));
        return { ...current, [key]: value };
      });
      setError("");
    };
    // Prevent native number stepping and page scrolling only for the focused field.
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, [saved]);
  const size = draft ?? saved;
  const invalid = windowSizeFields.find(([key, , min]) =>
    !Number.isInteger(size[key]) || size[key] < min || size[key] > 16384);
  const warning = invalid ? invalid[1] + "请输入 " + invalid[2] + "–16384 之间的整数。"
    : size.width < size.min_width ? "默认宽度不能小于最小宽度。"
    : size.height < size.min_height ? "默认高度不能小于最小高度。" : "";
  const changed = windowSizeFields.some(([key]) => size[key] !== saved[key]);
  const isDefault = windowSizeFields.every(([key]) => size[key] === defaultWindowSize[key]);
  return (
    <form ref={form} className="row window-size" aria-label="主窗口尺寸" noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        if (!changed || busy || warning) return;
        setBusy(true);
        setError("");
        try {
          await save(size);
          edit(null);
        } catch (e) {
          setError(String(e));
        } finally {
          setBusy(false);
        }
      }}>
      <div className="window-size-heading">
        <b>主窗口尺寸</b>
        <span>宽 × 高（px）</span>
        <div className="window-size-actions">
          <button type="button" className="window-size-reset" disabled={busy || isDefault}
            onClick={() => { edit(defaultWindowSize); setError(""); }}>
            <RotateCcw />恢复默认
          </button>
          <button type="submit" className="primary" disabled={busy || !changed || !!warning}>
            {busy ? "保存中…" : "保存尺寸"}
          </button>
        </div>
      </div>
      {windowSizeGroups.map(({ label, hint, fields }) => (
        <div key={label} className="window-size-group" role="group" aria-label={label}>
          <div>{label}<small>{hint}</small></div>
          <div className="window-size-pair">
            {fields.map(([key, name, min], index) => (
              <React.Fragment key={key}>
                {index > 0 && <span aria-hidden="true">×</span>}
                <input name={key} aria-label={`${name}（px）`} type="number" min={min} max={16384} step={1}
                  disabled={busy} value={size[key] || ""} onChange={(e) => {
                    edit({ ...size, [key]: Number(e.target.value) });
                    setError("");
                  }} />
              </React.Fragment>
            ))}
          </div>
        </div>
      ))}
      {(warning || error) && <small role="alert">{warning || error}</small>}
    </form>
  );
}

function SessionLogCard({ prefs, save }: { prefs: Dict; save: (value: Dict) => void }) {
  const selected = Math.max(0, logStyles.indexOf(prefs.session_log_style));
  return (
    <section className="extension-card" aria-label="会话日志">
      <div className="ext-heading">
        <MessagesSquare />
        <h3>会话日志</h3>
        <Toggle label="会话日志" on={!!prefs.session_log} set={(session_log) => save({ session_log })} />
      </div>
      <small>在输入框上方查看当前会话的执行状态和耗时。点击状态可展开最近记录。</small>
      {prefs.session_log && (
        <div className="log-options">
          <small>日志风格</small>
          <div role="group" aria-label="日志风格">
            {["正式", "亲切", "调皮"].map((name, index) => (
              <button key={name} aria-pressed={selected === index}
                onClick={() => save({ session_log_style: logStyles[index] })}>{name}</button>
            ))}
          </div>
          <div className="log-preview">
            <small>效果预览</small>
            <span><i style={{ background: logLabels.reason[0] }} />{logLabels.reason[selected + 1]} · 3.2s</span>
          </div>
          <small>本机会话会从 Codex 诊断日志读取 HTTP 状态码，连续失败或等待满 2 分钟时提醒。每个会话保留最近 200 条，刷新窗口或关闭功能后清空。</small>
        </div>
      )}
    </section>
  );
}
type ImportedTheme = {
  id: string;
  updated: boolean;
  merged: number;
  live: Dict | null;
};
type Model = {
  themes: Theme[];
  prefs: Dict;
  dark: boolean;
  auto: boolean;
  macHost: boolean;
  dir: string;
  isolated: boolean;
  smoke: boolean;
};
const api = <T = any,>(action: string, data: Dict = {}) =>
  invoke<T>("api", { action, data });
const packageFilter = { name: "主题包", extensions: ["zip", "cskin", "dreamskin"] };
const wallpaperFilter = {
  name: "图片与视频",
  extensions: ["jpg", "jpeg", "png", "gif", "bmp", "webp", "mp4", "webm", "heic", "tiff", "tif"],
};
const pages = [
  "首页",
  "我的主题",
  "主题编辑器",
  "DreamSkin 社区",
  "主题市场",
  "壁纸与外观",
  "扩展设置",
  "网关配置",
  "使用分析",
  "系统设置",
  "Codex 连接",
  "关于与更新",
];
const icons = [
  House,
  Layers3,
  SlidersHorizontal,
  Orbit,
  Store,
  SunMoon,
  Puzzle,
  Network,
  ChartColumn,
  Settings,
  Plug,
  Info,
];
const names: Dict = {
  background: "背景",
  panel: "面板",
  panelAlt: "次级面板",
  accent: "强调",
  accentAlt: "次级强调",
  secondary: "辅助",
  highlight: "高亮",
  text: "文字",
  muted: "次级文字",
  line: "边线",
};
const zones: Dict = {
  nav: "顶部菜单",
  sidebar: "侧边栏",
  summary: "摘要",
  rail: "会话定位条",
  menu: "弹出菜单",
  prompt: "我的消息",
  reply: "助手回复",
  progress: "过程回复",
  command: "命令执行",
  composer: "输入框",
  overlay: "输入框附框",
  code: "代码块",
};
const labels: Dict = {
  name: "主题名称",
  brandSubtitle: "品牌副标题",
  tagline: "标语",
  projectPrefix: "项目名称前缀",
  projectLabel: "项目按钮",
  statusText: "状态文字",
  quote: "底部文案",
};
const defaults = (dark: boolean) =>
  Object.fromEntries(
    Object.keys(names).map((k, i) => [
      k,
      (dark
        ? [
            "#111318",
            "#191c22",
            "#20242b",
            "#90baff",
            "#a0bdf1",
            "#8da397",
            "#9d94a3",
            "#edf0f1",
            "#a3aaae",
            "#405065",
          ]
        : [
            "#f6f6f6",
            "#fcfcfc",
            "#eeeff2",
            "#2563eb",
            "#5b8bf0",
            "#88a5c4",
            "#4741b0",
            "#212121",
            "#676767",
            "#ccd2d7",
          ])[i],
    ]),
  );
function colorHex(c: string) {
  if (/^#[\da-f]{6}([\da-f]{2})?$/i.test(c)) return c.slice(0, 7);
  if (/^#[\da-f]{3,4}$/i.test(c))
    return "#" + [...c.slice(1, 4)].map((v) => v + v).join("");
  const ctx = document.createElement("canvas").getContext("2d")!;
  ctx.fillStyle = "#aabbcc";
  ctx.fillStyle = c;
  ctx.fillRect(0, 0, 1, 1);
  return (
    "#" +
    Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3))
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
  );
}
function overlayFallbacks(c: Dict): Dict {
  return {
    Bg: c.panelAlt,
    Text: c.text,
    Muted: c.muted,
    Border: c.line,
    HoverBg: colorHex(`color-mix(in srgb,${c.accent} 9%,${c.panelAlt})`),
    SelectedBg: colorHex(`color-mix(in srgb,${c.accent} 16%,${c.panelAlt})`),
  };
}
const railFields = {
  Marker: "常态标记",
  Hover: "悬停标记",
  Active: "当前标记",
  Bookmark: "书签标记",
  PreviewBg: "悬停预览背景",
  PreviewText: "悬停预览文字",
  PreviewBorder: "悬停预览边框",
};
function railFallbacks(c: Dict): Dict {
  return {
    Marker: colorHex(`color-mix(in srgb,${c.text} 52%,${c.background})`),
    Hover: c.text,
    Active: colorHex(`color-mix(in srgb,${c.text} 76%,${c.background})`),
    Bookmark: c.accent,
    PreviewBg: c.panelAlt,
    PreviewText: c.text,
    PreviewBorder: c.line,
  };
}
function Toggle({ on, set, label, disabled }: {
  on: boolean;
  set: (x: boolean) => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={"toggle " + (on ? "active" : "")}
      role="switch"
      aria-label={label}
      aria-checked={on}
      disabled={disabled}
      onClick={() => set(!on)}
    >
      <i />
    </button>
  );
}
function Row({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="row">
      <div>
        <b>{title}</b>
        {desc && <small>{desc}</small>}
      </div>
      {children}
    </div>
  );
}
const wallpaperLayouts = {
  cover: { label: "填充", size: "cover" },
  contain: { label: "适应", size: "contain" },
  center: { label: "居中（原始大小）", size: "auto" },
  stretch: { label: "拉伸", size: "100% 100%" },
  tile: { label: "平铺", size: "auto" },
};
type WallpaperLayout = keyof typeof wallpaperLayouts;
function wallpaperLayout(value: unknown): WallpaperLayout {
  return typeof value === "string" && Object.hasOwn(wallpaperLayouts, value)
    ? (value as WallpaperLayout)
    : "cover";
}
function WallpaperFields({ theme, src, edit }: { theme: Dict; src: string; edit: (theme: Dict) => void }) {
  const w = theme.wall || {};
  const video = src.startsWith("data:video");
  const layout = wallpaperLayout(w.layout);
  const origin = !video && layout === "tile" ? 0 : 50;
  return (
    <>
      <Row
        title="背景图片布局"
        desc={video ? "仅适用于图片壁纸" : "适应和居中时，用模糊壁纸填补空白"}
      >
        <select
          aria-label="背景图片布局"
          disabled={video}
          value={layout}
          onChange={(e) => edit({ ...theme, wall: { ...w, layout: e.target.value } })}
        >
          {Object.entries(wallpaperLayouts).map(([key, { label }]) => (
            <option key={key} value={key}>{label}</option>
          ))}
        </select>
      </Row>
      {([
        ["opacity", "壁纸透出", 0, 100, 30],
        ["blur", "模糊", 0, 24, 0],
        ["scale", "缩放", 100, 200, 100],
        ["x", "水平位置", 0, 100, origin],
        ["y", "垂直位置", 0, 100, origin],
      ] as const).map(([key, label, min, max, fallback]) => {
        const value = (key === "opacity" ? theme.userTransparency : w[key]) ?? fallback;
        return (
          <label className="slider" key={key}>
            {label}
            <b>{value}{key === "blur" ? " px" : "%"}</b>
            <input
              type="range"
              min={min}
              max={max}
              value={value}
              onChange={(e) => {
                const value = e.currentTarget.valueAsNumber;
                edit(key === "opacity"
                  ? { ...theme, userTransparency: value }
                  : { ...theme, wall: { ...w, [key]: value } });
              }}
            />
          </label>
        );
      })}
      <Row title="对话壁纸">
        <select
          aria-label="对话壁纸"
          value={theme.art?.taskMode || "ambient"}
          onChange={(e) => edit({ ...theme, art: { ...theme.art, taskMode: e.target.value } })}
        >
          <option value="ambient">柔和</option>
          <option value="full">完整</option>
          <option value="off">关闭</option>
        </select>
      </Row>
      <button onClick={() => edit({ ...theme, userTransparency: undefined, wall: {} })}>
        恢复默认参数
      </button>
    </>
  );
}
function Art({ id, rev = 0 }: { id: string; rev?: number }) {
  const [src, set] = use("");
  useEffect(() => {
    let live = true;
    api("thumbnail", { id }).then((v) => live && set(v));
    return () => {
      live = false;
    };
  }, [id, rev]);
  return src === "video" ? (
    <div className="movie">▶ 视频壁纸</div>
  ) : src ? (
    <img className="thumb" alt="" src={src} />
  ) : null;
}
// A separate override preserves both inherited colors and existing alpha-bearing themes.
function transparency(theme: Dict, key: string): number {
  const override = theme.transparency?.[key];
  if (Number.isFinite(override)) return Math.max(0, Math.min(100, override));
  if (
    (key === "composerFocusBg" || key === "composerBlurBg") &&
    !theme.areas?.[key]
  )
    return transparency(theme, "composerBg");
  if (
    key === "progressBg" &&
    !theme.areas?.progressBg &&
    (theme.areas?.replyBg || Number.isFinite(theme.transparency?.replyBg))
  )
    return transparency(theme, "replyBg");
  if (key.endsWith("Border") && !theme.areas?.[key]) {
    if (key === "railPreviewBorder" || key === "overlayBorder") return 0;
    if (key === "progressBorder" && theme.areas?.replyBorder)
      return transparency(theme, "replyBorder");
    return key === "commandBorder" ? 84 : 82;
  }
  const area = key.endsWith("Bg") || key.endsWith("Border");
  const color = area ? theme.areas?.[key] : theme.colors?.[key];
  if (!area && Number.isFinite(theme.userTransparency))
    return theme.userTransparency;
  if (
    typeof color === "string" &&
    /^#(?:[\da-f]{4}|[\da-f]{8})$/i.test(color)
  ) {
    const a = color.length === 5 ? color.slice(-1).repeat(2) : color.slice(-2);
    return Math.round(100 * (1 - parseInt(a, 16) / 255));
  }
  if (area) {
    if (color || key === "overlayBg" || key === "railPreviewBg" || key.endsWith("HoverBg") || key.endsWith("SelectedBg"))
      return 0;
    if (key === "summaryBg") return 100;
    return transparency(
      theme,
      key === "replyBg"
        ? "background"
        : key === "codeBg"
          ? "panelAlt"
          : "panel",
    );
  }
  const rgba =
    typeof color === "string" && color.match(/^rgba\([^)]*,\s*([\d.]+)\s*\)$/i);
  if (rgba) return Math.round(100 * (1 - Number(rgba[1])));
  return key === "panel" ? 30 : transparency(theme, "panel");
}
function paint(theme: Dict, key: string, source: string) {
  return (
    colorHex(source) +
    Math.round((255 * (100 - transparency(theme, key))) / 100)
      .toString(16)
      .padStart(2, "0")
  );
}
function Swatch({
  label,
  value,
  fallback,
  set,
  alpha,
}: {
  label: string;
  value?: string;
  fallback: string;
  set: (s: string) => void;
  alpha?: {
    name: string;
    percent: number;
    changed: boolean;
    set: (n?: number) => void;
  };
}) {
  const c = value || fallback;
  return (
    <div>
      <div className="swatch">
        <span>{label}</span>
        <input
          type="color"
          aria-label={label + "颜色"}
          title={c}
          value={colorHex(c)}
          onChange={(e) => set(e.target.value)}
        />
        <input
          aria-label={label + "色值"}
          value={value || ""}
          placeholder={c}
          onChange={(e) => set(e.target.value)}
        />
        <button className="icon-button" title="恢复默认颜色" onClick={() => set("")}>
          <RotateCcw />
        </button>
      </div>
      {alpha && (
        <div className="alpha-row">
          <span>透明度</span>
          <input
            type="range"
            aria-label={alpha.name + "透明度"}
            min={0}
            max={100}
            step={1}
            value={alpha.percent}
            onChange={(e) => alpha.set(e.currentTarget.valueAsNumber)}
          />
          <output>{alpha.percent}%</output>
          <button
            className="icon-button"
            disabled={!alpha.changed}
            title="恢复默认透明度"
            aria-label={"恢复" + alpha.name + "默认透明度"}
            onClick={() => alpha.set()}
          >
            <RotateCcw />
          </button>
        </div>
      )}
    </div>
  );
}
function Preview({
  theme: t,
  src,
  colors: c,
  showOverlay,
  toggleOverlay,
}: {
  theme: Dict;
  src: string;
  colors: Dict;
  showOverlay?: boolean;
  toggleOverlay?: () => void;
}) {
  const [focused, setFocused] = use(false);
  const w = t.wall || {},
    area = t.areas || {};
  const railDefaults = railFallbacks(c);
  const railColor = (key: keyof typeof railFields) => area["rail" + key] || railDefaults[key];
  const railStyle = {
    "--preview-rail-normal": railColor("Marker"),
    "--preview-rail-active": railColor("Active"),
    "--preview-rail-hover": railColor("Hover"),
    "--preview-rail-bookmark": railColor("Bookmark"),
    "--preview-rail-tooltip-bg": paint(t, "railPreviewBg", railColor("PreviewBg")),
    "--preview-rail-tooltip-text": railColor("PreviewText"),
    "--preview-rail-tooltip-border": paint(t, "railPreviewBorder", railColor("PreviewBorder")),
  } as React.CSSProperties;
  const surface = (zone: string) => ({
    color: area[zone + "Text"] || c.text,
    background: paint(
      t,
      zone + "Bg",
      area[zone + "Bg"] ||
        (zone === "reply"
          ? c.background
          : zone === "code"
            ? c.panelAlt
            : c.panel),
    ),
    borderColor: area[zone + "Border"] || c.line,
  });
  const cardStyle = (zone: string) => {
    const progress = zone === "progress";
    const inherited =
      progress &&
      !area.progressBg &&
      (area.replyBg || Number.isFinite(t.transparency?.replyBg));
    return {
      color: area[zone + "Text"] || (progress && area.replyText) || c.text,
      background: paint(
        t,
        zone + "Bg",
        area[zone + "Bg"] ||
          (inherited ? area.replyBg || c.background : c.panel),
      ),
      borderColor: paint(
        t,
        zone + "Border",
        area[zone + "Border"] || (progress && area.replyBorder) || c.muted,
      ),
      borderRadius: area[zone + "Radius"] ?? (progress ? 18 : 14),
      backdropFilter: `blur(${area[zone + "Blur"] ?? (progress ? 20 : 18)}px)`,
    };
  };
  const overlay = overlayFallbacks(c);
  const overlayPaint = (key: string) =>
    paint(t, "overlay" + key, area["overlay" + key] || overlay[key]);
  const state = focused ? "composerFocus" : "composerBlur";
  const composerStyle = {
    ...surface("composer"),
    background: paint(
      t,
      state + "Bg",
      area[state + "Bg"] || area.composerBg || c.panel,
    ),
    borderColor: area[state + "Border"] || area.composerBorder || c.line,
  };
  const video = src.startsWith("data:video");
  const layout = wallpaperLayout(w.layout);
  const origin = !video && layout === "tile" ? 0 : 50;
  const position = `${w.x ?? origin}% ${w.y ?? origin}%`;
  const backgroundImage = !video && src ? `url(${JSON.stringify(src)})` : undefined;
  const style = {
    filter: `blur(${(w.blur || 0) / 3}px)`,
    transform: `scale(${(w.scale || 100) / 100})`,
    transformOrigin: position,
  };
  return (
    <div
      className="preview"
      style={{ color: c.text, background: c.background }}
    >
      {backgroundImage && (layout === "contain" || layout === "center") && (
        <span
          className="preview-wallpaper-fill"
          aria-hidden="true"
          style={{ backgroundImage, backgroundPosition: position }}
        />
      )}
      {video ? (
        <video src={src} muted autoPlay loop style={{ ...style, objectPosition: position }} />
      ) : (
        src && (
          <span
            className="preview-wallpaper"
            aria-hidden="true"
            style={{
              ...style,
              backgroundImage,
              backgroundSize: wallpaperLayouts[layout].size,
              backgroundPosition: position,
              backgroundRepeat: layout === "tile" ? "repeat" : "no-repeat",
            }}
          />
        )
      )}
      <div style={surface("nav")}>
        <PanelLeft size={14} /> Codex　 {t.name}
      </div>
      <section>
        <aside style={surface("sidebar")}>
          <b>＋ 新对话</b>
          <p>项目</p>
          <div
            style={{
              background: paint(
                t,
                "sidebarSelectedBg",
                area.sidebarSelectedBg ||
                  `color-mix(in srgb,${c.accent} 12%,${c.panel})`,
              ),
            }}
          >
            设计工作台
          </div>
          <p>探索灵感</p>
        </aside>
        <article style={{ background: paint(t, "background", c.background) }}>
          <div className="preview-messages">
            <span style={surface("prompt")}>为我整理今天的任务</span>
            <div className="demo-step" style={cardStyle("progress")}>
              正在整理任务清单…
            </div>
            <div className="demo-step" style={cardStyle("command")}>
              <SquareTerminal size={13} />
              <div style={{ color: area.commandSuccessText || "inherit" }}>
                命令执行成功
              </div>
              <div style={{ color: area.commandFailureText || "inherit" }}>
                命令执行失败
              </div>
            </div>
            <div className="demo-reply" style={surface("reply")}>
              <p>好的，从最重要的一件事开始。</p>
              <pre className="demo-code" style={surface("code")}>
                npm run build
              </pre>
              <p className="demo-extra">构建完成后，检查预览并保存主题。</p>
              <div className="demo-tools">
                <Copy />
                <RefreshCw />
              </div>
            </div>
            <span className="demo-extra" style={surface("prompt")}>
              再检查一下输入框的颜色。
            </span>
          </div>
          <div className="preview-rail" role="group" aria-label="会话定位条预览" style={railStyle}>
            {["常态", "常态", "书签", "当前", "常态"].map((label, i) => (
              <button
                type="button"
                key={i}
                aria-label={`${label}标记预览`}
                aria-current={label === "当前" ? "true" : undefined}
                data-bookmarked={label === "书签" ? "true" : undefined}
              >
                <i aria-hidden="true" />
                <span className="preview-rail-tooltip" aria-hidden="true">
                  <b>会话定位</b><br />为我整理今天的任务
                </span>
              </button>
            ))}
          </div>
          <footer style={composerStyle}>
            {showOverlay && (
              <div className="preview-overlay" style={{
                color: area.overlayText || overlay.Text,
                background: overlayPaint("Bg"),
                borderColor: overlayPaint("Border"),
                borderRadius: area.overlayRadius ?? 14,
                backdropFilter: `blur(${area.overlayBlur ?? 24}px)`,
                "--overlay-hover": overlayPaint("HoverBg"),
                "--overlay-selected": overlayPaint("SelectedBg"),
              } as React.CSSProperties}>
                <div style={{ color: area.overlayMuted || overlay.Muted }}>添加</div>
                <div className="selected">@ 文件和文件夹</div>
                <div>$ 技能</div>
              </div>
            )}
            <button
              type="button"
              className="preview-focus"
              aria-label="切换输入框聚焦预览"
              aria-pressed={focused}
              title="点击切换聚焦与失焦预览"
              onClick={() => setFocused(!focused)}
            >
              <RefreshCw />
              {focused ? "聚焦" : "失焦"}
            </button>
            {toggleOverlay && (
              <button type="button" className="preview-focus" aria-pressed={showOverlay}
                aria-label="切换输入框附框预览" onClick={toggleOverlay}>
                <Menu /> 附框
              </button>
            )}
            <ArrowUp size={19} style={{ background: c.accent }} />
          </footer>
        </article>
        <aside className="preview-summary" style={surface("summary")}>
          <b>摘要</b>
          <p>更改</p>
          <p>来源</p>
        </aside>
      </section>
    </div>
  );
}
const zoneIcons: Record<string, typeof PanelLeft> = {
  nav: PanelTop,
  sidebar: PanelLeft,
  summary: PanelTop,
  rail: Menu,
  menu: Menu,
  prompt: MessageSquare,
  reply: MessagesSquare,
  progress: MessageSquare,
  command: SquareTerminal,
  composer: TextCursorInput,
  overlay: Menu,
  code: SquareTerminal,
};
function EditorTools({
  colors,
  setColor,
  jump,
  notify,
}: {
  colors: Dict;
  setColor: (key: string, value: string) => void;
  jump: (key: string) => void;
  notify: (text: string) => void;
}) {
  async function copyColor(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      notify("已复制 " + value);
    } catch {
      notify("复制失败，可在配色中复制色值");
    }
  }
  return (
    <>
      <section className="work-card palette-panel">
        <div className="work-title">
          <Palette />
          主题调色板<small>点色块编辑 · 点色值复制</small>
        </div>
        <div className="palette-grid">
          {Object.keys(names).map((key) => {
            const value = colorHex(colors[key]);
            return (
              <div key={key} className="palette-cell">
                <label
                  style={{ backgroundColor: value }}
                  title={"编辑" + names[key]}
                >
                  <input
                    type="color"
                    aria-label={"快速编辑" + names[key]}
                    value={value}
                    onChange={(e) => setColor(key, e.currentTarget.value)}
                  />
                </label>
                <button
                  onClick={() => copyColor(value)}
                  title={"复制" + names[key] + "色值"}
                >
                  <span>{names[key]}</span>
                  <code>{value.toUpperCase()}</code>
                </button>
              </div>
            );
          })}
        </div>
      </section>
      <section className="work-card zone-panel">
        <div className="work-title">
          <MousePointer2 />
          分区快捷导航
        </div>
        <div className="zone-grid">
          {Object.keys(zones).map((key) => {
            const Icon = zoneIcons[key];
            return (
              <button key={key} onClick={() => jump(key)}>
                <Icon />
                {zones[key]}
              </button>
            );
          })}
        </div>
      </section>
    </>
  );
}
function ActionMenu({
  name,
  triggerContent,
  disabled,
  children,
}: {
  name: string;
  triggerContent?: React.ReactNode;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  const [shown, show] = use(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  function close() {
    show(false);
    trigger.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!shown) return;
    const button = trigger.current!,
      panel = menu.current!;
    const rect = button.getBoundingClientRect();
    const below = innerHeight - rect.bottom - 14;
    const above = rect.top - 14;
    const up = below < panel.offsetHeight && above > below;
    panel.style.maxHeight = `${up ? above : below}px`;
    panel.style.top = `${up ? rect.top - panel.offsetHeight - 6 : rect.bottom + 6}px`;
    const left = triggerContent ? rect.left : rect.right - panel.offsetWidth;
    panel.style.left = `${Math.max(8, Math.min(left, innerWidth - panel.offsetWidth - 8))}px`;
    panel.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    function dismiss(event: Event) {
      const target = event.target as Node;
      if (!button.contains(target) && !panel.contains(target)) show(false);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", close);
    };
  }, [shown]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        className={triggerContent ? "action-trigger" : "icon-button theme-more"}
        title={triggerContent ? undefined : "更多操作"}
        aria-label={triggerContent ? undefined : `${name}的更多操作`}
        aria-haspopup="menu"
        aria-expanded={shown}
        onClick={() => show(!shown)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            show(true);
          }
        }}
      >
        {triggerContent ?? <Ellipsis />}
      </button>
      {shown && (
        <div
          ref={menu}
          className="action-menu"
          role="menu"
          aria-label={name}
          onClick={(e) => {
            if ((e.target as Element).closest("button")) close();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape" || e.key === "Tab") {
              if (e.key === "Escape") e.preventDefault();
              close();
              return;
            }
            const items = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"),
            );
            if (!items.length) return;
            const i = items.indexOf(e.target as HTMLButtonElement);
            const next: Record<string, number> = {
              ArrowDown: (i + 1) % items.length,
              ArrowUp: (i + items.length - 1) % items.length,
              Home: 0,
              End: items.length - 1,
            };
            if (Object.hasOwn(next, e.key)) {
              e.preventDefault();
              items[next[e.key]].focus();
            }
          }}
        >
          {children}
        </div>
      )}
    </>
  );
}

function App() {
  const searchInput = useRef<HTMLInputElement>(null);
  const [sorting, setSorting] = use(false);
  const [m, model] = use<Model>(),
    [page, go] = use(0),
    [status, report] = use<Dict>({}),
    [msg, toast] = use(""),
    [draft, edit] = use<Dict>({}),
    [src, media] = use(""),
    [path, file] = use(""),
    [query, search] = use(""),
    [category, filter] = use("全部"),
    [sort, order] = use("默认"),
    [catalog, remote] = use<Dict>({}),
    [dialog, preview] = use<Dict>(),
    [busy, wait] = use(""),
    [rev, tick] = use(0),
    [connection, fields] = use<Dict>({}),
    [detectedExecutable, setDetectedExecutable] = use(""),
    [launching, setLaunching] = use(false),
    [tab, section] = use(0),
    [sample, pick] = use<Dict>({});
  const autoSidebar = m?.prefs.sidebar_auto !== false;
  const manuallyCollapsed = !!m?.prefs.sidebar_collapsed;
  const [narrow, setNarrow] = use(() => window.innerWidth < 1080);
  const compact = manuallyCollapsed || (autoSidebar && narrow);
  useLayoutEffect(() => {
    if (!autoSidebar || manuallyCollapsed) return;
    // Expanding in a narrow window must survive until the next breakpoint crossing.
    let below = window.innerWidth < 1080;
    const resize = () => {
      const next = window.innerWidth < 1080;
      if (below === next) return;
      below = next;
      setNarrow(next);
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [autoSidebar, manuallyCollapsed]);
  async function toggleSidebar() {
    if (compact) setNarrow(false);
    if (!autoSidebar || manuallyCollapsed || !compact) {
      await api("prefs", { sidebar_collapsed: !compact });
    }
  }
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("compact-nav", compact);
    return () => document.documentElement.classList.remove("compact-nav");
  }, [compact]);
  const sidebarLabel = compact ? "展开侧边栏" : "收起侧边栏";
  const platformLabel = "PubbleUp / CodexSkin";
  const [available, setAvailable] = use<string>(),
    [updateStage, setUpdateStage] = use("idle"),
    [updateError, setUpdateError] = use(""),
    [progress, setProgress] = use<{ received: number; total?: number }>();
  const autoChecked = useRef(false);
  const updating = [
    "checking",
    "downloading",
    "verifying",
    "installing",
  ].includes(updateStage);
  const updateLabel =
    updateStage === "checking"
      ? "正在检查更新…"
      : updateStage === "installing"
        ? "正在安装，即将重启…"
        : updateStage === "verifying"
          ? "正在验证签名…"
          : updateStage === "downloading"
            ? progress?.total
              ? "正在下载 · " +
                Math.floor((progress.received * 100) / progress.total) +
                "%"
              : "正在下载…"
            : available
              ? "发现新版本 v" + available
              : updateStage === "latest"
                ? "已是最新版本"
                : "当前版本 v" + packageInfo.version;
  async function checkRelease(silent: boolean) {
    if (updating) return;
    setAvailable(undefined);
    setUpdateError("");
    setUpdateStage("checking");
    try {
      const next = await invoke<string | null>("check_update");
      setAvailable(next || undefined);
      setUpdateStage(next ? "ready" : "latest");
      if (next && silent)
        toast("发现新版本 v" + next + "，可在「关于与更新」安装");
    } catch (error) {
      setUpdateStage("error");
      setUpdateError(String(error));
    }
  }
  useEffect(() => {
    if (!m || m.isolated || !m.prefs.autoUpdate || autoChecked.current) return;
    autoChecked.current = true;
    void checkRelease(true);
  }, [m]);
  async function installRelease() {
    if (
      !available ||
      updating ||
      !(await confirm(
        "安装 v" +
          available +
          " 后 Codex Skin 将自动重启。请先保存正在编辑的主题。",
        { title: "下载安装更新", okLabel: "继续安装", cancelLabel: "稍后" },
      ))
    )
      return;
    setUpdateError("");
    setUpdateStage("downloading");
    setProgress({ received: 0 });
    let off: (() => void) | undefined;
    try {
      off = await listen<Dict>("update-progress", ({ payload: v }) => {
        if (v.verifying || v.installing) {
          setProgress(undefined);
          setUpdateStage(v.verifying ? "verifying" : "installing");
        } else setProgress({ received: v.received, total: v.total });
      });
      await invoke("install_update", { version: available });
    } catch (error) {
      setUpdateStage("error");
      setUpdateError(String(error));
    } finally {
      off?.();
      setProgress(undefined);
    }
  }
  const version = useRef(0);
  const [originalView, baseline] = use<{
    theme: Dict;
    src: string;
    palette: Dict;
  }>({ theme: {}, src: "", palette: {} });
  const [comparing, compare] = use(false);
  const [destination, jump] = use<string>();
  const [showOverlay, setShowOverlay] = use(false);
  const formRef = useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (!destination || tab !== 1 || page !== 2) return;
    const fields = formRef.current;
    const target = fields?.querySelector<HTMLElement>(
      '[data-zone="' + destination + '"]',
    );
    if (fields && target) {
      if (fields.scrollHeight > fields.clientHeight) {
        fields.scrollTop +=
          target.getBoundingClientRect().top - fields.getBoundingClientRect().top;
      } else {
        target.scrollIntoView({ block: "start" });
      }
      target.animate(
        [
          { backgroundColor: "var(--tint)" },
          { backgroundColor: "transparent" },
        ],
        { duration: 850 },
      );
      target.focus({ preventScroll: true });
    }
    jump(undefined);
  }, [destination, tab, page]);
  const [saving, setSaving] = use(false);
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [page]);
  const photoInput = useRef<HTMLInputElement>(null);
  const [beforeReset, setBeforeReset] = use<Dict>();
  async function reload() {
    const data = await api<Model>("overview");
    model(data);
    fields({ executable: data.prefs.executable });
    return data;
  }
  async function check(apply = false) {
    report(await api(apply ? "apply" : "check"));
  }
  const autoDetect = page === 10 && !connection.executable && !launching;
  useEffect(() => {
    if (!autoDetect) {
      setDetectedExecutable("");
      return;
    }
    let active = true;
    api<string | null>("detect_codex")
      .then((path) => {
        if (active) setDetectedExecutable(path || "");
      })
      .catch(() => {
        if (active) setDetectedExecutable("");
      });
    return () => {
      active = false;
    };
  }, [autoDetect]);
  useEffect(() => {
    const handler = (e: PromiseRejectionEvent) => {
      toast(String(e.reason));
      e.preventDefault();
    };
    window.addEventListener("unhandledrejection", handler);
    const un = listen<Dict>("status", (e) => report(e.payload));
    const unPrefs = listen<Dict>("prefs-changed", (e) =>
      model((prev) => (prev ? { ...prev, prefs: e.payload } : prev)),
    );
    reload().then(async (data) => {
      await check();
      if (data.smoke) {
        await new Promise((r) => setTimeout(r, 400));
        const view = document.body.innerText.slice(0, 400);
        const previous = await api("smoke", {
          width: window.innerWidth,
          navWidth: document.querySelector("nav")?.offsetWidth,
          navLabelVisible: !!document.querySelector<HTMLElement>("nav button span")?.offsetWidth,
        });
        const saved = await reload();
        await openEditor(saved.prefs.selected);
        await new Promise((r) => setTimeout(r, 450));
        const swatches = [
          ...Array.from(
            document.querySelectorAll<HTMLInputElement>(
              ".editor-fields input[type=color]",
            ),
          ),
        ].map((e) => e.value);
        const sliders = () =>
          Object.fromEntries(
            Array.from(
              document.querySelectorAll<HTMLInputElement>(".alpha-row input"),
              (input) => [
                input.getAttribute("aria-label")!,
                input.valueAsNumber,
              ],
            ),
          );
        const baseAlpha = sliders();
        section(1);
        await new Promise((r) => setTimeout(r, 140));
        const areaAlpha = sliders();
        if (!previous) {
          const id = saved.prefs.selected;
          const config = await api("load", { id });
          config.areas = {
            ...config.areas,
            progressRadius: 9,
            commandBlur: 4,
            overlayRadius: 12,
            overlayBlur: 8,
            commandSuccessText: "#18a456",
            commandFailureText: "#cc4433",
            summaryBg: "#224466",
            summaryText: "#eeccaa",
            summaryBorder: "#887766",
            railMarker: "#456789",
            railHover: "#eeddcc",
            railActive: "#89abcd",
            railBookmark: "#18a456",
            railPreviewBg: "#224466",
            railPreviewText: "#ffeecc",
            railPreviewBorder: "#887766",
          };
          config.wall = { ...config.wall, layout: "tile" };
          config.transparency = {
            background: 12,
            panel: 0,
            panelAlt: 94,
            promptBg: 27,
            replyBg: 63,
            progressBg: 32,
            commandBorder: 71,
            overlayBg: 6,
            overlayBorder: 25,
            menuSelectedBg: 100,
            composerFocusBg: 21,
            composerBlurBg: 68,
            summaryBg: 35,
            railPreviewBg: 25,
            railPreviewBorder: 50,
          };
          await api("save", { id, config });
        }
        let resetCheck;
        let editorCheck: Dict[] | undefined;
        let wallpaperCheck;
        let railCheck;
        if (previous) {
          const findButton = (text: string) =>
            Array.from(document.querySelectorAll("button")).find(
              (el) => el.textContent?.trim() === text,
            )!;
          findButton("恢复默认").click();
          await new Promise((r) => setTimeout(r, 250));
          const restored = sliders();
          const stored = await api("load", { id: saved.prefs.selected });
          findButton("撤销恢复").click();
          await new Promise((r) => setTimeout(r, 140));
          resetCheck = {
            restored,
            persisted: stored.transparency.replyBg,
            undone: sliders(),
          };
          const fields = document.querySelector<HTMLElement>(".editor-fields")!;
          const measure = () => ({
            scroll: fields.scrollTop,
            tab: document.querySelector(".tabs .selected")?.textContent,
            top: ["header", ".tools", ".preview", ".tabs"].map(
              (selector) =>
                document.querySelector(selector)!.getBoundingClientRect().top,
            ),
            mounted: fields.isConnected,
            dividers: Array.from(
              fields.querySelectorAll(".editor-zone + .editor-zone"),
            ).filter(
              (el) => parseFloat(getComputedStyle(el).borderTopWidth) > 0,
            ).length,
            overflow: fields.scrollWidth - fields.clientWidth,
          });
          editorCheck = [measure()];
          fields.scrollTop = fields.scrollHeight;
          editorCheck.push(measure());
          const clickSave = async (label: string) => {
            const button = findButton(label);
            button.click();
            await new Promise((r) => setTimeout(r, 100));
            for (let n = 0; n < 100 && button.disabled; n++)
              await new Promise((r) => setTimeout(r, 50));
            return button;
          };
          for (const label of ["保存", "保存并应用"]) {
            const button = await clickSave(label);
            editorCheck.push({
              ...measure(),
              done: !button.disabled && button.isConnected,
              notice: document.querySelector(".toast")?.textContent,
            });
          }
          findButton("壁纸").click();
          await new Promise((r) => setTimeout(r, 140));
          const layout = document.querySelector<HTMLSelectElement>('select[aria-label="背景图片布局"]')!;
          const previewWallpaper = () => getComputedStyle(document.querySelector(".preview-wallpaper")!);
          const summary = getComputedStyle(document.querySelector(".preview-summary")!);
          wallpaperCheck = {
            layout: layout.value,
            repeat: previewWallpaper().backgroundRepeat,
            summaryText: summary.color,
            summaryBorder: summary.borderInlineStartColor,
          };
          layout.value = "stretch";
          layout.dispatchEvent(new Event("change", { bubbles: true }));
          await clickSave("保存");
          const after = await api("load", { id: saved.prefs.selected });
          const rail = document.querySelector(".preview-rail")!;
          const tooltip = getComputedStyle(rail.querySelector(".preview-rail-tooltip")!);
          railCheck = {
            marker: getComputedStyle(rail.querySelector("button")!).color,
            active: getComputedStyle(rail.querySelector('[aria-current="true"]')!).color,
            bookmark: getComputedStyle(rail.querySelector("[data-bookmarked]")!).color,
            tooltipBackground: tooltip.backgroundColor,
            tooltipText: tooltip.color,
            tooltipBorder: tooltip.borderTopColor,
            saved: after.areas.railHover,
          };
          wallpaperCheck = {
            ...wallpaperCheck,
            size: previewWallpaper().backgroundSize,
            saved: after.wall?.layout,
          };
          await api("prefs", { enabled: false });
        }
        const original = await api("load", { id: "mist-day" });
        await api("ready", {
          resetCheck,
          editorCheck,
          wallpaperCheck,
          railCheck,
          baseAlpha,
          areaAlpha,
          originalAlpha: original.transparency ?? {},
          previous,
          view,
          swatches,
          themes: saved.themes.length,
          prefs: saved.prefs,
        });
        await api("smoke_exit", { direct: previous });
      }
    });
    return () => {
      un.then((f) => f());
      unPrefs.then((f) => f());
      window.removeEventListener("unhandledrejection", handler);
    };
  }, []);
  useEffect(() => {
    if (!msg) return;
    const tm = setTimeout(() => toast(""), 5600);
    return () => clearTimeout(tm);
  }, [msg]);
  const p = m?.prefs || {},
    themes = m?.themes || [],
    dark = status.dark ?? m?.dark,
    active = p.follow ? (dark ? p.night : p.day) : p.selected,
    current = themes.find((t) => t.id === active),
    applied = status.applied > 0 && p.enabled;
  const isDark =
      draft.appearance === "dark" ||
      (!["dark", "light"].includes(draft.appearance) && dark),
    colors = {
      ...defaults(isDark),
      ...sample,
      ...draft.palette,
      ...draft.colors,
    };
  const area = draft.areas || {},
    photo = draft.companion || {};
  const railPalette = railFallbacks(colors);
  const overlayPalette = overlayFallbacks(colors);
  useEffect(() => {
    document.documentElement.dataset.mode =
      p.appearance === "auto" ? (dark ? "dark" : "light") : p.appearance;
  }, [dark, p.appearance]);
  useEffect(() => {
    let live = true;
    pick({});
    if (src)
      getPalette(src, isDark ? "dark" : "light").then((v: Dict) => {
        if (!live) return;
        pick(v);
        baseline((old) =>
          old.src === src && originalDark === isDark
            ? { ...old, palette: v }
            : old,
        );
      });
    return () => {
      live = false;
    };
  }, [src, isDark]);
  const originalDark =
    originalView.theme.appearance === "dark" ||
    (!["dark", "light"].includes(originalView.theme.appearance) && dark);
  const originalColors = {
    ...defaults(originalDark),
    ...(originalView.src === src && originalDark === isDark
      ? sample
      : originalView.palette),
    ...originalView.theme.palette,
    ...originalView.theme.colors,
  };
  function setBaseColor(key: string, value: string) {
    compare(false);
    edit({
      ...draft,
      colors: {
        ...colors,
        [key]: value || sample[key] || defaults(isDark)[key],
      },
    });
  }
  function alphaControl(key: string, name: string) {
    return {
      name,
      percent: transparency(draft, key),
      changed: draft.transparency?.[key] != null,
      set: (value?: number) =>
        edit({
          ...draft,
          transparency: { ...draft.transparency, [key]: value },
        }),
    };
  }
  async function settings(delta: Dict, manual = false) {
    await api("prefs", delta);
    await reload();
    await check(manual);
  }
  async function connectHost(enableSkin: boolean) {
    if (launching) return;
    setLaunching(true);
    try {
      await api("prefs", connection);
      await reload();
      let result = await api("launch");
      if (m?.macHost && result.restartPid) {
        result = await api("launch", { restartPid: result.restartPid });
      }
      if (enableSkin && result.total && !p.enabled) {
        await api("prefs", { enabled: true });
        result = await api("apply");
      }
      report(result);
      toast(result.error || (result.total ? "已连接 Codex" : "等待 Codex 窗口"));
    } finally {
      setLaunching(false);
    }
  }
  async function apply(id: string) {
    await settings({ enabled: true, selected: id, follow: false }, true);
    toast("已设置手动主题");
    preview(undefined);
  }
  async function openEditor(id: string, to = 2) {
    const n = ++version.current;
    const [t, s] = await Promise.all([
      api("load", { id }),
      api("media", { id }),
    ]);
    if (n !== version.current) return;
    setBeforeReset(undefined);
    baseline({ theme: t, src: s, palette: {} });
    compare(false);
    edit(t);
    media(s);
    file("");
    section(0);
    go(to);
  }
  async function resetEditor() {
    const request = version.current;
    const original = await api("editor_defaults", { id: draft.id });
    if (request !== version.current) return;
    const restored = { ...draft };
    for (const key of [
      "appearance",
      "colors",
      "palette",
      "areas",
      "transparency",
      "companion",
      ...Object.keys(labels).filter((key) => key !== "name"),
    ]) {
      if (Object.hasOwn(original, key)) restored[key] = original[key];
      else delete restored[key];
    }
    if (photoInput.current) photoInput.current.value = "";
    setBeforeReset(beforeReset ?? draft);
    compare(false);
    edit(restored);
  }
  function navigate(i: number) {
    setSorting(false);
    search("");
    filter("全部");
    order("默认");
    if (i === 2 || i === 5) {
      openEditor(active, i);
      return;
    }
    go(i);
    if (i === 3 || i === 4) load(i);
  }
  async function load(i: number) {
    const key = i === 3 ? "community" : "market";
    wait("正在同步主题…");
    try {
      const data = await api(key);
      remote((c) => ({ ...c, [key]: data }));
    } finally {
      wait("");
    }
  }
  async function task(text: string, action: () => Promise<void>) {
    wait(text);
    try {
      await action();
    } finally {
      wait("");
    }
  }
  async function choose(create = false, dropped?: string) {
    const request = version.current;
    const f = dropped ?? await open({ filters: [wallpaperFilter] });
    if (!f) return;
    if (create) {
      const name = f
        .split(/[\\/]/)
        .pop()!
        .replace(/\.[^.]+$/, "");
      const id = await api("save", {
        path: f,
        config: { name, appearance: "auto" },
      });
      await reload();
      await openEditor(id);
    } else {
      const s = await api("choose", { path: f });
      if (request !== version.current) return;
      compare(false);
      media(s);
      file(f);
    }
  }
  async function persist(copy = false, activate = false, t = draft) {
    if (saving) return;
    const request = version.current;
    setSaving(true);
    try {
      const id = await api("save", {
        id: t.id,
        config: t,
        copy,
        path: t === draft ? path : "",
      });
      tick((r) => r + 1);
      await reload();
      // Keep the live form mounted, including edits made while the save was in flight.
      if (t === draft && request === version.current) {
        baseline({ theme: { ...t, id }, src, palette: sample });
        compare(false);
        edit((current) => (current.id === t.id ? { ...current, id } : current));
        file((current) => (current === path ? "" : current));
        setBeforeReset(undefined);
      }
      if (activate) await apply(id);
      toast(activate ? "已保存并应用" : "已保存到我的主题");
    } finally {
      setSaving(false);
    }
  }
  function importNotice(imported: ImportedTheme, installed = false) {
    const { live, updated, merged, id } = imported;
    let message = updated ? "已更新主题" : installed ? "已安装，请到「我的主题」中应用" : "导入成功";
    if (live) {
      report(live);
      if (live.current === id) {
        message = live.applied > 0 && live.applied === live.total
          ? "已更新并应用主题"
          : live.applied > 0
            ? `已更新主题，${live.applied}/${live.total} 个窗口已生效`
            : "已更新主题，等待 Codex 应用";
      }
    }
    toast(message + (merged ? `，合并 ${merged} 个旧版记录` : ""));
  }
  async function importFile(dropped?: string) {
    const f = dropped ?? await open({ filters: [packageFilter] });
    if (!f) return;
    await task("正在导入并更新主题…", async () => {
      const imported = await api<ImportedTheme>(
        "import",
        { path: f },
      );
      await reload();
      tick((v) => v + 1);
      preview(undefined);
      importNotice(imported);
    });
  }
  const [dragging, setDragging] = use(false);
  const dropTarget = busy || saving || dialog || sorting ? null
    : page === 1 ? packageFilter
    : page === 2 || page === 5 ? wallpaperFilter : null;
  useEffect(() => {
    if (!dropTarget) return;
    let live = true;
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!live) return;
      setDragging(payload.type === "enter" || payload.type === "over");
      if (payload.type !== "drop") return;
      if (payload.paths.length !== 1) return toast("请一次拖入一个文件");
      const [path] = payload.paths;
      if (!dropTarget.extensions.some((ext) => path.toLowerCase().endsWith(`.${ext}`))) {
        return toast(`请拖入${dropTarget.name}文件（${dropTarget.extensions.join("、")}）`);
      }
      if (dropTarget === packageFilter) void importFile(path);
      else void task("正在读取壁纸…", () => choose(false, path));
    });
    return () => {
      live = false;
      setDragging(false);
      unlisten.then((stop) => stop());
    };
  }, [dropTarget]);
  async function exportFile(id: string, full: boolean) {
    const ext = full ? "cskin" : "zip";
    const f = await save({
      defaultPath: id + "." + ext,
      filters: [{ name: full ? "完整备份" : "兼容包", extensions: [ext] }],
    });
    if (f) {
      await api("export", { id, path: f, full });
      toast("主题已导出");
    }
  }
  const source = page === 3 ? "community" : "market",
    data = catalog[source],
    list: Dict[] = data?.items || [];
  const tags = (t: Dict): string[] =>
    Array.isArray(t.tags)
      ? t.tags
      : Array.isArray(t.displayMeta?.tags)
        ? t.displayMeta.tags
        : [t.displayMeta?.category || "社区主题"];
  const categories = Array.from(new Set(list.flatMap(tags))).filter(
    (v) => typeof v === "string",
  );
  const visible = list
    .filter(
      (t) =>
        (category === "全部" || tags(t).includes(category)) &&
        [t.name, t.author, t.authorDisplayName, t.description, ...tags(t)]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase()),
    )
    .sort((a, b) =>
      sort === "名称"
        ? a.name.localeCompare(b.name, "zh")
        : sort === "下载量"
          ? b.downloadCount - a.downloadCount
          : sort === "已安装优先"
            ? Number(b.installed) - Number(a.installed)
            : 0,
    );
  async function install(t: Dict) {
    await task("正在下载并更新主题…", async () => {
      const imported = await api<ImportedTheme>("install", { source, id: t.id });
      await reload();
      remote((c) => ({
        ...c,
        [source]: {
          ...data,
          items: list.map((v) =>
            v.id === t.id
              ? {
                  ...v,
                  installed: true,
                  installedVersion: t.version,
                  updateAvailable: false,
                }
              : v,
          ),
        },
      }));
      preview(undefined);
      tick((v) => v + 1);
      importNotice(imported, true);
    });
  }
  function remoteButton(t: Dict) {
    const key = t.themeId || t.id,
      installed = t.installed && themes.some((v) => v.id === key);
    const done = installed && !t.updateAvailable;
    return (
      <button
        className={done ? "" : "primary"}
        disabled={!!busy || done || t.applyCompatible === false}
        onClick={() => install(t)}
      >
        {t.applyCompatible === false
          ? "仅预览"
          : done
            ? "已安装"
            : installed
              ? "更新"
              : "安装"}
      </button>
    );
  }
  function themeSelect(id: string, set: (key: string) => void) {
    return (
      <select value={id} onChange={(e) => set(e.target.value)}>
        {themes.map((t) => (
          <option value={t.id} key={t.id}>
            {t.name}
          </option>
        ))}
      </select>
    );
  }
  const statusText = applied
    ? `${status.applied} / ${status.total} 个窗口已生效`
    : !p.enabled
      ? "皮肤已关闭"
      : status.total
        ? "已连接，待应用"
        : "等待 Codex 连接";
  const follow = (
    <div className="box">
      <Row
        title="跟随系统明暗"
        desc={dark ? "系统当前为深色" : "系统当前为浅色"}
      >
        <Toggle on={p.follow} set={(follow) => settings({ follow })} />
      </Row>
      {p.follow ? (
        <>
          <Row title="日间主题">
            {themeSelect(p.day, (day) => settings({ day }))}
          </Row>
          <Row title="夜间主题">
            {themeSelect(p.night, (night) => settings({ night }))}
          </Row>
        </>
      ) : (
        <Row title="手动主题">
          {themeSelect(p.selected, (selected) => settings({ selected }))}
        </Row>
      )}
    </div>
  );
  const visibleThemes =
    page === 1
      ? themes.filter(
          (t) =>
            t.name.toLowerCase().includes(query.toLowerCase()) &&
            (category === "全部" || t.builtin === (category === "内置")),
        )
      : [];
  const actions = (
    <div className="actions">
      <button disabled={themes.length < 2 || !!busy || saving} onClick={() => setSorting(true)}>
        <ArrowUpDown />
        自定义排序
      </button>
      <button onClick={() => choose(true)} className="primary">
        <Plus />
        新建主题
      </button>
      <button onClick={() => importFile()} disabled={!!busy} title="选择主题包，或将主题包拖入此页">
        <Download />
        导入包
      </button>
    </div>
  );
  if (!m) return <div className="loading">{msg || "正在打开主题库…"}</div>;
  return (
    <>
      <nav aria-label="主导航">
        <div className="brand">
          <img src="/logo.svg" alt="Codex Skin" />
          <span aria-hidden="true">Codex Skin</span>
          <button
            type="button"
            className="sidebar-toggle"
            aria-expanded={!compact}
            title={compact ? undefined : sidebarLabel}
            aria-label={sidebarLabel}
            onClick={toggleSidebar}
          >
            {compact ? <PanelLeftOpen /> : <PanelLeftClose />}
          </button>
        </div>
        {pages.map((label, i) => {
          const Icon = icons[i];
          return (
            <React.Fragment key={i}>
              {[1, 3, 6].includes(i) && (
                <small>{i === 1 ? "个性化" : i === 3 ? "发现" : "应用"}</small>
              )}
              <button
                className={page === i ? "selected" : ""}
                aria-current={page === i ? "page" : undefined}
                aria-label={label}
                onClick={() => navigate(i)}
              >
                <Icon />
                <span>{label}</span>
              </button>
            </React.Fragment>
          );
        })}
        <div className="bottom">
          <button aria-label={statusText} onClick={() => navigate(10)}>
            <i className={applied ? "dot live" : "dot"} />
            <span>{statusText}</span>
          </button>
          <small>Codex Skin　{packageInfo.version}</small>
        </div>
      </nav>
      <main
        className={
          page === 1
            ? "themes-page"
            : page === 2
              ? "editor-page"
              : page === 3 || page === 4
                ? "catalog-page"
                : undefined
        }
      >
        {!m.isolated && page !== 8 && <BudgetNotice open={() => navigate(8)}/>}
        {page === 8 ? <UsageDashboard isolated={m.isolated} /> : page === 7 ? (
          <GatewayOverview isolated={m.isolated} openSettings={() => navigate(6)} />
        ) : page === 1 && sorting ? (
          <ThemeOrder
            themes={themes}
            thumbnail={(id) => <Art id={id} rev={rev} />}
            cancel={() => setSorting(false)}
            save={async (ordered) => {
              await api("reorder_themes", { ids: ordered.map((t) => t.id) });
              model((prev) => prev && { ...prev, themes: ordered });
              setSorting(false);
              toast("主题排序已保存");
            }}
          />
        ) : (
          <header>
            <h1>{pages[page]}</h1>
            {page === 0 ? (
              <button onClick={() => check()}>
                <RefreshCw />
                检查状态
              </button>
            ) : page === 1 ? (
              actions
            ) : page === 3 || page === 4 ? (
              <button onClick={() => load(page)}>
                <RefreshCw />
                刷新
              </button>
            ) : null}
          </header>
        )}
        {page === 0 && (
          <>
            <div className="hero">
              <Art id={active} rev={rev} />
              <div>
                <label>
                  <i className={applied ? "dot live" : "dot"} />
                  {statusText}
                </label>
                <h2>{current?.name}</h2>
                <p>
                  {p.follow ? "跟随系统" : "手动选择"}　·　
                  {dark ? "夜间" : "日间"}外观
                </p>
                <div className="actions">
                  <button
                    className="primary"
                    onClick={() =>
                      settings({ enabled: !p.enabled }, !p.enabled)
                    }
                  >
                    <Power />
                    {p.enabled ? "恢复原有外观" : "启用皮肤"}
                  </button>
                  <button onClick={() => navigate(2)}>
                    <SlidersHorizontal />
                    编辑主题
                  </button>
                </div>
              </div>
            </div>
            {!status.total && (
              <button className="tip" onClick={() => navigate(10)}>
                <Plug />
                尚未连接 Codex，查看连接设置
                <ChevronRight />
              </button>
            )}
            <div className="heading">
              <h3>日夜切换</h3>
              <button onClick={() => navigate(5)}>
                壁纸与外观 <ArrowUpRight />
              </button>
            </div>
            {follow}
            <div className="heading">
              <h3>我的主题</h3>
              <button onClick={() => navigate(1)}>
                查看全部 <ChevronRight />
              </button>
            </div>
            <div className="grid home-themes">
              {themes.slice(0, HOME_THEME_LIMIT).map((t) => (
                <button
                  className="tile"
                  key={t.id}
                  onClick={() => openEditor(t.id)}
                >
                  <Art id={t.id} rev={rev} />
                  <b>
                    <span title={t.name}>{t.name}</span>
                    {t.id === active && <Check />}
                  </b>
                </button>
              ))}
              <button className="new" title="从图片或视频新建主题" onClick={() => choose(true)}>
                <ImagePlus />
                新建主题
              </button>
            </div>
          </>
        )}
        {page === 1 && !sorting && (
          <>
            <div className="theme-toolbar">
              <div className="tabs" role="group" aria-label="主题来源">
                {["全部", "内置", "自定义"].map((v) => (
                  <button
                    aria-pressed={category === v}
                    className={category === v ? "selected" : ""}
                    key={v}
                    onClick={() => filter(v)}
                  >
                    {v}
                  </button>
                ))}
              </div>
              <div className="theme-search">
                <Search />
                <input
                  ref={searchInput}
                  aria-label="搜索我的主题"
                  placeholder="搜索我的主题"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                {query && (
                  <button
                    className="icon-button"
                    title="清空搜索"
                    aria-label="清空搜索"
                    onClick={() => {
                      search("");
                      searchInput.current?.focus();
                    }}
                  >
                    <X />
                  </button>
                )}
              </div>
            </div>
            {!visibleThemes.length && (
              <div className="theme-empty" role="status">
                <Search />
                {query ? "未找到匹配的主题" : "暂无主题"}
              </div>
            )}
            <div className="grid">
              {visibleThemes.map((t) => (
                <section className="card" key={t.id}>
                  <button
                    className="cover"
                    aria-label={`编辑${t.name}`}
                    onClick={() => openEditor(t.id)}
                  >
                    <Art id={t.id} rev={rev} />
                  </button>
                  <div>
                    <div className="row">
                      <b title={t.name}>{t.name}</b>
                      {t.id === active && p.enabled && (
                        <span className="theme-current">
                          <Check />
                          使用中
                        </span>
                      )}
                    </div>
                    <small>
                      {t.builtin ? "内置" : "自定义"} ·{" "}
                      {t.appearance === "light"
                        ? "浅色"
                        : t.appearance === "dark"
                          ? "深色"
                          : "自动"}
                    </small>
                    <div className="actions">
                      <button className="accent" onClick={() => apply(t.id)}>
                        应用
                      </button>
                      <button onClick={() => openEditor(t.id)}>编辑</button>
                      <ActionMenu name={t.name}>
                        <button
                          role="menuitem"
                          tabIndex={-1}
                          onClick={async () =>
                            persist(true, false, {
                              ...(await api("load", { id: t.id })),
                              name: t.name + " 副本",
                            })
                          }
                        >
                          <Copy />
                          复制主题
                        </button>
                        <hr />
                        <button
                          role="menuitem"
                          tabIndex={-1}
                          onClick={() => exportFile(t.id, true)}
                        >
                          <HardDriveDownload />
                          完整备份<span>.cskin</span>
                        </button>
                        <button
                          role="menuitem"
                          tabIndex={-1}
                          onClick={() => exportFile(t.id, false)}
                        >
                          <FileArchive />
                          导出 ZIP<span>.zip</span>
                        </button>
                        {!t.builtin && (
                          <>
                            <hr />
                            <button
                              role="menuitem"
                              tabIndex={-1}
                              className="theme-delete"
                              onClick={async () => {
                                if (await confirm("删除「" + t.name + "」？")) {
                                  await api("delete", { id: t.id });
                                  await reload();
                                }
                              }}
                            >
                              <Trash2 />
                              删除主题
                            </button>
                          </>
                        )}
                      </ActionMenu>
                    </div>
                  </div>
                </section>
              ))}
            </div>
          </>
        )}
        {(page === 2 || page === 5) && (
          <>
            <div className="tools">
              {themeSelect(draft.id, (id) => openEditor(id, page))}
              <button onClick={() => choose()} disabled={!!busy || saving} title="选择壁纸，或将图片或视频拖入此页">
                <ImagePlus />
                更换壁纸
              </button>
              {page === 2 && (
                <button
                  onClick={resetEditor}
                  title="恢复当前主题的配色、分区、透明度、文案和照片，保留主题名称与壁纸"
                >
                  <RotateCcw />
                  恢复默认
                </button>
              )}
              <button
                className="editor-save"
                disabled={saving}
                onClick={() => persist()}
              >
                {themes.find((t) => t.id === draft.id)?.builtin
                  ? "另存副本"
                  : "保存"}
              </button>
              <button
                disabled={saving}
                className="primary"
                onClick={() => persist(false, true)}
              >
                保存并应用
              </button>
            </div>
            <div className="editing">
              <div className={page === 2 ? "editor-left" : undefined}>
                <div className={page === 2 ? "editor-stage" : undefined}>
                  {page === 2 && (
                    <div className="compare-row">
                      <strong>
                        <PanelTop /> 实时预览
                      </strong>
                      <div>
                        {["修改前", "修改后"].map((label, i) => (
                          <button
                            key={label}
                            aria-pressed={comparing === (i === 0)}
                            onClick={() => compare(i === 0)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div
                    className={page === 2 ? "editor-preview-viewport" : undefined}
                  >
                    <Preview
                      showOverlay={page === 2 && showOverlay}
                      toggleOverlay={page === 2 ? () => setShowOverlay(!showOverlay) : undefined}
                      theme={comparing ? originalView.theme : draft}
                      colors={comparing ? originalColors : colors}
                      src={comparing ? originalView.src : src}
                    />
                  </div>
                  {page === 5 && (
                    <small className="preview-caption">本地预览 · 应用后在 Codex 中查看完整效果</small>
                  )}
                  {page === 2 && beforeReset && (
                    <div className="reset-note" role="status">
                      已恢复默认，保存后生效。
                      <button
                        onClick={() => {
                          compare(false);
                          edit(beforeReset);
                          setBeforeReset(undefined);
                        }}
                      >
                        撤销恢复
                      </button>
                    </div>
                  )}
                  {page === 5 && follow}
                </div>
                {page === 2 && (
                  <EditorTools
                    colors={colors}
                    setColor={setBaseColor}
                    notify={toast}
                    jump={(key) => {
                      setShowOverlay(key === "overlay");
                      section(1);
                      jump(key);
                    }}
                  />
                )}
              </div>
              <div className="box form">
                {page === 2 ? (
                  <>
                    <h3 className="editor-settings-title">
                      <SlidersHorizontal /> 主题设置
                    </h3>
                    <div className="tabs" role="group" aria-label="主题设置分类">
                      {["配色", "分区", "文案", "照片", "壁纸"].map((v, i) => (
                        <button
                          key={v}
                          className={tab === i ? "selected" : ""}
                          aria-pressed={tab === i}
                          onClick={() => section(i)}
                        >
                          {v}
                        </button>
                      ))}
                    </div>
                    <div
                      ref={formRef}
                      className="editor-fields"
                      key={tab}
                      onChangeCapture={() => compare(false)}
                    >
                      {tab === 0 && (
                        <>
                          <Row title="外观">
                            <select
                              value={draft.appearance || "auto"}
                              onChange={(e) =>
                                edit({ ...draft, appearance: e.target.value })
                              }
                            >
                              <option value="auto">跟随系统</option>
                              <option value="light">浅色</option>
                              <option value="dark">深色</option>
                            </select>
                          </Row>
                          {Object.keys(names).map((k) => (
                            <Swatch
                              key={k}
                              label={names[k]}
                              alpha={
                                ["background", "panel", "panelAlt"].includes(k)
                                  ? alphaControl(k, names[k])
                                  : undefined
                              }
                              value={draft.colors?.[k] || draft.palette?.[k]}
                              fallback={colors[k]}
                              set={(v) => setBaseColor(k, v)}
                            />
                          ))}
                        </>
                      )}
                      {tab === 1 &&
                        Object.keys(zones).map((k) => (
                          <div
                            className="editor-zone"
                            key={k}
                            data-zone={k}
                            onFocus={() => setShowOverlay(k === "overlay")}
                            tabIndex={-1}
                          >
                            <h4>{zones[k]}</h4>
                            {Object.entries(k === "rail" ? railFields : {
                              Bg: k === "composer" ? "通用背景" : "背景",
                              Text: "文字",
                              ...(k === "overlay" ? { Muted: "次级文字" } : {}),
                              Border: k === "composer" ? "通用边框" : "边框",
                              ...(k === "command"
                                ? {
                                    SuccessText: "成功文字",
                                    FailureText: "失败文字",
                                  }
                                : {}),
                              ...(["sidebar", "nav", "menu", "overlay"].includes(k)
                                ? { HoverBg: "悬停", SelectedBg: "选中" }
                                : {}),
                            }).map(([key, label]) => (
                              <Swatch
                                key={key}
                                label={label}
                                value={area[k + key]}
                                alpha={
                                  key.endsWith("Bg") ||
                                  (k === "rail" && key === "PreviewBorder") ||
                                  (key === "Border" &&
                                    ["progress", "command", "overlay"].includes(k))
                                    ? alphaControl(k + key, zones[k] + label)
                                    : undefined
                                }
                                fallback={
                                  k === "rail"
                                    ? railPalette[key]
                                    : k === "overlay"
                                    ? overlayPalette[key]
                                    : k === "progress" && area["reply" + key]
                                    ? area["reply" + key]
                                    : key.endsWith("Text") && key !== "Text"
                                      ? area.commandText || colors.text
                                      : key === "Border" &&
                                          ["progress", "command"].includes(k)
                                        ? colors.muted
                                        : key === "Text"
                                          ? colors.text
                                          : key === "Border"
                                            ? colors.line
                                            : key === "Bg"
                                              ? k === "reply"
                                                ? colors.background
                                                : k === "code"
                                                  ? colors.panelAlt
                                                  : colors.panel
                                              : colorHex(
                                                  `color-mix(in srgb,${colors.accent} ${key === "HoverBg" ? 9 : 12}%,${colors.panel})`,
                                                )
                                }
                                set={(v) =>
                                  edit({
                                    ...draft,
                                    areas: { ...area, [k + key]: v },
                                  })
                                }
                              />
                            ))}
                            {["progress", "command", "overlay"].includes(k) &&
                              ["Radius", "Blur"].map((prop) => {
                                const field = k + prop;
                                const label =
                                  prop === "Radius" ? "圆角" : "模糊";
                                const fallback = prop === "Radius"
                                  ? (k === "progress" ? 18 : 14)
                                  : ({ progress: 20, command: 18, overlay: 24 }[k] ?? 18);
                                const set = (value?: number) =>
                                  edit({
                                    ...draft,
                                    areas: { ...area, [field]: value },
                                  });
                                return (
                                  <div className="alpha-row" key={field}>
                                    <span>{label}</span>
                                    <input
                                      type="range"
                                      min={0}
                                      max={40}
                                      aria-label={zones[k] + label}
                                      value={area[field] ?? fallback}
                                      onChange={(e) =>
                                        set(e.currentTarget.valueAsNumber)
                                      }
                                    />
                                    <output>{area[field] ?? fallback}px</output>
                                    <button
                                      className="icon-button"
                                      title={"恢复默认" + label}
                                      disabled={area[field] == null}
                                      onClick={() => set()}
                                    >
                                      <RotateCcw />
                                    </button>
                                  </div>
                                );
                              })}
                            {k === "composer" &&
                              (
                                [
                                  ["Focus", "聚焦"],
                                  ["Blur", "失焦"],
                                ] as const
                              ).map(([suffix, title]) => {
                                const prefix = "composer" + suffix;
                                return (
                                  <fieldset
                                    className="composer-state"
                                    key={prefix}
                                  >
                                    <legend>{title}</legend>
                                    {(["Bg", "Border"] as const).map((prop) => {
                                      const field = prefix + prop;
                                      return (
                                        <Swatch
                                          key={field}
                                          label={
                                            title +
                                            (prop === "Bg" ? "背景" : "边框")
                                          }
                                          value={area[field]}
                                          fallback={
                                            prop === "Bg"
                                              ? area.composerBg || colors.panel
                                              : area.composerBorder ||
                                                colors.line
                                          }
                                          alpha={
                                            prop === "Bg"
                                              ? alphaControl(
                                                  field,
                                                  "输入框" + title + "背景",
                                                )
                                              : undefined
                                          }
                                          set={(value) =>
                                            edit({
                                              ...draft,
                                              areas: {
                                                ...area,
                                                [field]: value,
                                              },
                                            })
                                          }
                                        />
                                      );
                                    })}
                                  </fieldset>
                                );
                              })}
                          </div>
                        ))}
                      {tab === 2 &&
                        Object.keys(labels).map((k) => (
                          <label className="field" key={k}>
                            {labels[k]}
                            <input
                              value={draft[k] || ""}
                              onChange={(e) =>
                                edit({ ...draft, [k]: e.target.value })
                              }
                            />
                          </label>
                        ))}
                      {tab === 3 && (
                        <>
                          <h4>输入框旁照片</h4>
                          <input
                            ref={photoInput}
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (!f) return;
                              if (f.size > 180000)
                                return toast("照片需小于 180 KB");
                              const r = new FileReader();
                              r.onload = () =>
                                edit({
                                  ...draft,
                                  companion: {
                                    ...photo,
                                    dataUrl: r.result,
                                    enabled: true,
                                  },
                                });
                              r.readAsDataURL(f);
                            }}
                          />
                          {photo.dataUrl && (
                            <>
                              <img className="photo" src={photo.dataUrl} />
                              <Row title="显示">
                                <Toggle
                                  on={photo.enabled !== false}
                                  set={(enabled) =>
                                    edit({
                                      ...draft,
                                      companion: { ...photo, enabled },
                                    })
                                  }
                                />
                              </Row>
                              <Row title="位置">
                                <select
                                  value={photo.side || "auto"}
                                  onChange={(e) =>
                                    edit({
                                      ...draft,
                                      companion: {
                                        ...photo,
                                        side: e.target.value,
                                      },
                                    })
                                  }
                                >
                                  {["auto", "left", "right"].map((k, i) => (
                                    <option key={k} value={k}>
                                      {["自动", "左侧", "右侧"][i]}
                                    </option>
                                  ))}
                                </select>
                              </Row>
                              {["width", "offsetX", "offsetY"].map((k, i) => (
                                <Row
                                  key={k}
                                  title={["宽度", "水平偏移", "垂直偏移"][i]}
                                >
                                  <input
                                    type="number"
                                    value={photo[k] ?? [96, 0, 4][i]}
                                    onChange={(e) =>
                                      edit({
                                        ...draft,
                                        companion: {
                                          ...photo,
                                          [k]: +e.target.value,
                                        },
                                      })
                                    }
                                  />
                                </Row>
                              ))}
                              <button
                                onClick={() =>
                                  edit({ ...draft, companion: undefined })
                                }
                              >
                                移除照片
                              </button>
                            </>
                          )}
                        </>
                      )}
                      {tab === 4 && (
                        <WallpaperFields theme={draft} src={src} edit={(theme) => {
                          compare(false);
                          edit(theme);
                        }} />
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <h3>壁纸调整</h3>
                    <WallpaperFields theme={draft} src={src} edit={edit} />
                  </>
                )}
              </div>
            </div>
          </>
        )}
        {(page === 3 || page === 4) && (
          <>
            <div className="tools">
              <div className="theme-search">
                <Search />
                <input
                  aria-label="搜索名称、作者或标签"
                  placeholder="搜索名称、作者或标签"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </div>
              <select aria-label="主题分类" value={category} onChange={(e) => filter(e.target.value)}>
                {["全部", ...categories].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              <select aria-label="排序方式" value={sort} onChange={(e) => order(e.target.value)}>
                {[
                  "默认",
                  "名称",
                  "已安装优先",
                  ...(page === 3 ? ["下载量"] : []),
                ].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              <small>{visible.length} 个主题</small>
            </div>
            {data?.warning && <p>{data.warning}</p>}
            <div className="grid">
              {visible.map((t) => (
                <section className="card" key={t.id}>
                  <button className="cover" onClick={() => preview(t)}>
                    <img
                      className="thumb"
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      src={t.previewUrl}
                      alt={t.name}
                    />
                  </button>
                  <div>
                    <b>{t.name}</b>
                    <small>
                      {t.author || t.authorDisplayName} · v{t.version} ·{" "}
                      {t.license}
                    </small>
                    {remoteButton(t)}
                  </div>
                </section>
              ))}
            </div>
          </>
        )}
        {page === 10 && (
          <>
            <div className="box">
              <Row
                title={statusText}
                desc={status.error || `已识别 ${status.total ?? 0} 个窗口`}
              >
                <button disabled={launching} onClick={() =>
                  !m.isolated ? connectHost(true) : settings({ enabled: true }, true)
                }>
                  {launching ? "连接中…" : status.restartPid ? "重启并接管" : "立即接管"}
                </button>
              </Row>
              <Row
                title="自动接管"
                desc={m.macHost ? "发现可连接的新窗口后应用当前主题" : "先打开 Codex Skin，再启动 Codex 时自动应用主题。必要时会重新打开一次 Codex。"}
              >
                <Toggle
                  on={p.takeover}
                  set={(takeover) => settings({ takeover })}
                />
              </Row>
              {m.macHost && p.takeover && (
                <Row title="允许自动重启接管" desc="普通启动的 Codex 无法连接时，等待 20 秒并检查近期会话活动，再退出并重新打开。可能中断长任务。">
                  <Toggle
                    label="允许自动重启接管"
                    on={p.auto_restart}
                    set={(auto_restart) => settings({ auto_restart })}
                  />
                </Row>
              )}
              {m.macHost && (
                <Row title="随 Codex Skin 启动应用" desc="打开 Codex Skin 时，如果 Codex 尚未运行，自动启动并连接。">
                  <Toggle
                    on={p.launch_host}
                    set={(launch_host) => settings({ launch_host })}
                  />
                </Row>
              )}
              <Row title={m.macHost ? "Codex / ChatGPT 路径" : "原生 Codex 路径"}
                desc={detectedExecutable && !connection.executable ? "已自动识别" : undefined}>
                <input
                  className="wide"
                  placeholder="留空自动识别"
                  value={connection.executable || detectedExecutable}
                  title={connection.executable || detectedExecutable}
                  onFocus={(e) => { if (!connection.executable) e.target.select(); }}
                  onChange={(e) =>
                    fields({ ...connection, executable: e.target.value })
                  }
                />
              </Row>
              <div className="actions">
                <button disabled={launching} onClick={() => settings(connection)}>保存连接</button>
                <button
                  className="primary"
                  disabled={launching}
                  onClick={() => connectHost(false)}
                >
                  {launching ? "连接中…" : m.macHost ? "启动并连接" : "启动原生 Codex"}
                </button>
              </div>
            </div>
            <p>
              {m.macHost
                ? "路径留空时优先连接正在运行的 Codex。启动新应用时优先使用 Codex.app，其次是 ChatGPT.app。"
                : "路径留空时自动识别。若 Codex 已在运行，可点击「重启并接管」。"}
            </p>
          </>
        )}
        {page === 6 && (
          <div className="extensions-grid">
            <ImageService isolated={m.isolated} />
            <SearchService isolated={m.isolated} />
            <ProfileEditor
              status={status}
              initial={p.profile}
              save={(profile) => settings({ profile }, true)}
            />
            <ChatLayoutEditor
              key={p.chat_width}
              width={p.chat_width}
              enabled={p.chat_center}
              toggle={(chat_center) => settings({ chat_center }, true)}
              save={(chat_width) => settings({ chat_width })}
            />
            <section className="extension-card" aria-label="会话删除">
              <div className="ext-heading">
                <Trash2 />
                <h3>会话删除</h3>
                <Toggle
                  label="会话删除"
                  on={!!p.session_delete}
                  set={(session_delete) => settings({ session_delete }, true)}
                />
              </div>
              <small>右键具体项目可删除该项目的会话，右键「项目」标题可清空所有项目的会话。</small>
              <div className="ext-note">
                <Info />
                <div>
                  <small>包含已归档会话，跳过运行中或等待操作的会话。永久删除前会显示数量并要求确认。</small>
                  {p.session_delete && (
                    <small role="status">
                      {status.deleteWindows
                        ? "项目右键菜单已启用。"
                        : status.total
                          ? "等待 Codex 加载原生删除功能。"
                          : "等待连接 Codex 窗口。"}
                    </small>
                  )}
                </div>
              </div>
            </section>
            <SessionLogCard prefs={p} save={(delta) => settings(delta, true)} />
            <EnvironmentTime isolated={m.isolated} />
          </div>
        )}
        {page === 9 && (
          <div className="box">
            <Row title="程序外观">
              <select
                value={p.appearance}
                onChange={(e) => settings({ appearance: e.target.value })}
              >
                <option value="auto">跟随系统</option>
                <option value="light">浅色</option>
                <option value="dark">深色</option>
              </select>
            </Row>
            <Row title="开机自启动">
              <Toggle
                on={m.auto}
                set={async (on) => {
                  await api("startup", { on });
                  await reload();
                }}
              />
            </Row>
            <Row
              title="静默启动"
              desc="开机自启动时仅在托盘常驻，不打开主界面。手动启动仍会显示主界面。"
            >
              <Toggle on={p.silent} set={(silent) => settings({ silent })} />
            </Row>
            <Row title="自动展开和收起侧边栏"
              desc={autoSidebar && manuallyCollapsed
                ? "已手动收起，展开侧边栏后恢复自动调整。"
                : "窗口宽度不足 1080 px 时收起，达到 1080 px 时展开。手动收起后暂停自动调整。"}>
              <Toggle label="自动展开和收起侧边栏" on={autoSidebar}
                set={(sidebar_auto) => {
                  if (sidebar_auto) setNarrow(window.innerWidth < 1080);
                  return api("prefs", { sidebar_auto, sidebar_collapsed: !sidebar_auto && compact });
                }} />
            </Row>
            <WindowSizeSettings saved={p.window_size} save={async (window_size) => {
              await api("prefs", { window_size });
              await reload();
              toast("主窗口尺寸已保存");
            }} />
            <Row
              title="关闭窗口后常驻"
              desc={`关闭窗口后皮肤仍生效。要关闭皮肤，请在${m.macHost ? "菜单栏" : "系统托盘"}的 Codex Skin 中选择「恢复外观并退出」。「直接退出」只关闭 Codex Skin，不主动恢复外观。已启用的网关会继续运行，直到 Codex 完全退出。`}
            >
              <span className="resident-status">始终开启</span>
            </Row>
            <Row title="配置与主题库" desc={m.dir}>
              {null}
            </Row>
          </div>
        )}
        {page === 11 && (
          <div className="box about">
            <div className="about-brand">
              <img width="48" src="/logo.svg" alt="" />
              <div>
                <h2>Codex Skin</h2>
                <small>{packageInfo.version}　·　PubbleUp　·　AGPL-3.0-only</small>
              </div>
            </div>
            <p>
              基于 CodexPlusPlus 和 Codex Dream Skin Studio
              的开源皮肤组件。独立项目，与 OpenAI 无隶属关系。
            </p>
            <section className="update-panel">
              <Row title="在线更新" desc={"官方正式版 · " + platformLabel}>
                <button onClick={() => api("release")}>
                  查看发行页 <ArrowUpRight />
                </button>
              </Row>
              <Row
                title="启动时自动检查"
                desc="发现新版本时提醒，确认后才会下载安装。"
              >
                <Toggle
                  on={p.autoUpdate !== false}
                  set={(autoUpdate) => settings({ autoUpdate })}
                />
              </Row>
              <div className="update-state" aria-live="polite">
                <div>
                  <strong>{updateLabel}</strong>
                  {progress && (
                    <progress
                      aria-label="下载进度"
                      value={progress.total ? progress.received : undefined}
                      max={progress.total || 1}
                    />
                  )}
                  {updateError && <small role="alert">{updateError}</small>}
                </div>
                <div className="actions">
                  <button
                    disabled={updating}
                    onClick={() => checkRelease(false)}
                  >
                    <RefreshCw />
                    检查更新
                  </button>
                  {available && (
                    <button
                      className="primary"
                      disabled={updating}
                      onClick={installRelease}
                    >
                      <CloudDownload />
                      下载安装
                    </button>
                  )}
                </div>
              </div>
            </section>
          </div>
        )}
      </main>
      {dragging && dropTarget && (
        <div className="file-drop" role="status">
          {dropTarget === packageFilter ? "松开以导入主题包" : "松开以更换壁纸"}
        </div>
      )}
      {dialog && (
        <div className="shade" onClick={() => preview(undefined)}>
          <section onClick={(e) => e.stopPropagation()}>
            <img src={dialog.previewUrl} alt={dialog.name} />
            <h3>{dialog.name}</h3>
            <p>
              {dialog.description || dialog.authorDisplayName} ·{" "}
              {dialog.license}
            </p>
            <div className="actions">
              {remoteButton(dialog)}
              <button onClick={() => preview(undefined)}>关闭</button>
            </div>
          </section>
        </div>
      )}
      {(busy || msg) && (
        <div className="toast" onClick={() => toast("")}>
          {busy || msg}
        </div>
      )}
    </>
  );
}
import { TrayPopup } from "./TrayPopup";
createRoot(document.getElementById("root")!).render(
  location.search.includes("tray=1") ? <TrayPopup /> : <App />,
);

function EnvironmentTime({ isolated }: { isolated: boolean }) {
  const [omitted, setOmitted] = use<boolean>();
  const [busy, setBusy] = use(false);
  const [error, setError] = use("");
  const label = "不发送环境信息里的当前时间";

  async function sync(omit?: boolean) {
    setBusy(true);
    setError("");
    try {
      setOmitted(await api<boolean>("environment_time", { omit }));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!isolated) void sync();
  }, [isolated]);

  return (
    <section className="extension-card environment-time" aria-label={label}>
      <div className="ext-heading">
        <EyeOff />
        <h3>{label}</h3>
        <Toggle
          label={label}
          on={!!omitted}
          disabled={isolated || busy || omitted === undefined}
          set={sync}
        />
      </div>
      <small>保留工作目录和 Shell 等信息，省去每轮变化的时间，有助于提高提示词缓存命中率。</small>
      {error ? (
        <div className="ext-note">
          <small role="alert">{error}</small>
          <button type="button" onClick={() => sync()}>重新读取</button>
        </div>
      ) : (
        <small role="status" className="ext-note">
          <Info />
          {isolated ? "隔离模式下不可用"
            : omitted === undefined ? "正在读取配置…"
            : busy ? "正在保存…"
            : "切换后自动保存，对新会话生效。"}
        </small>
      )}
    </section>
  );
}

function GatewayError({ message }: { message?: string }) {
  if (!message) return null;
  const detail = message.trim();
  const code = detail.match(/返回 HTTP (\d{3})/)?.[1];
  let summary = detail;
  if (detail.includes("旧版网关") || detail.includes("旧网关退出")) {
    summary = "等待网关交接";
  } else if (detail.includes("配置已变化")) {
    summary = "Codex 配置已变化";
  } else if (detail.includes("本地网关未就绪")) {
    summary = "网关未就绪，请重试";
  } else if (detail.includes("无法读取已保存的密钥")) {
    summary = "请重新填写密钥";
  } else if (code) {
    summary = "服务返回 HTTP " + code;
  }
  return <small className="gateway-error" role="alert" title={detail} aria-label={detail}>
    {summary}
  </small>;
}

function ApiKeyField({ service, target, saved, value, onChange, onClear, onError }: {
  service: "image" | "search";
  target: string;
  saved: boolean;
  value: string;
  onChange: (value: string) => void;
  onClear: () => void;
  onError: (message: string) => void;
}) {
  const [visible, reveal] = use(false);
  const [focused, focus] = use(false);
  const [hint, setHint] = use("");
  const [plain, setPlain] = use("");
  const stored = saved && !value;
  const id = service + "-key";
  const label = visible ? "隐藏密钥" : "显示密钥";

  function hide() {
    reveal(false);
    setPlain("");
  }

  useEffect(() => {
    window.addEventListener("blur", hide);
    return () => window.removeEventListener("blur", hide);
  }, []);

  useEffect(() => {
    let active = true;
    if (!stored) return;
    api<string>("api_key_display", { service, target, reveal: visible })
      .then((text) => {
        if (!active) return;
        if (visible) setPlain(text);
        else setHint(text);
      })
      .catch((e) => {
        if (!active) return;
        onError(String(e));
        hide();
      });
    return () => { active = false; };
  }, [service, target, stored, visible, onError]);

  const n = Math.min(4, Math.floor(value.length / 4));
  const masked = n ? value.slice(0, n) + "…" + value.slice(-n) : "…";
  const editing = !!value && focused && !visible;
  const placeholder = service === "image" ? "输入生图接口密钥" : "输入搜索服务密钥";
  return (
    <div className="field-wide">
      <label htmlFor={id}>{service === "search" ? target + " " : ""}API Key</label>
      <div className="ext-input image-secret">
        <KeyRound aria-hidden="true" />
        <input id={id} autoComplete="off" spellCheck={false} autoCapitalize="none"
          type={editing ? "password" : "text"}
          value={visible ? value || plain : editing ? value : ""}
          placeholder={value ? masked : saved ? hint || "已保存" : placeholder}
          onFocus={(e) => { focus(true); if (visible && stored) e.target.select(); }}
          onBlur={() => focus(false)}
          onChange={(e) => {
            if (!e.target.value) hide();
            onChange(e.target.value);
          }} />
        <button type="button" title={label} aria-label={label} aria-pressed={visible}
          onClick={() => visible ? hide() : reveal(true)}>
          {visible ? <EyeOff /> : <Eye />}
        </button>
        {saved && <button type="button" className="remove-key" title="清除已保存的密钥"
          onClick={onClear}><Trash2 /></button>}
      </div>
    </div>
  );
}

type ImageConfig = {
  baseUrl: string;
  model: string;
  size: string;
  quality: string;
  apiLogin: boolean;
  enabled: boolean;
};
type GatewayStatus = {
  running: boolean;
  pendingUpgrade?: boolean;
  statusUnknown?: boolean;
};

const handoffHint = "升级期间设置只读。请保持 Codex Skin 打开，完全退出 Codex，等此提示消失后再打开。";

function serviceLabel(status?: GatewayStatus & { enabled: boolean }) {
  if (!status?.enabled) return "未启用";
  if (status.statusUnknown) return "状态未知";
  if (!status.running) return "未连接";
  return status.pendingUpgrade ? "旧版运行中" : "运行中";
}

type ImageStatus = ImageConfig & GatewayStatus & {
  hasKey: boolean;
  error: string;
  chatSeen: boolean;
  imageCount: number;
  lastImage: string | null;
};

function ImageService({ isolated }: { isolated: boolean }) {
  const [saved, setSaved] = use<ImageStatus>();
  const [draft, setDraft] = use<ImageConfig>();
  const [key, setKey] = use("");
  const [revision, refreshKey] = use(0);
  const [models, setModels] = use<string[]>([]);
  const [preview, setPreview] = use("");
  const [busy, setBusy] = use("");
  const [notice, setNotice] = use("");
  const [error, setError] = use("");

  function load(value: ImageStatus) {
    setSaved(value);
    setDraft(value);
    setKey("");
    refreshKey((v) => v + 1);
    setError("");
  }
  useEffect(() => {
    api<ImageStatus>("image_status").then(load).catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    if ((!saved?.enabled && !saved?.pendingUpgrade) || busy || isolated) return;
    let active = true;
    const timer = window.setInterval(async () => {
      try {
        const next = await api<ImageStatus>("image_status");
        if (active) {
          setSaved(next);
          if (saved.error && !next.error) setError((prev) => prev === saved.error ? "" : prev);
        }
      } catch (e) {
        if (active) setError(String(e));
      }
    }, 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [saved?.enabled, saved?.pendingUpgrade, saved?.error, busy, isolated]);

  function change(patch: Partial<ImageConfig>) {
    if (!draft) return;
    if (patch.baseUrl !== undefined) {
      setModels([]);
      setKey("");
    }
    setDraft({ ...draft, ...patch });
    setNotice("");
    setError("");
    setPreview("");
  }

  async function run(action: string, enable = false, animated = false) {
    if (!saved || saved.pendingUpgrade || !draft || isolated || busy) return;
    setBusy(animated ? "gif_test" : action);
    setError("");
    setNotice("");
    setPreview("");
    try {
      if (action === "image_test" && !(await confirm(
        animated ? "将请求生成一张小球弹跳的循环 GIF，服务商可能按动图计费。"
          : "将向当前生图接口发送一条测试提示词，可能产生一张图片的费用。",
        { title: animated ? "测试动图" : "测试生图", okLabel: "生成", cancelLabel: "取消" },
      ))) return;
      if (action === "image_clear" && !(await confirm(
        "关闭生图网关并从本地加密存储中删除已保存的 API Key？",
        { title: "清除密钥", okLabel: "清除", cancelLabel: "取消" },
      ))) return;
      if (enable && !saved.running && !(await confirm(
        "Codex Skin 将修改 Codex 的 config.toml，让当前供应商的请求经过本机网关。原生生图的提示词和参考图将发往 " +
          draft.baseUrl + "，对话转发至原服务。启停生图工具后请重启 Codex。退出皮肤后，网关会继续运行到 Codex 关闭。",
        { title: "启用原生生图", okLabel: "保存并启用", cancelLabel: "取消" },
      ))) return;
      const data = { config: { ...draft, enabled: enable }, key };
      if (action === "image_models") {
        const items = await api<string[]>(action, data);
        setModels(items);
        setNotice(`连接成功，获取到 ${items.length} 个模型`);
      } else if (action === "image_test") {
        const result = await api<string>(action, { ...data, animated });
        setPreview(result);
        setNotice(animated ? "图片接口已返回多帧 GIF。此测试不经过 Codex 对话。"
          : "图片接口测试成功。此测试不经过 Codex 对话。");
      } else {
        const result = await api<ImageStatus>(action, data);
        load(result);
        setNotice(result.enabled !== saved.enabled || (result.running && (!saved.running || saved.apiLogin !== result.apiLogin))
          ? "已更新网关，请完全退出并重新启动 Codex。"
          : action === "image_clear" ? "已清除密钥" : "生图配置已保存");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }
  const hasKey = saved?.hasKey && saved.baseUrl === draft?.baseUrl.trim().replace(/\/+$/, "");
  const ready = draft?.baseUrl.trim() && (hasKey || key.trim());
  return (
    <section className="extension-card image-service" aria-label="生图工具">
      <fieldset disabled={isolated || !!busy || !saved || saved.pendingUpgrade}>
        <div className="ext-heading">
          <ImagePlus />
          <h3>生图工具</h3>
          <GatewayError message={error || saved?.error} />
          <Toggle label="生图工具" on={!!saved?.enabled}
            set={(on) => run(on ? "image_save" : "image_disable", on)} />
        </div>
        <small className="gateway-state" role="status">
          <span className={saved?.running ? "running" : ""}>
            {serviceLabel(saved)}
          </span>
          {isolated ? "隔离模式下不可用"
            : !saved ? (error ? "配置加载失败" : "正在读取配置…")
            : saved.pendingUpgrade ? handoffHint
            : !saved.enabled ? "为 Codex 的原生生图工具配置图片服务。"
            : !saved.running ? "若未自动恢复，请检查配置后重新连接。"
            : saved.imageCount ? `原生图片请求 ${saved.imageCount} 次，最近一次${saved.lastImage}`
            : saved.chatSeen ? "已收到对话，尚未收到原生图片请求。"
            : "正在等待 Codex 对话。若对话后仍无记录，请重启 Codex。"}
        </small>
        {draft && saved && (
          <>
            <div className="image-fields">
              <label className="field-wide">生图 Base URL
                <span className="ext-input">
                  <Link2 aria-hidden="true" />
                  <input placeholder="https://api.example.com/v1" spellCheck={false}
                    value={draft.baseUrl} onChange={(e) => change({ baseUrl: e.target.value })} />
                </span>
              </label>
              <ApiKeyField key={revision + ":" + saved.baseUrl + ":" + !!hasKey}
                service="image" target={saved.baseUrl} saved={!!hasKey} value={key}
                onChange={(text) => { setKey(text); change({}); setModels([]); }}
                onClear={() => run("image_clear")} onError={setError} />
              <ExtensionChoice id="image-model" label="生图模型" placeholder="输入或选择模型"
                value={draft.model} options={models.map((model) => [model, model])}
                onChange={(model) => change({ model })} />
              <ExtensionChoice id="image-login" label="内置 OpenAI 登录方式"
                value={draft.apiLogin ? "api" : "chatgpt"}
                options={[["chatgpt", "ChatGPT 账号"], ["api", "OpenAI API Key"]]}
                onChange={(login) => change({ apiLogin: login === "api" })} />
              <ExtensionChoice id="image-size" label="默认尺寸" placeholder="自动"
                value={draft.size}
                options={[["", "自动"], ["1024x1024", "1024x1024"], ["1536x1024", "1536x1024"], ["1024x1536", "1024x1536"]]}
                onChange={(size) => change({ size })} />
              <ExtensionChoice id="image-quality" label="默认质量"
                value={draft.quality} options={[["", "自动"], ["low", "低"], ["medium", "中"], ["high", "高"]]}
                onChange={(quality) => change({ quality })} />
            </div>
            <small>API Key 模式优先使用同地址的对话供应商。启停网关或切换登录方式后，请重启 Codex。</small>
            {preview && <img alt="生图测试结果" src={preview} />}
            {notice && !isolated && <small role="status">{notice}</small>}
            <div className="ext-footer">
              <ActionMenu name="生图工具测试" disabled={!ready}
                triggerContent={<>
                  <FlaskConical />
                  {busy === "image_models" ? "连接中…" : busy === "image_test" || busy === "gif_test" ? "生成中…" : "测试"}
                  <ChevronDown />
                </>}>
                <button role="menuitem" tabIndex={-1} title="测试连接并拉取模型" onClick={() => run("image_models")}>
                  <RefreshCw />测试连接
                </button>
                <button role="menuitem" tabIndex={-1} disabled={!draft.model.trim()} onClick={() => run("image_test")}>
                  <ImagePlus />测试生图
                </button>
                <button role="menuitem" tabIndex={-1} disabled={!draft.model.trim()} onClick={() => run("image_test", false, true)}>
                  <Film />测试动图
                </button>
              </ActionMenu>
              <button className="primary" disabled={!ready || !draft.model.trim()}
                onClick={() => run("image_save", saved.enabled)}>
                <Check />{busy === "image_save" ? "保存中…" : saved.enabled && !saved.running ? "保存并重新连接" : "保存配置"}
              </button>
            </div>
          </>
        )}
      </fieldset>
    </section>
  );
}

type SearchConfig = {
  provider: "Tavily" | "Exa";
  mode: "direct" | "nativeFirst";
  limit: number;
  enabled: boolean;
};
type SearchStatus = SearchConfig & GatewayStatus & {
  keys: string[];
  count: number;
  last: string | null;
  error: string;
};
type SearchPreview = { ms: number; results: { title: string; url: string }[] };

function SearchService({ isolated }: { isolated: boolean }) {
  const [saved, setSaved] = use<SearchStatus>();
  const [draft, setDraft] = use<SearchConfig>();
  const [key, setKey] = use("");
  const [revision, refreshKey] = use(0);
  const [busy, setBusy] = use("");
  const [error, setError] = use("");
  const [notice, setNotice] = use("");
  const [preview, setPreview] = use<SearchPreview>();

  function load(next: SearchStatus) {
    setSaved(next);
    const { provider, mode, limit, enabled } = next;
    setDraft({ provider, mode, limit, enabled });
    setKey("");
    refreshKey((v) => v + 1);
  }
  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const next = await api<SearchStatus>("search_status");
        if (active) {
          saved ? setSaved(next) : load(next);
          if (saved?.error && !next.error) setError((prev) => prev === saved.error ? "" : prev);
        }
      } catch (e) {
        if (active) setError(String(e));
      }
    }
    if (!saved) void refresh();
    const timer = (saved?.enabled || saved?.pendingUpgrade) && !busy && !isolated
      ? window.setInterval(refresh, 2500) : undefined;
    return () => { active = false; window.clearInterval(timer); };
  }, [!!saved, saved?.enabled, saved?.pendingUpgrade, saved?.error, busy, isolated]);

  function change(patch: Partial<SearchConfig>) {
    if (!draft) return;
    if (patch.provider && patch.provider !== draft.provider) {
      setKey("");
    }
    setDraft({ ...draft, ...patch });
    setError("");
    setNotice("");
    setPreview(undefined);
  }
  async function run(action: string, enabled = !!saved?.enabled) {
    if (isolated || !saved || saved.pendingUpgrade || !draft || busy) return;
    setBusy(action);
    setError("");
    setNotice("");
    setPreview(undefined);
    try {
      const name = draft.provider;
      if (action === "search_test" && !(await confirm(
        "将使用 " + name + " 搜索“Rust programming language”，可能消耗搜索额度。",
        { title: "测试搜索", okLabel: "搜索", cancelLabel: "取消" },
      ))) return;
      if (action === "search_clear" && !(await confirm(
        "从本地加密存储中删除 " + name + " 的密钥？" +
          (name === saved.provider && saved.enabled ? "这会同时关闭联网搜索。" : ""),
        { title: "清除密钥", okLabel: "清除", cancelLabel: "取消" },
      ))) return;
      if (action === "search_save" && enabled && (!saved.running || saved.provider !== name) &&
        !(await confirm(
          "Codex Skin 会临时修改 config.toml，让第三方 Responses 对话经过本机 HTTP 网关。搜索时会把模型生成的关键词和搜索限制发送至 " +
          name + "，可能消耗额度。首次启用后请重启 Codex。退出皮肤后，网关会继续运行到 Codex 关闭。",
          { title: "启用联网搜索", okLabel: "保存并启用", cancelLabel: "取消" },
        ))) return;
      const data = { config: { ...draft, enabled }, key: action === "search_save" || action === "search_test" ? key : "" };
      if (action === "search_test") {
        const result = await api<SearchPreview>(action, data);
        setPreview(result);
        setNotice(name + " 返回 " + result.results.length + " 条结果，用时 " + result.ms + " ms");
      } else {
        const result = await api<SearchStatus>(action, data);
        load(result);
        setNotice(saved.enabled !== result.enabled || (!saved.running && result.running)
          ? "已更新网关，请完全退出并重新启动 Codex。"
          : action === "search_clear" ? "已清除 " + name + " 密钥" : "搜索配置已保存");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }
  const hasKey = draft && saved?.keys.includes(draft.provider);
  const ready = !!(hasKey || key.trim());
  return (
    <section className="extension-card image-service" aria-label="联网搜索">
      <fieldset disabled={isolated || !!busy || !saved || saved.pendingUpgrade}>
        <div className="ext-heading">
          <Globe />
          <h3>联网搜索</h3>
          <GatewayError message={error || saved?.error} />
          <Toggle label="联网搜索" on={!!saved?.enabled}
            disabled={!saved?.enabled && !ready}
            set={(on) => run(on ? "search_save" : "search_disable", on)} />
        </div>
        <small className="gateway-state" role="status">
          <span className={saved?.running ? "running" : ""}>
            {serviceLabel(saved)}{saved?.running && " · " + saved.provider}
          </span>
          {isolated ? "隔离模式下不可用" : !saved ? "正在读取配置…"
            : saved.pendingUpgrade ? handoffHint
            : !saved.enabled ? "为第三方 Responses 中转提供联网搜索。"
            : !saved.running ? "若未自动恢复，请检查配置后重新连接。"
            : "已接管 " + saved.count + " 次搜索" + (saved.last ? " · " + saved.last : "")}
        </small>
        {draft && saved && <>
          <div className="image-fields">
            <ExtensionChoice id="search-mode" label="搜索模式" value={draft.mode}
              options={[["direct", "直接替换"], ["nativeFirst", "原生优先"]]}
              onChange={(mode) => change({ mode: mode as SearchConfig["mode"] })} />
            <ExtensionChoice id="search-provider" label="搜索服务" value={draft.provider}
              options={[["Tavily", "Tavily"], ["Exa", "Exa"]]}
              onChange={(provider) => change({ provider: provider as SearchConfig["provider"] })} />
            <ApiKeyField key={revision + ":" + draft.provider + ":" + !!hasKey}
              service="search" target={draft.provider} saved={!!hasKey} value={key}
              onChange={(text) => { setKey(text); change({}); }}
              onClear={() => run("search_clear")} onError={setError} />
            <div className="field-wide">
              <ExtensionChoice id="search-limit" label="搜索结果数量" value={String(draft.limit)}
                options={Array.from({ length: 10 }, (_, i) => [String(i + 1), (i + 1) + " 条"])}
                onChange={(limit) => change({ limit: Number(limit) })} />
            </div>
          </div>
          <small>{draft.mode === "direct"
            ? "模型请求联网时直接使用 " + draft.provider + "。需要中转支持函数调用。"
            : "仅在原生搜索明确不可用且尚未输出时切换。遇到空结果或输出中断，请改用直接替换。"}
            启停后请重启 Codex。</small>
          {preview && !!preview.results.length && <ol className="search-preview">
            {preview.results.map(({ title, url }, i) => <li key={i}>
              <strong>{title || url}</strong><small>{url}</small>
            </li>)}
          </ol>}
          {notice && <small role="status">{notice}</small>}
          <div className="ext-footer">
            <button disabled={!ready} onClick={() => run("search_test")}>
              <Globe />{busy === "search_test" ? "搜索中…" : "测试搜索"}
            </button>
            <button className="primary" disabled={!ready} onClick={() => run("search_save")}>
              <Check />{busy === "search_save" ? "保存中…" : saved.enabled && !saved.running ? "保存并重新连接" : "保存配置"}
            </button>
          </div>
        </>}
      </fieldset>
    </section>
  );
}

function ChatLayoutEditor({
  width,
  enabled,
  toggle,
  save,
}: {
  width: number;
  enabled: boolean;
  toggle: (on: boolean) => void;
  save: (value: number) => void;
}) {
  const [value, setValue] = use(String(width));
  const current = Number(value);
  const valid = Number.isInteger(current) && current >= 320 && current <= 7680;
  const size = valid ? current : width;
  function commit(next: number) {
    setValue(String(next));
    if (next !== width) save(next);
  }
  return (
    <section className="extension-card chat-layout" aria-label="对话布局">
      <div className="ext-heading">
        <MessagesSquare />
        <h3>对话居中</h3>
        <Toggle label="对话居中" on={enabled} set={toggle} />
      </div>
      <small>消息与输入框居中显示，随窗口宽度自动适配。</small>
      <div className="chat-diagram" aria-hidden="true">
        <div className="mini-window">
          <div className="mini-nav">
            <PanelLeft />
            <i />
            <i />
            <i />
          </div>
          <div className="mini-page">
            <div
              className="mini-thread"
              style={{ width: `${Math.min(98, (100 * size) / 1920)}%` }}
            >
              <i />
              <i />
              <i />
              <div>
                <ArrowUp />
              </div>
            </div>
          </div>
        </div>
      </div>
      <div className="ext-width">
        <label htmlFor="thread-width">最大宽度</label>
        <div>
          <input
            id="thread-width"
            type="number"
            aria-label="对话最大宽度（像素）"
            min={320}
            max={7680}
            value={value}
            onChange={(e) => setValue(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.currentTarget.value = String(width);
                setValue(String(width));
              }
              if (e.key === "Escape" || e.key === "Enter")
                e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const input = e.currentTarget;
              commit(
                input.validity.valid && Number.isInteger(input.valueAsNumber)
                  ? input.valueAsNumber
                  : width,
              );
            }}
          />
          <span>px</span>
        </div>
      </div>
      <div className="width-presets">
        {[800, 1080, 1360].map((w, i) => (
          <button
            type="button"
            key={w}
            aria-pressed={size === w}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => commit(w)}
          >
            {["紧凑", "标准", "宽屏"][i]}
            <small>{w}</small>
          </button>
        ))}
      </div>
      <small>范围 320–7680 px，回车或移开焦点后自动保存。</small>
      <div className="ext-note">
        <Info />
        <small>可独立于皮肤使用。开启后，优先使用这里设置的宽度。</small>
      </div>
    </section>
  );
}

function ProfileEditor({
  status,
  initial,
  save,
}: {
  status: Dict;
  initial: Dict;
  save: (profile: Dict) => Promise<void>;
}) {
  const [draft, setDraft] = use<Dict>(initial);
  const [message, notice] = use("");
  const [busy, pending] = use(false);
  const picker = useRef<HTMLInputElement>(null);
  function change(patch: Dict) {
    setDraft((prev) => ({ ...prev, ...patch }));
    notice("");
  }
  async function choose(file: File) {
    pending(true);
    try {
      if (
        file.size > 10 * 1024 * 1024 ||
        !["image/png", "image/jpeg", "image/webp"].includes(file.type)
      )
        throw Error();
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 160;
      const side = Math.min(bitmap.width, bitmap.height);
      canvas
        .getContext("2d")!
        .drawImage(
          bitmap,
          (bitmap.width - side) / 2,
          (bitmap.height - side) / 2,
          side,
          side,
          0,
          0,
          160,
          160,
        );
      bitmap.close();
      change({ avatar: canvas.toDataURL("image/png") });
    } catch {
      notice("请选择不超过 10 MB 的 PNG、JPG 或 WebP 图片。");
    } finally {
      pending(false);
    }
  }
  return (
    <form
      className="extension-card extension-profile"
      onSubmit={async (e) => {
        e.preventDefault();
        pending(true);
        const profile = {
          ...draft,
          name: draft.name.trim(),
          username: draft.username.trim(),
          email: draft.email.trim(),
        };
        try {
          await save(profile);
          setDraft(profile);
          notice("资料已保存");
        } catch (err) {
          notice(String(err));
        } finally {
          pending(false);
        }
      }}
    >
      <div className="ext-heading">
        <UserRound />
        <h3>虚拟账号资料</h3>
        <Toggle label="虚拟账号资料" on={draft.enabled} set={(enabled) => change({ enabled })} />
      </div>
      <small>仅更改侧栏和账号菜单的显示，不影响登录或订阅。</small>
      <div className="profile-identity">
        <div className="profile-avatar">
          {draft.avatar ? (
            <img src={draft.avatar} alt="头像预览" />
          ) : (
            Array.from(String(draft.name).trim())[0] || <ImagePlus />
          )}
        </div>
        <div className="identity-text">
          <strong>{draft.name.trim() || "默认名字"}</strong>
          <small>
            {draft.username.trim()
              ? "@" + draft.username.trim().replace(/^@/, "")
              : draft.email.trim() || "默认资料"}
          </small>
        </div>
        <input
          hidden
          style={{ display: "none" }}
          ref={picker}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void choose(f);
          }}
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          <ImagePlus />
          {draft.avatar ? "更换头像" : "选择头像"}
        </button>
        {draft.avatar && (
          <button
            type="button"
            className="icon-button remove-avatar"
            disabled={busy}
            aria-label="移除头像"
            title="移除头像"
            onClick={() => change({ avatar: "" })}
          >
            <Trash2 />
          </button>
        )}
      </div>
      <small className="avatar-format">
        自动居中裁剪 · PNG、JPG 或 WebP · 最大 10 MB
      </small>
      <div className="profile-fields">
        {Object.entries({
          name: "名字",
          username: "用户名",
          email: "邮箱",
        }).map(([key, title]) => (
          <label key={key}>
            {title}
            <span className="ext-input">
              {key === "name" ? <UserRound /> : key === "username" ? <AtSign /> : <Mail />}
              <input
                aria-label={title}
                placeholder="留空使用默认值"
                type={key === "email" ? "email" : "text"}
                maxLength={key === "email" ? 254 : 64}
                value={draft[key]}
                onChange={(e) => change({ [key]: e.target.value })}
              />
            </span>
          </label>
        ))}
      </div>
      <div className="ext-footer">
        <div role="status" aria-live="polite">
          <small>
            {JSON.stringify(draft) !== JSON.stringify(initial) && !message
              ? "有未保存的更改"
              : message}
          </small>
          <small>
            {!initial.enabled
              ? "资料显示已关闭"
              : ![
                    initial.name,
                    initial.username,
                    initial.email,
                    initial.avatar,
                  ].some(Boolean)
                ? "使用默认资料"
                : status.profileWindows
                  ? `已在 ${status.profileWindows} 个窗口显示`
                  : status.total
                    ? "等待账号入口显示"
                    : "等待 Codex 连接"}
          </small>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            change({
              enabled: false,
              name: "",
              username: "",
              email: "",
              avatar: "",
            })
          }
        >
          清空
        </button>
        <button className="primary" disabled={busy}>
          保存并应用资料
        </button>
      </div>
    </form>
  );
}
