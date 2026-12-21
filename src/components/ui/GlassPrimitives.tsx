import React from 'react';

interface GlassSurfaceProps {
  children: React.ReactNode;
  className?: string;
  tone?: 'default' | 'subtle' | 'amber' | 'rose';
  as?: 'div' | 'section' | 'article';
}

export function GlassSurface({
  children,
  className = '',
  tone = 'default',
  as: Tag = 'section',
}: GlassSurfaceProps) {
  const toneClass =
    tone === 'subtle'
      ? 'glass-surface-subtle'
      : tone === 'amber'
        ? 'glass-surface-amber'
        : tone === 'rose'
          ? 'glass-surface-rose'
          : 'glass-surface';

  return <Tag className={`${toneClass} ${className}`}>{children}</Tag>;
}

interface CircularGaugeProps {
  value: number;
  label: string;
  sublabel?: string;
  size?: number;
  strokeWidth?: number;
  color?: string;
  trackColor?: string;
}

export function CircularGauge({
  value,
  label,
  sublabel,
  size = 68,
  strokeWidth = 5,
  color = '#38bdf8',
  trackColor = 'rgba(148, 163, 184, 0.14)',
}: CircularGaugeProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  const radius = (size - strokeWidth * 2) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div className="flex flex-col items-center gap-1.5 text-center">
      <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
        <svg viewBox={`0 0 ${size} ${size}`} className="h-full w-full -rotate-90" aria-hidden="true">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={trackColor}
            strokeWidth={strokeWidth}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className="transition-[stroke-dashoffset] duration-500 ease-out"
          />
        </svg>
        <span className="absolute font-mono text-[13px] font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
          {clamped}%
        </span>
      </div>
      <div className="leading-tight">
        <div className="text-[11px] font-medium text-slate-800 dark:text-slate-200">{label}</div>
        {sublabel && (
          <div className="mt-0.5 font-mono text-[10px] text-slate-600 dark:text-slate-400 tabular-nums">
            {sublabel}
          </div>
        )}
      </div>
    </div>
  );
}

interface ProgressRailProps {
  value: number;
  tone?: 'cyan' | 'emerald' | 'amber' | 'rose';
  className?: string;
}

export function ProgressRail({ value, tone = 'cyan', className = '' }: ProgressRailProps) {
  const clamped = Math.max(0, Math.min(100, value));
  const gradient =
    tone === 'emerald'
      ? 'linear-gradient(90deg, #059669 0%, #34d399 100%)'
      : tone === 'amber'
        ? 'linear-gradient(90deg, #d97706 0%, #fbbf24 100%)'
        : tone === 'rose'
          ? 'linear-gradient(90deg, #e11d48 0%, #f87171 100%)'
          : 'linear-gradient(90deg, var(--jarvis-accent-2) 0%, var(--jarvis-accent) 100%)';

  return (
    <div className={`glass-bar-track ${className}`}>
      <div
        className="glass-bar-fill"
        style={{ width: `${clamped}%`, background: gradient }}
      />
    </div>
  );
}

interface SectionHeaderProps {
  title: string;
  meta?: React.ReactNode;
  action?: React.ReactNode;
}

export function SectionHeader({ title, meta, action }: SectionHeaderProps) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-slate-900 dark:text-slate-100">
        {title}
      </h2>
      {action ? (
        action
      ) : meta ? (
        <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
          {meta}
        </span>
      ) : null}
    </div>
  );
}
