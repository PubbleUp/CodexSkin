import React, { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowUpRight,
  Power,
  SunMoon,
  Plug,
  PanelTop,
  Palette,
  ChevronRight,
  RotateCcw,
  RefreshCw,
  X,
} from "lucide-react";
import "./tray.css";
type Prefs = {
  enabled: boolean;
  follow: boolean;
  takeover: boolean;
  day: string;
  night: string;
  selected: string;
  appearance: string;
};
type Overview = {
  isolated: boolean;
  prefs: Prefs;
  themes: { id: string; name: string }[];
  dark: boolean;
};
type Status = { total: number; applied: number; dark: boolean };
const call = <T,>(action: string, data: object = {}) =>
  invoke<T>("api", { action, data });
const act = (key: string) => call("tray_action", { key });
const options = [
  ["enabled", "启用皮肤", Palette],
  ["follow", "跟随系统明暗", SunMoon],
  ["takeover", "自动接管", Plug],
] as const;
export function TrayPopup() {
  const [menu, setMenu] = useState(false),
    [model, setModel] = useState<Overview>(),
    [status, setStatus] = useState<Status>(),
    [err, error] = useState(""),
    [pending, busy] = useState(false),
    [target, setTarget] = useState<string | null>(),
    [checkFailed, setCheckFailed] = useState(false),
    [confirming, setConfirming] = useState<string>(),
    [launching, setLaunching] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const request = useRef<Promise<string | null> | null>(null);
  const checkTarget = async () => {
    if (request.current) return;
    const probe = call<string | null>("tray_target");
    request.current = probe;
    try {
      const id = await probe;
      if (probe !== request.current) return;
      setTarget(id);
      setCheckFailed(false);
      setConfirming((prev) => (prev === id ? prev : undefined));
    } catch (e) {
      if (probe !== request.current) return;
      setTarget(undefined);
      setCheckFailed(true);
      setConfirming(undefined);
      error(String(e));
    } finally {
      if (request.current === probe) request.current = null;
    }
  };
  useEffect(() => {
    document.documentElement.classList.add("popup");
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") void act("hide");
    };
    window.addEventListener("keydown", key);
    window.addEventListener("contextmenu", (e) => e.preventDefault());
    const refresh = async (shown = false) => {
      const info = await call<{ menu: boolean; smoke: boolean }>("popup");
      setMenu(info.menu);
      error("");
      const data = await call<Overview>("overview");
      setModel(data);
      if (!info.menu && !data.isolated) void checkTarget();
      if (shown && info.smoke)
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const el = root.current;
            if (el?.dataset.menu === String(info.menu))
              void call("tray_rendered", {
                menu: info.menu,
                text: el.innerText,
                overflow: Math.max(
                  el.scrollHeight - el.clientHeight,
                  el.scrollWidth - el.clientWidth,
                ),
                size: [el.clientWidth + 2, el.clientHeight + 2],
                switches: Array.from(
                  el.querySelectorAll(".toggle"),
                  (track) => {
                    const r = track.getBoundingClientRect();
                    const dot = track
                      .querySelector("i")!
                      .getBoundingClientRect();
                    return [
                      dot.top - r.top,
                      r.bottom - dot.bottom,
                      track.classList.contains("active")
                        ? r.right - dot.right
                        : dot.left - r.left,
                    ];
                  },
                ),
              });
          }),
        );
    };
    const subscriptions = [
      listen<boolean>("popup-refresh", (e) => {
        setConfirming(undefined);
        setCheckFailed(false);
        setMenu(e.payload);
        void refresh(true);
      }),
      listen<Status>("status", (e) => setStatus(e.payload)),
      listen<Prefs>("prefs-changed", (e) =>
        setModel((v) => (v ? { ...v, prefs: e.payload } : v)),
      ),
    ];
    void refresh();
    return () => {
      window.removeEventListener("keydown", key);
      subscriptions.forEach((p) => p.then((f) => f()));
    };
  }, []);
  const prefs = model?.prefs,
    dark = status?.dark ?? model?.dark;
  useEffect(() => {
    document.documentElement.dataset.mode =
      prefs?.appearance === "auto"
        ? dark
          ? "dark"
          : "light"
        : prefs?.appearance;
  }, [dark, prefs?.appearance]);
  useEffect(() => {
    if (status && !menu && model && !model.isolated && !launching && document.hasFocus())
      void checkTarget();
  }, [status, model?.isolated]);
  if (!prefs) return null;
  const id = prefs.follow ? (dark ? prefs.night : prefs.day) : prefs.selected;
  const current = model?.themes.find((t) => t.id === id)?.name;
  const switchPref = async (key: (typeof options)[number][0]) => {
    busy(true);
    error("");
    try {
      await call("prefs", { [key]: !prefs[key] });
      setStatus(
        await call<Status>(
          key === "enabled" && !prefs.enabled ? "apply" : "check",
        ),
      );
    } catch (e) {
      error(String(e));
    } finally {
      busy(false);
    }
  };
  const active = prefs.enabled && !!status?.applied;
  const checking = !model?.isolated && target === undefined;
  const actionLabel = checking
    ? checkFailed ? "重新检查 Codex" : "正在检查 Codex…"
    : target ? "重启 Codex" : "启动 Codex";
  const launch = async () => {
    if (pending || model?.isolated) return;
    if (target === undefined) {
      error("");
      setCheckFailed(false);
      await checkTarget();
      return;
    }
    if (target && confirming !== target) {
      setConfirming(target);
      return;
    }
    request.current = null;
    setConfirming(undefined);
    setLaunching(target ? "正在重启 Codex…" : "正在启动 Codex…");
    busy(true);
    error("");
    try {
      const result = await call<Status & { error?: string }>("tray_launch", { target });
      setStatus(result);
      if (result.error) error(result.error);
    } catch (e) {
      error(String(e));
    } finally {
      request.current = null;
      await checkTarget();
      setLaunching("");
      busy(false);
    }
  };
  return (
    <div
      ref={root}
      data-menu={menu}
      className={"tray-shell " + (menu ? "context" : "quick")}
    >
      {menu ? (
        <>
          <button onClick={() => act("open")}>
            <PanelTop />
            打开主界面
            <ArrowUpRight />
          </button>
          <hr />
          <button onClick={() => act("exit")}>
            <Power />
            恢复外观并退出
          </button>
        </>
      ) : (
        <>
          <div className="quick-brand">
            <img width="27" height="27" src="/logo.svg" />
            <b>Codex Skin</b>
            <span className={active ? "connected" : ""}>
              {!prefs.enabled
                ? "已关闭"
                : active
                  ? `${status?.applied} 个窗口生效`
                  : "等待连接"}
            </span>
          </div>
          <button className="current" onClick={() => act("open")}>
            <div>
              <small>
                {prefs.follow ? (dark ? "夜间主题" : "日间主题") : "当前主题"}
              </small>
              <strong>{current}</strong>
            </div>
            <ChevronRight />
          </button>
          {options.map(([key, label, Icon]) => (
            <button
              key={key}
              role="switch"
              aria-checked={prefs[key]}
              disabled={pending}
              onClick={() => switchPref(key)}
            >
              <Icon />
              {label}
              <span className={"toggle " + (prefs[key] ? "active" : "")}>
                <i />
              </span>
            </button>
          ))}
          <div className="quick-actions">
            {confirming ? (
              <>
                <small>可能中断任务</small>
                <button onClick={() => setConfirming(undefined)}>取消</button>
                <button className="codex-action" disabled={pending} onClick={launch}>
                  确认重启
                </button>
              </>
            ) : (
              <button
                className="codex-action"
                disabled={pending || model?.isolated || (checking && !checkFailed)}
                aria-busy={!!launching}
                onClick={launch}
              >
                {launching || checking ? <RefreshCw /> : target ? <RotateCcw /> : <Power />}
                {launching || actionLabel}
              </button>
            )}
          </div>
          {err && (
            <div className="quick-error" role="alert">
              {err}
              <button aria-label="关闭提示" onClick={() => error("")}><X /></button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
