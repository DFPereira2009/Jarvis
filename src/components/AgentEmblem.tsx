import React from 'react';
import type { AgentEmblemVariant } from '../shared/agentThemes';

interface AgentEmblemProps {
  variant: AgentEmblemVariant;
  accentColor: string;
  size?: number;
  className?: string;
}

export function AgentEmblem({
  variant,
  accentColor,
  size = 24,
  className = '',
}: AgentEmblemProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {variant === 'arc-core' && (
        <>
          <circle cx="12" cy="12" r="9" stroke={accentColor} strokeWidth="1.5" strokeDasharray="4 2" />
          <circle cx="12" cy="12" r="5" stroke={accentColor} strokeWidth="1.5" />
          <circle cx="12" cy="12" r="2" fill={accentColor} />
        </>
      )}
      {variant === 'violet-matrix' && (
        <>
          <polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5" stroke={accentColor} strokeWidth="1.5" />
          <path d="M8.5 10h7M8.5 14h5" stroke={accentColor} strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="16.5" cy="14" r="1.2" fill={accentColor} />
        </>
      )}
      {variant === 'crimson-sentinel' && (
        <>
          <path d="M12 3L19.5 7V13.5C19.5 17.2 16.3 20 12 21.5C7.7 20 4.5 17.2 4.5 13.5V7L12 3Z" stroke={accentColor} strokeWidth="1.5" />
          <path d="M8.5 10.5L12 13L15.5 10.5M12 13V17" stroke={accentColor} strokeWidth="1.5" strokeLinecap="round" />
        </>
      )}
      {variant === 'synthezoid-emerald' && (
        <>
          <polygon points="12,3 18,12 12,21 6,12" stroke={accentColor} strokeWidth="1.5" />
          <polygon points="12,7.5 15,12 12,16.5 9,12" fill={accentColor} fillOpacity="0.28" stroke={accentColor} strokeWidth="1.2" />
        </>
      )}
      {variant === 'tactical-cobalt' && (
        <>
          <rect x="4" y="7" width="7" height="10" rx="2" stroke={accentColor} strokeWidth="1.5" />
          <rect x="13" y="7" width="7" height="10" rx="2" stroke={accentColor} strokeWidth="1.5" />
          <path d="M11 11h2" stroke={accentColor} strokeWidth="1.6" />
        </>
      )}
      {variant === 'silver-lens' && (
        <>
          <circle cx="11" cy="11" r="6.5" stroke={accentColor} strokeWidth="1.5" />
          <circle cx="11" cy="11" r="2.5" stroke={accentColor} strokeWidth="1.3" />
          <path d="M16 16L20 20" stroke={accentColor} strokeWidth="1.7" strokeLinecap="round" />
        </>
      )}
      {variant === 'workshop-amber' && (
        <>
          <path d="M8 7L4 12L8 17" stroke={accentColor} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M16 7L20 12L16 17" stroke={accentColor} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M13 6L11 18" stroke={accentColor} strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {variant === 'orbital-bronze' && (
        <>
          <circle cx="12" cy="12" r="3" fill={accentColor} />
          <ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-28 12 12)" stroke={accentColor} strokeWidth="1.4" />
          <ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(28 12 12)" stroke={accentColor} strokeWidth="1.4" />
        </>
      )}
      {variant === 'telemetry-teal' && (
        <>
          <rect x="3.5" y="4.5" width="17" height="15" rx="3" stroke={accentColor} strokeWidth="1.5" />
          <path d="M6.5 14L9.5 11L12.5 13L17.5 8.5" stroke={accentColor} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {variant === 'copper-spark' && (
        <>
          <path d="M12 3V7M12 17V21M4.5 12H8M16 12H19.5" stroke={accentColor} strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="12" cy="12" r="4" stroke={accentColor} strokeWidth="1.5" />
          <circle cx="12" cy="12" r="1.5" fill={accentColor} />
        </>
      )}
    </svg>
  );
}
