import React, { useMemo, useState } from 'react';
import type { PrinterTempSample } from '../shared/types';

interface PrinterTempChartProps {
  samples: PrinterTempSample[];
}

const WIDTH = 640;
const HEIGHT = 210;
const PAD_LEFT = 42;
const PAD_RIGHT = 14;
const PAD_TOP = 14;
const PAD_BOTTOM = 26;

function buildPolyline(
  points: Array<{ x: number; y: number | null }>
): string {
  const segments: string[] = [];
  for (const pt of points) {
    if (pt.y === null) continue;
    segments.push(`${pt.x.toFixed(1)},${pt.y.toFixed(1)}`);
  }
  return segments.join(' ');
}

export function PrinterTempChart({ samples }: PrinterTempChartProps) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const chart = useMemo(() => {
    const plotW = WIDTH - PAD_LEFT - PAD_RIGHT;
    const plotH = HEIGHT - PAD_TOP - PAD_BOTTOM;

    const values: number[] = [];
    for (const s of samples) {
      if (s.nozzleActual !== null) values.push(s.nozzleActual);
      if (s.nozzleTarget !== null) values.push(s.nozzleTarget);
      if (s.bedActual !== null) values.push(s.bedActual);
      if (s.bedTarget !== null) values.push(s.bedTarget);
    }

    const maxRaw = values.length > 0 ? Math.max(...values) : 100;
    const yMax = Math.max(80, Math.ceil((maxRaw + 15) / 20) * 20);
    const yMin = 0;

    const toX = (idx: number) => {
      if (samples.length <= 1) return PAD_LEFT + plotW / 2;
      return PAD_LEFT + (idx / (samples.length - 1)) * plotW;
    };
    const toY = (val: number | null) => {
      if (val === null) return null;
      const ratio = (val - yMin) / Math.max(1, yMax - yMin);
      return PAD_TOP + (1 - Math.max(0, Math.min(1, ratio))) * plotH;
    };

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
      value: Math.round(yMin + t * (yMax - yMin)),
      y: PAD_TOP + (1 - t) * plotH,
    }));

    return {
      plotW,
      plotH,
      yTicks,
      toX,
      nozzleLine: buildPolyline(samples.map((s, i) => ({ x: toX(i), y: toY(s.nozzleActual) }))),
      nozzleTargetLine: buildPolyline(samples.map((s, i) => ({ x: toX(i), y: toY(s.nozzleTarget) }))),
      bedLine: buildPolyline(samples.map((s, i) => ({ x: toX(i), y: toY(s.bedActual) }))),
      bedTargetLine: buildPolyline(samples.map((s, i) => ({ x: toX(i), y: toY(s.bedTarget) }))),
    };
  }, [samples]);

  if (samples.length === 0) {
    return (
      <div className="flex h-[210px] items-center justify-center rounded-2xl border border-sky-200/10 bg-slate-950/40 px-6 text-center">
        <div className="space-y-1">
          <p className="text-xs font-medium text-slate-300">No live temperature samples yet</p>
          <p className="text-[11px] text-slate-500">
            Real nozzle and bed readings will plot here as soon as the printer sends WebSocket telemetry.
          </p>
        </div>
      </div>
    );
  }

  const activeSample = hoverIndex !== null ? samples[hoverIndex] ?? null : samples[samples.length - 1];
  const activeIdx = hoverIndex !== null ? hoverIndex : samples.length - 1;

  const handleMouseMove = (event: React.MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const relX = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const clamped = Math.max(PAD_LEFT, Math.min(WIDTH - PAD_RIGHT, relX));
    const ratio = (clamped - PAD_LEFT) / Math.max(1, chart.plotW);
    const idx = Math.round(ratio * Math.max(0, samples.length - 1));
    setHoverIndex(idx);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-4 text-slate-300">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3.5 bg-sky-400" aria-hidden="true" />
            <span>Nozzle</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3.5 bg-amber-400" aria-hidden="true" />
            <span>Heated bed</span>
          </span>
          <span className="text-slate-500">Dashed = target</span>
        </div>
        {activeSample && (
          <div className="flex items-center gap-3 font-mono text-[11px] text-slate-400 tabular-nums">
            <span className="text-sky-300">
              {activeSample.nozzleActual !== null ? `${activeSample.nozzleActual.toFixed(1)}°C` : '—'}
              {activeSample.nozzleTarget !== null ? ` / ${activeSample.nozzleTarget.toFixed(0)}°` : ''}
            </span>
            <span className="text-amber-300">
              {activeSample.bedActual !== null ? `${activeSample.bedActual.toFixed(1)}°C` : '—'}
              {activeSample.bedTarget !== null ? ` / ${activeSample.bedTarget.toFixed(0)}°` : ''}
            </span>
            <span>{new Date(activeSample.ts).toLocaleTimeString('pt-PT')}</span>
          </div>
        )}
      </div>

      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="h-[210px] w-full select-none"
        role="img"
        aria-label="Live nozzle and heated bed temperature history"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIndex(null)}
      >
        {chart.yTicks.map((tick) => (
          <g key={tick.value}>
            <line
              x1={PAD_LEFT}
              x2={WIDTH - PAD_RIGHT}
              y1={tick.y}
              y2={tick.y}
              stroke="rgba(148,163,184,0.12)"
              strokeWidth="1"
            />
            <text
              x={PAD_LEFT - 8}
              y={tick.y + 3.5}
              textAnchor="end"
              fill="#64748b"
              fontSize="10"
              fontFamily="JetBrains Mono, ui-monospace, monospace"
            >
              {tick.value}°
            </text>
          </g>
        ))}

        {chart.nozzleTargetLine && (
          <polyline
            fill="none"
            stroke="rgba(56,189,248,0.45)"
            strokeWidth="1.25"
            strokeDasharray="4 4"
            points={chart.nozzleTargetLine}
          />
        )}
        {chart.bedTargetLine && (
          <polyline
            fill="none"
            stroke="rgba(245,158,11,0.45)"
            strokeWidth="1.25"
            strokeDasharray="4 4"
            points={chart.bedTargetLine}
          />
        )}
        {chart.nozzleLine && (
          <polyline
            fill="none"
            stroke="#38bdf8"
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={chart.nozzleLine}
          />
        )}
        {chart.bedLine && (
          <polyline
            fill="none"
            stroke="#f59e0b"
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={chart.bedLine}
          />
        )}

        {hoverIndex !== null && (
          <line
            x1={chart.toX(activeIdx)}
            x2={chart.toX(activeIdx)}
            y1={PAD_TOP}
            y2={HEIGHT - PAD_BOTTOM}
            stroke="rgba(226,232,240,0.28)"
            strokeWidth="1"
          />
        )}

        <text
          x={PAD_LEFT}
          y={HEIGHT - 6}
          fill="#64748b"
          fontSize="10"
          fontFamily="JetBrains Mono, ui-monospace, monospace"
        >
          {new Date(samples[0].ts).toLocaleTimeString('pt-PT')}
        </text>
        <text
          x={WIDTH - PAD_RIGHT}
          y={HEIGHT - 6}
          textAnchor="end"
          fill="#64748b"
          fontSize="10"
          fontFamily="JetBrains Mono, ui-monospace, monospace"
        >
          {samples.length} sample{samples.length === 1 ? '' : 's'}
        </text>
      </svg>
    </div>
  );
}
