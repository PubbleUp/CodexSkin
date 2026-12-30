import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpToLine, ArrowDownToLine, Check, GripVertical } from "lucide-react";
import "./theme-order.css";

export type Theme = { id: string; name: string; builtin: boolean; appearance: string };
export const HOME_THEME_LIMIT = 7;

type Props = {
  themes: Theme[];
  thumbnail: (id: string) => ReactNode;
  save: (ordered: Theme[]) => Promise<void>;
  cancel: () => void;
};

type Drag = {
  pointer: number;
  from: number;
  start: number;
  y: number;
  height: number;
  frame: number;
};

export function ThemeOrder({ themes, thumbnail, save, cancel }: Props) {
  const [order, setOrder] = useState(themes);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [announcement, announce] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<{ from: number; to: number; offset: number }>();
  const changed = order.some((theme, i) => theme.id !== themes[i]?.id);

  function move(from: number, to: number) {
    if (from === to || saving || drag.current) return;
    const next = [...order];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    setOrder(next);
    setError("");
    announce(`${item.name} 已移至第 ${to + 1} 位`);
    requestAnimationFrame(() => list.current?.children[to]?.scrollIntoView({ block: "nearest" }));
  }

  // Pointer capture leaves native file drops to Tauri and keeps the row
  // mounted in its original slot until release, even while scrolling.
  function position(d: Drag) {
    const offset = Math.max(-d.from * d.height,
      Math.min((order.length - 1 - d.from) * d.height, d.y + list.current!.scrollTop - d.start));
    return { from: d.from, to: d.from + Math.round(offset / d.height), offset };
  }
  function updateDrag() {
    const d = drag.current;
    const el = list.current;
    if (!d || !el) return;
    const rect = el.getBoundingClientRect();
    const edge = d.y < rect.top + 36 ? d.y - rect.top - 36 : Math.max(0, d.y - rect.bottom + 36);
    const before = el.scrollTop;
    el.scrollTop += Math.max(-14, Math.min(14, edge / 3));
    setPreview(position(d));
    d.frame = before !== el.scrollTop ? requestAnimationFrame(updateDrag) : 0;
  }
  function start(e: PointerEvent<HTMLSpanElement>, from: number) {
    if (saving || drag.current || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      pointer: e.pointerId, from, y: e.clientY,
      start: e.clientY + list.current!.scrollTop,
      height: e.currentTarget.parentElement!.getBoundingClientRect().height, frame: 0,
    };
    setPreview({ from, to: from, offset: 0 });
  }
  function stop(e: PointerEvent, commit: boolean) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    cancelAnimationFrame(d.frame);
    drag.current = null;
    setPreview(undefined);
    if (commit) {
      d.y = e.clientY;
      move(d.from, position(d).to);
    }
  }
  useEffect(() => () => {
    if (drag.current) cancelAnimationFrame(drag.current.frame);
  }, []);

  async function submit() {
    setSaving(true);
    setError("");
    try {
      await save(order);
    } catch (e) {
      setError("排序未保存，请重试。" + String(e));
      setSaving(false);
    }
  }

  return (
    <section className="theme-order" aria-label="自定义主题排序">
      <header>
        <h1>自定义排序</h1>
        <div className="actions">
          <button disabled={saving} onClick={cancel}>取消</button>
          <button className="primary" disabled={!changed || saving || !!preview} onClick={submit}>
            <Check />{saving ? "保存中…" : "保存排序"}
          </button>
        </div>
      </header>
      <div className="theme-order-info">
        <small>拖动左侧手柄或使用右侧箭头排序。首页展示前 {HOME_THEME_LIMIT} 个主题，新主题排在末尾。</small>
        <small>共 {order.length} 个主题</small>
      </div>
      {error && <small role="alert">{error}</small>}
      <span className="order-announcement" role="status">{announcement}</span>
      <ol ref={list} className="theme-order-list" aria-label="全部主题">
        {order.map((theme, i) => {
          const moving = preview?.from === i;
          let shift = 0;
          if (preview && !moving) {
            if (i > preview.from && i <= preview.to) shift = -1;
            if (i < preview.from && i >= preview.to) shift = 1;
          }
          const rank = (moving ? preview.to : i + shift) + 1;
          const actions = [
            ["置顶", 0, ArrowUpToLine],
            ["上移", i - 1, ArrowUp],
            ["下移", i + 1, ArrowDown],
            ["置底", order.length - 1, ArrowDownToLine],
          ] as const;
          return (
            <li key={theme.id} className={moving ? "moving" : undefined}
              style={{ transform: moving ? `translateY(${preview.offset}px)` : `translateY(${shift * 100}%)` }}>
              <span className="order-grip" title="拖动排序"
                onPointerDown={(e) => start(e, i)}
                onPointerMove={(e) => {
                  const d = drag.current;
                  if (d?.pointer !== e.pointerId) return;
                  d.y = e.clientY;
                  if (!d.frame) d.frame = requestAnimationFrame(updateDrag);
                }}
                onPointerUp={(e) => stop(e, true)}
                onPointerCancel={(e) => stop(e, false)}
                onLostPointerCapture={(e) => stop(e, false)}>
                <GripVertical />
              </span>
              <span className="order-rank">{rank}</span>
              <div className="order-thumb">{thumbnail(theme.id)}</div>
              <b title={theme.name}>{theme.name}</b>
              <small>{theme.builtin ? "内置" : "自定义"}</small>
              <div className="actions">
                {actions.map(([label, to, Icon]) => (
                  <button key={label} className="icon-button" title={label} aria-label={label + theme.name}
                    disabled={saving || to === i || to < 0 || to >= order.length}
                    onClick={() => move(i, to)}>
                    <Icon />
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
