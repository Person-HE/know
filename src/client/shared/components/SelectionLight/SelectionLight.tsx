// SelectionLight —— 表达层唯一极端夸张点：墨晕渗透（洇墨）
// 概念：「洇墨」。打开文档 = 一滴朱砂墨落在目录的纸面上，沿纤维洇开一条
// 墨痕渗向内容面板，目标面板边缘受墨吃色，晕染后余韵消散。
// 挂载一次到 AppShell（MainLayout），通过 window 事件按需触发，不与业务耦合。
import { useCallback, useEffect, useRef, useState } from 'react';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RevealPayload {
  from: Rect;
  to: Rect;
}

const EVT_REVEAL = 'kb:reveal';
const BLEED_MS = 800; // --duration-ink-bleed：渗透峰值专用

/** 给业务层用的触发函数：墨从源元素洇渗到目标元素 */
export function revealFromTo(from: Element | null, to: Element | null): void {
  if (!from || !to) return;
  const f = from.getBoundingClientRect();
  const t = to.getBoundingClientRect();
  if (!f.width || !f.height || !t.width || !t.height) return;
  const detail: RevealPayload = {
    from: { x: f.left, y: f.top, width: f.width, height: f.height },
    to: { x: t.left, y: t.top, width: t.width, height: t.height },
  };
  window.dispatchEvent(new CustomEvent<RevealPayload>(EVT_REVEAL, { detail }));
}

/** 墨从源滴到目标中心的洇渗路径（贝塞尔：先水平洇开再渗向目标） */
function buildPath(from: Rect, to: Rect): string {
  const x1 = from.x + from.width; // 源右缘
  const y1 = from.y + from.height / 2;
  const x2 = to.x + to.width / 2; // 目标中心
  const y2 = to.y + to.height / 2;
  const dx = Math.abs(x2 - x1);
  const cx1 = x1 + dx * 0.5;
  const cy1 = y1;
  const cx2 = x2 - dx * 0.4;
  const cy2 = y2;
  return `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`;
}

interface SoakState {
  rect: Rect;
  key: number;
}

export function SelectionLight() {
  const [pathD, setPathD] = useState<string | null>(null);
  const [pathRect, setPathRect] = useState<{ w: number; h: number } | null>(null);
  const [droplet, setDroplet] = useState<{ x: number; y: number; key: number } | null>(null);
  const [soaked, setSoaked] = useState<SoakState | null>(null);
  const keyRef = useRef(0);

  const onReveal = useCallback((e: Event) => {
    const d = (e as CustomEvent<RevealPayload>).detail;
    if (!d) return;
    const dPath = buildPath(d.from, d.to);
    setPathRect({ w: window.innerWidth, h: window.innerHeight });
    setPathD(dPath);
    setDroplet({
      x: d.from.x + d.from.width,
      y: d.from.y + d.from.height / 2,
      key: (keyRef.current += 1),
    });
    setSoaked((prev) => ({ rect: d.to, key: (prev?.key ?? 0) + 1 }));
  }, []);

  useEffect(() => {
    window.addEventListener(EVT_REVEAL, onReveal);
    return () => window.removeEventListener(EVT_REVEAL, onReveal);
  }, [onReveal]);

  // 渗透结束，清除墨痕与受墨层
  const handleBleedEnd = useCallback(() => {
    setPathD(null);
    setPathRect(null);
    setDroplet(null);
  }, []);

  return (
    <>
      {pathD && pathRect && (
        <svg
          className="pointer-events-none fixed inset-0 z-[var(--z-popover)]"
          width={pathRect.w}
          height={pathRect.h}
          aria-hidden="true"
        >
          {/* 墨痕：朱砂沿路径洇开的湿痕——宽笔、柔边、渐隐尾 */}
          <path
            d={pathD}
            fill="none"
            pathLength={1}
            strokeDasharray="1"
            strokeDashoffset="1"
            stroke="var(--color-melt-500, var(--color-primary))"
            strokeWidth="7"
            strokeLinecap="round"
            opacity="0.35"
            filter="blur(4px)"
            style={{
              animation: `selection-trace ${BLEED_MS}ms var(--ease-bleed) forwards`,
            }}
          />
          {/* 墨核：渗透前沿的高浓度墨线（细于湿痕、快于晕开） */}
          <path
            d={pathD}
            fill="none"
            pathLength={1}
            strokeDasharray="1"
            strokeDashoffset="1"
            stroke="var(--color-melt-600, var(--color-primary-hover))"
            strokeWidth="2.5"
            strokeLinecap="round"
            style={{
              animation: `selection-trace ${BLEED_MS * 0.85}ms var(--ease-bleed) forwards`,
            }}
          />
          {/* 墨滴前沿：随渗透推进的浓缩墨珠 */}
          <circle
            r="6"
            fill="var(--color-melt-600, var(--color-primary))"
            onAnimationEnd={handleBleedEnd}
            style={{
              offsetPath: `path('${pathD}')`,
              offsetDistance: '0%',
              animation: `comet-travel ${BLEED_MS}ms var(--ease-bleed) forwards`,
              filter: 'blur(0.5px) drop-shadow(0 0 8px color-mix(in oklab, var(--color-melt-500, var(--color-primary)) 60%, transparent))',
            }}
          />
        </svg>
      )}

      {/* 源点洇墨：墨滴落在纸面洇开的一圈朱砂 */}
      {droplet && (
        <div
          key={droplet.key}
          className="ink-bleed-splash pointer-events-none fixed z-[calc(var(--z-popover)-1)]"
          style={{
            left: droplet.x,
            top: droplet.y,
            width: 72,
            height: 72,
            marginLeft: -36,
            marginTop: -36,
            borderRadius: '50%',
            background:
              'radial-gradient(circle, color-mix(in oklab, var(--color-melt-400, var(--color-primary)) 55%, transparent) 0%, color-mix(in oklab, var(--color-melt-500, var(--color-primary)) 28%, transparent) 45%, transparent 70%)',
          }}
        />
      )}

      {/* 目标面板受墨：朱砂从边缘渗入后定色消散 */}
      {soaked && (
        <div
          key={soaked.key}
          className="pointer-events-none fixed z-[calc(var(--z-popover)-1)]"
          style={{
            left: soaked.rect.x,
            top: soaked.rect.y,
            width: soaked.rect.width,
            height: soaked.rect.height,
            borderRadius: 'var(--radius-md)',
            animation: `ink-soak-target 1400ms var(--ease-bleed) forwards`,
          }}
        />
      )}
    </>
  );
}

SelectionLight.displayName = 'SelectionLight';
