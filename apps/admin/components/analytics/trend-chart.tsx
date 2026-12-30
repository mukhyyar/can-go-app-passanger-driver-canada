'use client';

import { useState, type KeyboardEvent, type PointerEvent } from 'react';

export type TrendSeries = { label: string; color: string; values: number[] };

const W = 640;
const H = 230;
const PAD = { left: 46, right: 14, top: 12, bottom: 26 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

/** A round axis top with four equal steps: 7 -> 8, 230 -> 400, 9100 -> 10000. */
function axisTop(max: number) {
  const step = Math.max(1, max / 4);
  const size = 10 ** Math.floor(Math.log10(step));
  return 4 * size * ([1, 2, 2.5, 5, 10].find((m) => m * size >= step && Number.isInteger(m * size)) ?? 10);
}

/** Values over time on one axis, with every value readable by pointing at it. */
export function TrendChart({
  title,
  labels,
  series,
  format = (n) => n.toLocaleString(),
  axisFormat = format,
}: {
  title: string;
  labels: string[];
  series: TrendSeries[];
  format?: (n: number) => string;
  /** Shorter numbers for the axis, which has little room. */
  axisFormat?: (n: number) => string;
}) {
  const [at, setAt] = useState<number | null>(null);
  const last = labels.length - 1;
  if (last < 0) return <p className="muted">No data for this period.</p>;

  const top = axisTop(Math.max(1, ...series.flatMap((s) => s.values)));
  const x = (i: number) => PAD.left + (last ? (i / last) * PLOT_W : PLOT_W / 2);
  const y = (v: number) => PAD.top + PLOT_H - (Math.max(0, v) / top) * PLOT_H;
  const every = Math.ceil(labels.length / 7);

  const point = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const plotX = ((e.clientX - box.left) / box.width) * W - PAD.left;
    setAt(Math.min(last, Math.max(0, Math.round((plotX / PLOT_W) * last))));
  };
  const key = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setAt((i) => Math.min(last, Math.max(0, (i ?? (step > 0 ? -1 : last + 1)) + step)));
  };

  return (
    <div className="trend">
      {series.length > 1 && (
        <div className="trend-legend">
          {series.map((s) => (
            <span key={s.label}>
              <i style={{ background: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      )}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={title}
        tabIndex={0}
        onPointerMove={point}
        onPointerDown={point}
        onPointerLeave={() => setAt(null)}
        onKeyDown={key}
        onBlur={() => setAt(null)}
      >
        {[0, 1, 2, 3, 4].map((i) => {
          const v = (top / 4) * i;
          return (
            <g key={i}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} stroke="var(--line)" />
              <text x={PAD.left - 8} y={y(v) + 4} textAnchor="end">
                {axisFormat(v)}
              </text>
            </g>
          );
        })}
        {labels.map((l, i) =>
          i % every === 0 ? (
            <text key={l} x={x(i)} y={H - 6} textAnchor={i === 0 && last ? 'start' : i === last && last ? 'end' : 'middle'}>
              {l}
            </text>
          ) : null,
        )}
        {at != null && <line x1={x(at)} x2={x(at)} y1={PAD.top} y2={PAD.top + PLOT_H} stroke="var(--muted)" />}
        {series.map((s) => (
          <g key={s.label}>
            <polyline
              points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')}
              fill="none"
              stroke={s.color}
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {(at != null || !last) && (
              <circle cx={x(at ?? 0)} cy={y(s.values[at ?? 0] ?? 0)} r="4.5" fill={s.color} stroke="var(--panel)" strokeWidth="2" />
            )}
          </g>
        ))}
      </svg>
      {at != null && (
        <div
          className="trend-tip"
          style={{ left: `${(x(at) / W) * 100}%`, transform: `translateX(${at > last / 2 ? 'calc(-100% - 10px)' : '10px'})` }}
        >
          <div className="muted">{labels[at]}</div>
          {series.map((s) => (
            <div key={s.label}>
              <i style={{ background: s.color }} />
              <strong>{format(s.values[at] ?? 0)}</strong> {s.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
