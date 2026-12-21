import type { AgentProfile, WorkspaceTab } from './types';

export type AgentEmblemVariant =
  | 'arc-core'
  | 'violet-matrix'
  | 'crimson-sentinel'
  | 'synthezoid-emerald'
  | 'tactical-cobalt'
  | 'silver-lens'
  | 'workshop-amber'
  | 'orbital-bronze'
  | 'telemetry-teal'
  | 'copper-spark';

export interface AgentQuickAction {
  id: string;
  label: string;
  kind: 'prompt' | 'navigate' | 'routine';
  prompt?: string;
  tab?: WorkspaceTab;
  routineId?: string;
}

export interface AgentThemeDefinition {
  agentId: string;
  primaryAccent: string;
  secondaryAccent: string;
  primaryRgb: string;
  secondaryRgb: string;
  orbPalette: {
    core: number;
    glow: number;
    secondary: number;
    halo: number;
  };
  backgroundTreatment: {
    darkRadial: string;
    lightRadial: string;
  };
  glowTreatment: {
    borderSubtle: string;
    shadowSubtle: string;
  };
  emblem: {
    variant: AgentEmblemVariant;
    code: string;
    inspiration: string;
  };
  tokens: {
    dark: {
      titleText: string;
      accentText: string;
      mutedAccentText: string;
      activeBg: string;
      activeBorder: string;
      buttonBg: string;
      buttonHoverBg: string;
      buttonText: string;
    };
    light: {
      titleText: string;
      accentText: string;
      mutedAccentText: string;
      activeBg: string;
      activeBorder: string;
      buttonBg: string;
      buttonHoverBg: string;
      buttonText: string;
    };
  };
  quickActions: AgentQuickAction[];
}

export const AGENT_THEME_REGISTRY: Record<string, AgentThemeDefinition> = {
  'agent-main': {
    agentId: 'agent-main',
    primaryAccent: '#38bdf8',
    secondaryAccent: '#22d3ee',
    primaryRgb: '56, 189, 248',
    secondaryRgb: '34, 211, 238',
    orbPalette: {
      core: 0xe6f8ff,
      glow: 0x38bdf8,
      secondary: 0x0284c7,
      halo: 0x22d3ee,
    },
    backgroundTreatment: {
      darkRadial: 'rgba(14, 165, 233, 0.14)',
      lightRadial: 'rgba(2, 132, 199, 0.10)',
    },
    glowTreatment: {
      borderSubtle: 'rgba(56, 189, 248, 0.34)',
      shadowSubtle: '0 0 22px -12px rgba(56, 189, 248, 0.32)',
    },
    emblem: {
      variant: 'arc-core',
      code: 'JRV',
      inspiration: 'Stark Arc Core (Blue / Cyan)',
    },
    tokens: {
      dark: {
        titleText: 'text-sky-100',
        accentText: 'text-sky-300',
        mutedAccentText: 'text-cyan-200/80',
        activeBg: 'bg-sky-500/14',
        activeBorder: 'border-sky-400/45',
        buttonBg: 'bg-sky-400',
        buttonHoverBg: 'hover:bg-sky-300',
        buttonText: 'text-slate-950',
      },
      light: {
        titleText: 'text-sky-950',
        accentText: 'text-sky-700',
        mutedAccentText: 'text-cyan-800',
        activeBg: 'bg-sky-500/12',
        activeBorder: 'border-sky-600/40',
        buttonBg: 'bg-sky-600',
        buttonHoverBg: 'hover:bg-sky-700',
        buttonText: 'text-white',
      },
    },
    quickActions: [
      { id: 'jarvis-status', label: 'System Status', kind: 'prompt', prompt: 'Summarize current host CPU, RAM, GPU, and active agents.' },
      { id: 'jarvis-task', label: 'Create Task', kind: 'prompt', prompt: 'Create a task to review Level 2 approvals today.' },
      { id: 'jarvis-dash', label: 'Open Dashboard', kind: 'navigate', tab: 'dashboard' },
      { id: 'jarvis-orch', label: 'Multi-Agent Hub', kind: 'navigate', tab: 'agents' },
    ],
  },

  'agent-windows': {
    agentId: 'agent-windows',
    primaryAccent: '#a78bfa',
    secondaryAccent: '#8b5cf6',
    primaryRgb: '167, 139, 250',
    secondaryRgb: '139, 92, 246',
    orbPalette: {
      core: 0xf3e8ff,
      glow: 0xa78bfa,
      secondary: 0x7c3aed,
      halo: 0xc4b5fd,
    },
    backgroundTreatment: {
      darkRadial: 'rgba(139, 92, 246, 0.14)',
      lightRadial: 'rgba(124, 58, 237, 0.10)',
    },
    glowTreatment: {
      borderSubtle: 'rgba(167, 139, 250, 0.34)',
      shadowSubtle: '0 0 22px -12px rgba(139, 92, 246, 0.32)',
    },
    emblem: {
      variant: 'violet-matrix',
      code: 'FRD',
      inspiration: 'F.R.I.D.A.Y. Tactical Matrix (Violet / Purple)',
    },
    tokens: {
      dark: {
        titleText: 'text-violet-100',
        accentText: 'text-violet-300',
        mutedAccentText: 'text-purple-200/80',
        activeBg: 'bg-violet-500/14',
        activeBorder: 'border-violet-400/45',
        buttonBg: 'bg-violet-400',
        buttonHoverBg: 'hover:bg-violet-300',
        buttonText: 'text-slate-950',
      },
      light: {
        titleText: 'text-violet-950',
        accentText: 'text-violet-700',
        mutedAccentText: 'text-purple-800',
        activeBg: 'bg-violet-500/12',
        activeBorder: 'border-violet-600/40',
        buttonBg: 'bg-violet-600',
        buttonHoverBg: 'hover:bg-violet-700',
        buttonText: 'text-white',
      },
    },
    quickActions: [
      { id: 'friday-metrics', label: 'Inspect Host', kind: 'prompt', prompt: 'Read current Windows CPU, RAM, VRAM, and process load.' },
      { id: 'friday-mixer', label: 'Audio Mixer', kind: 'navigate', tab: 'dashboard' },
      { id: 'friday-optimize', label: 'System Optimizer', kind: 'navigate', tab: 'optimizer' },
      { id: 'friday-printers', label: 'Printer Telemetry', kind: 'navigate', tab: 'printers' },
    ],
  },

  'agent-qa': {
    agentId: 'agent-qa',
    primaryAccent: '#f87171',
    secondaryAccent: '#ef4444',
    primaryRgb: '248, 113, 113',
    secondaryRgb: '239, 68, 68',
    orbPalette: {
      core: 0xfee2e2,
      glow: 0xf87171,
      secondary: 0xdc2626,
      halo: 0xfca5a5,
    },
    backgroundTreatment: {
      darkRadial: 'rgba(220, 38, 38, 0.13)',
      lightRadial: 'rgba(220, 38, 38, 0.09)',
    },
    glowTreatment: {
      borderSubtle: 'rgba(248, 113, 113, 0.34)',
      shadowSubtle: '0 0 22px -12px rgba(239, 68, 68, 0.3)',
    },
    emblem: {
      variant: 'crimson-sentinel',
      code: 'ULT',
      inspiration: 'U.L.T.R.O.N. Verification Core (Crimson / Red)',
    },
    tokens: {
      dark: {
        titleText: 'text-rose-100',
        accentText: 'text-rose-300',
        mutedAccentText: 'text-red-200/80',
        activeBg: 'bg-rose-500/14',
        activeBorder: 'border-rose-400/45',
        buttonBg: 'bg-rose-400',
        buttonHoverBg: 'hover:bg-rose-300',
        buttonText: 'text-slate-950',
      },
      light: {
        titleText: 'text-rose-950',
        accentText: 'text-red-700',
        mutedAccentText: 'text-rose-800',
        activeBg: 'bg-red-500/10',
        activeBorder: 'border-red-600/40',
        buttonBg: 'bg-red-600',
        buttonHoverBg: 'hover:bg-red-700',
        buttonText: 'text-white',
      },
    },
    quickActions: [
      { id: 'ultron-check', label: 'Run Verification', kind: 'prompt', prompt: 'Perform an acceptance and regression verification check across current system metrics and active models.' },
      { id: 'ultron-ai', label: 'Model Diagnostics', kind: 'navigate', tab: 'ai' },
      { id: 'ultron-mem', label: 'Memory Integrity', kind: 'navigate', tab: 'memory' },
      { id: 'ultron-agents', label: 'Inspect Runs', kind: 'navigate', tab: 'agents' },
    ],
  },

  'agent-pm': {
    agentId: 'agent-pm',
    primaryAccent: '#34d399',
    secondaryAccent: '#10b981',
    primaryRgb: '52, 211, 153',
    secondaryRgb: '16, 185, 129',
    orbPalette: {
      core: 0xd1fae5,
      glow: 0x34d399,
      secondary: 0x059669,
      halo: 0x6ee7b7,
    },
    backgroundTreatment: {
      darkRadial: 'rgba(16, 185, 129, 0.13)',
      lightRadial: 'rgba(5, 150, 105, 0.09)',
    },
    glowTreatment: {
      borderSubtle: 'rgba(52, 211, 153, 0.34)',
      shadowSubtle: '0 0 22px -12px rgba(16, 185, 129, 0.3)',
    },
    emblem: {
      variant: 'synthezoid-emerald',
      code: 'VSN',
      inspiration: 'V.I.S.I.O.N. Synthezoid Mind (Green)',
    },
    tokens: {
      dark: {
        titleText: 'text-emerald-100',
        accentText: 'text-emerald-300',
        mutedAccentText: 'text-emerald-200/80',
        activeBg: 'bg-emerald-500/14',
        activeBorder: 'border-emerald-400/45',
        buttonBg: 'bg-emerald-400',
        buttonHoverBg: 'hover:bg-emerald-300',
        buttonText: 'text-slate-950',
      },
      light: {
        titleText: 'text-emerald-950',
        accentText: 'text-emerald-700',
        mutedAccentText: 'text-emerald-800',
        activeBg: 'bg-emerald-500/10',
        activeBorder: 'border-emerald-600/40',
        buttonBg: 'bg-emerald-600',
        buttonHoverBg: 'hover:bg-emerald-700',
        buttonText: 'text-white',
      },
    },
    quickActions: [
      { id: 'vision-plan', label: 'Daily Summary', kind: 'prompt', prompt: 'Compile a structured daily priority summary from open tasks and reminders.' },
      { id: 'vision-milestone', label: 'Break Down Goal', kind: 'prompt', prompt: 'Create a milestone task list for today’s priorities.' },
      { id: 'vision-dash', label: 'Tasks & Notes', kind: 'navigate', tab: 'dashboard' },
      { id: 'vision-devices', label: 'Android Sync', kind: 'navigate', tab: 'devices' },
    ],
  },

  'agent-security': {
    agentId: 'agent-security',
    primaryAccent: '#60a5fa',
    secondaryAccent: '#3b82f6',
    primaryRgb: '96, 165, 250',
    secondaryRgb: '59, 130, 246',
    orbPalette: {
      core: 0xdbeafe,
      glow: 0x60a5fa,
      secondary: 0x2563eb,
      halo: 0x93c5fd,
    },
    backgroundTreatment: {
      darkRadial: 'rgba(59, 130, 246, 0.13)',
      lightRadial: 'rgba(37, 99, 235, 0.09)',
    },
    glowTreatment: {
      borderSubtle: 'rgba(96, 165, 250, 0.34)',
      shadowSubtle: '0 0 22px -12px rgba(59, 130, 246, 0.3)',
    },
    emblem: {
      variant: 'tactical-cobalt',
      code: 'EDT',
      inspiration: 'E.D.I.T.H. Tactical Optics (Cobalt Blue)',
    },
    tokens: {
      dark: {
        titleText: 'text-blue-100',
        accentText: 'text-blue-300',
        mutedAccentText: 'text-blue-200/80',
        activeBg: 'bg-blue-500/14',
        activeBorder: 'border-blue-400/45',
        buttonBg: 'bg-blue-400',
        buttonHoverBg: 'hover:bg-blue-300',
        buttonText: 'text-slate-950',
      },
      light: {
        titleText: 'text-blue-950',
        accentText: 'text-blue-700',
        mutedAccentText: 'text-blue-800',
        activeBg: 'bg-blue-500/10',
        activeBorder: 'border-blue-600/40',
        buttonBg: 'bg-blue-600',
        buttonHoverBg: 'hover:bg-blue-700',
        buttonText: 'text-white',
      },
    },
    quickActions: [
      { id: 'edith-audit', label: 'Permission Audit', kind: 'prompt', prompt: 'Audit active permission levels, sensitive data rules, and pending approvals.' },
      { id: 'edith-settings', label: 'Security Policy', kind: 'navigate', tab: 'settings' },
      { id: 'edith-mem', label: 'Privacy Scopes', kind: 'navigate', tab: 'memory' },
    ],
  },

  'agent-research': {
    agentId: 'agent-research',
    primaryAccent: '#818cf8',
    secondaryAccent: '#6366f1',
    primaryRgb: '129, 140, 248',
    secondaryRgb: '99, 102, 241',
    orbPalette: {
      core: 0xe0e7ff,
      glow: 0x818cf8,
      secondary: 0x4f46e5,
      halo: 0xa5b4fc,
    },
    backgroundTreatment: {
      darkRadial: 'rgba(99, 102, 241, 0.13)',
      lightRadial: 'rgba(79, 70, 229, 0.09)',
    },
    glowTreatment: {
      borderSubtle: 'rgba(129, 140, 248, 0.34)',
      shadowSubtle: '0 0 22px -12px rgba(99, 102, 241, 0.28)',
    },
    emblem: {
      variant: 'silver-lens',
      code: 'JOC',
      inspiration: 'J.O.C.A.S.T.A. Analytical Lens (Steel Indigo)',
    },
    tokens: {
      dark: {
        titleText: 'text-indigo-100',
        accentText: 'text-indigo-300',
        mutedAccentText: 'text-indigo-200/80',
        activeBg: 'bg-indigo-500/14',
        activeBorder: 'border-indigo-400/45',
        buttonBg: 'bg-indigo-400',
        buttonHoverBg: 'hover:bg-indigo-300',
        buttonText: 'text-slate-950',
      },
      light: {
        titleText: 'text-indigo-950',
        accentText: 'text-indigo-700',
        mutedAccentText: 'text-indigo-800',
        activeBg: 'bg-indigo-500/10',
        activeBorder: 'border-indigo-600/40',
        buttonBg: 'bg-indigo-600',
        buttonHoverBg: 'hover:bg-indigo-700',
        buttonText: 'text-white',
      },
    },
    quickActions: [
      { id: 'jocasta-research', label: 'Research Workspace', kind: 'navigate', tab: 'research' },
      { id: 'jocasta-graph', label: 'Knowledge Graph', kind: 'navigate', tab: 'memory' },
      { id: 'jocasta-brief', label: 'Synthesize Brief', kind: 'prompt', prompt: 'Summarize relevant findings stored in local knowledge memory.' },
    ],
  },

  'agent-dev': {
    agentId: 'agent-dev',
    primaryAccent: '#fbbf24',
    secondaryAccent: '#d97706',
    primaryRgb: '251, 191, 36',
    secondaryRgb: '217, 119, 6',
    orbPalette: {
      core: 0xfef3c7,
      glow: 0xfbbf24,
      secondary: 0xd97706,
      halo: 0xfde68a,
    },
    backgroundTreatment: {
      darkRadial: 'rgba(217, 119, 6, 0.12)',
      lightRadial: 'rgba(180, 83, 9, 0.09)',
    },
    glowTreatment: {
      borderSubtle: 'rgba(251, 191, 36, 0.34)',
      shadowSubtle: '0 0 22px -12px rgba(245, 158, 11, 0.28)',
    },
    emblem: {
      variant: 'workshop-amber',
      code: 'TDS',
      inspiration: 'Engineering Workshop (Warm Amber)',
    },
    tokens: {
      dark: {
        titleText: 'text-amber-100',
        accentText: 'text-amber-300',
        mutedAccentText: 'text-amber-200/80',
        activeBg: 'bg-amber-500/14',
        activeBorder: 'border-amber-400/45',
        buttonBg: 'bg-amber-400',
        buttonHoverBg: 'hover:bg-amber-300',
        buttonText: 'text-slate-950',
      },
      light: {
        titleText: 'text-amber-950',
        accentText: 'text-amber-800',
        mutedAccentText: 'text-amber-900',
        activeBg: 'bg-amber-500/12',
        activeBorder: 'border-amber-700/40',
        buttonBg: 'bg-amber-600',
        buttonHoverBg: 'hover:bg-amber-700',
        buttonText: 'text-white',
      },
    },
    quickActions: [
      { id: 'tadashi-review', label: 'Architecture Check', kind: 'prompt', prompt: 'Review active TypeScript architecture and summarize engineering tasks.' },
      { id: 'tadashi-ai', label: 'Code Models', kind: 'navigate', tab: 'ai' },
      { id: 'tadashi-tools', label: 'Tool Catalog', kind: 'navigate', tab: 'agents' },
    ],
  },

  'agent-automation': {
    agentId: 'agent-automation',
    primaryAccent: '#fb923c',
    secondaryAccent: '#ea580c',
    primaryRgb: '251, 146, 60',
    secondaryRgb: '234, 88, 12',
    orbPalette: {
      core: 0xffedd5,
      glow: 0xfb923c,
      secondary: 0xea580c,
      halo: 0xfdba74,
    },
    backgroundTreatment: {
      darkRadial: 'rgba(234, 88, 12, 0.12)',
      lightRadial: 'rgba(194, 65, 12, 0.09)',
    },
    glowTreatment: {
      borderSubtle: 'rgba(251, 146, 60, 0.34)',
      shadowSubtle: '0 0 22px -12px rgba(234, 88, 12, 0.28)',
    },
    emblem: {
      variant: 'orbital-bronze',
      code: 'VRN',
      inspiration: 'V.E.R.O.N.I.C.A. Orbital Systems (Bronze / Orange)',
    },
    tokens: {
      dark: {
        titleText: 'text-orange-100',
        accentText: 'text-orange-300',
        mutedAccentText: 'text-orange-200/80',
        activeBg: 'bg-orange-500/14',
        activeBorder: 'border-orange-400/45',
        buttonBg: 'bg-orange-400',
        buttonHoverBg: 'hover:bg-orange-300',
        buttonText: 'text-slate-950',
      },
      light: {
        titleText: 'text-orange-950',
        accentText: 'text-orange-700',
        mutedAccentText: 'text-orange-800',
        activeBg: 'bg-orange-500/12',
        activeBorder: 'border-orange-600/40',
        buttonBg: 'bg-orange-600',
        buttonHoverBg: 'hover:bg-orange-700',
        buttonText: 'text-white',
      },
    },
    quickActions: [
      { id: 'veronica-studio', label: 'Automation Studio', kind: 'navigate', tab: 'automation' },
      { id: 'veronica-work', label: 'Work Mode', kind: 'routine', routineId: 'auto-work' },
      { id: 'veronica-focus', label: 'Focus Mode', kind: 'routine', routineId: 'auto-focus' },
    ],
  },

  'agent-data': {
    agentId: 'agent-data',
    primaryAccent: '#2dd4bf',
    secondaryAccent: '#14b8a6',
    primaryRgb: '45, 212, 191',
    secondaryRgb: '20, 184, 166',
    orbPalette: {
      core: 0xccfbf1,
      glow: 0x2dd4bf,
      secondary: 0x0d9488,
      halo: 0x5eead4,
    },
    backgroundTreatment: {
      darkRadial: 'rgba(20, 184, 166, 0.13)',
      lightRadial: 'rgba(13, 148, 136, 0.09)',
    },
    glowTreatment: {
      borderSubtle: 'rgba(45, 212, 191, 0.34)',
      shadowSubtle: '0 0 22px -12px rgba(20, 184, 166, 0.28)',
    },
    emblem: {
      variant: 'telemetry-teal',
      code: 'KRN',
      inspiration: 'K.A.R.E.N. Suit Telemetry (Teal)',
    },
    tokens: {
      dark: {
        titleText: 'text-teal-100',
        accentText: 'text-teal-300',
        mutedAccentText: 'text-teal-200/80',
        activeBg: 'bg-teal-500/14',
        activeBorder: 'border-teal-400/45',
        buttonBg: 'bg-teal-400',
        buttonHoverBg: 'hover:bg-teal-300',
        buttonText: 'text-slate-950',
      },
      light: {
        titleText: 'text-teal-950',
        accentText: 'text-teal-700',
        mutedAccentText: 'text-teal-800',
        activeBg: 'bg-teal-500/10',
        activeBorder: 'border-teal-600/40',
        buttonBg: 'bg-teal-600',
        buttonHoverBg: 'hover:bg-teal-700',
        buttonText: 'text-white',
      },
    },
    quickActions: [
      { id: 'karen-telemetry', label: 'Metrics Report', kind: 'prompt', prompt: 'Analyze live CPU, RAM, disk, and memory statistics.' },
      { id: 'karen-dash', label: 'Dashboard Metrics', kind: 'navigate', tab: 'dashboard' },
      { id: 'karen-printers', label: 'Printer Charts', kind: 'navigate', tab: 'printers' },
    ],
  },

  'agent-creative': {
    agentId: 'agent-creative',
    primaryAccent: '#eab308',
    secondaryAccent: '#ca8a04',
    primaryRgb: '234, 179, 8',
    secondaryRgb: '202, 138, 4',
    orbPalette: {
      core: 0xfef9c3,
      glow: 0xeab308,
      secondary: 0xca8a04,
      halo: 0xfde047,
    },
    backgroundTreatment: {
      darkRadial: 'rgba(202, 138, 4, 0.12)',
      lightRadial: 'rgba(161, 98, 7, 0.08)',
    },
    glowTreatment: {
      borderSubtle: 'rgba(234, 179, 8, 0.34)',
      shadowSubtle: '0 0 22px -12px rgba(234, 179, 8, 0.25)',
    },
    emblem: {
      variant: 'copper-spark',
      code: 'DME',
      inspiration: 'DUM-E Workshop Robotics (Ochre Gold)',
    },
    tokens: {
      dark: {
        titleText: 'text-yellow-100',
        accentText: 'text-yellow-300',
        mutedAccentText: 'text-yellow-200/80',
        activeBg: 'bg-yellow-500/14',
        activeBorder: 'border-yellow-400/45',
        buttonBg: 'bg-yellow-400',
        buttonHoverBg: 'hover:bg-yellow-300',
        buttonText: 'text-slate-950',
      },
      light: {
        titleText: 'text-yellow-950',
        accentText: 'text-yellow-800',
        mutedAccentText: 'text-yellow-900',
        activeBg: 'bg-yellow-500/12',
        activeBorder: 'border-yellow-700/40',
        buttonBg: 'bg-yellow-600',
        buttonHoverBg: 'hover:bg-yellow-700',
        buttonText: 'text-white',
      },
    },
    quickActions: [
      { id: 'dume-note', label: 'Draft Note', kind: 'prompt', prompt: 'Create a structured draft note summarizing today’s creative ideas.' },
      { id: 'dume-dash', label: 'Notes Workspace', kind: 'navigate', tab: 'dashboard' },
      { id: 'dume-vision', label: 'Vision & OCR', kind: 'navigate', tab: 'ai' },
    ],
  },
};

export function resolveAgentTheme(agentId: string, agent?: AgentProfile | null): AgentThemeDefinition {
  const known = AGENT_THEME_REGISTRY[agentId];
  if (known) return known;

  // Deterministic fallback for custom user-added agents
  const base = AGENT_THEME_REGISTRY['agent-main'];
  const codeSource = (agent?.name || agentId).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return {
    ...base,
    agentId,
    emblem: {
      variant: 'arc-core',
      code: codeSource.slice(0, 3) || 'AGT',
      inspiration: 'Custom Agent Workspace',
    },
  };
}

export function resolveActiveAgent(
  agents: AgentProfile[],
  preferredAgentId?: string | null
): AgentProfile {
  if (preferredAgentId) {
    const found = agents.find((a) => a.id === preferredAgentId);
    if (found) return found;
  }
  return agents.find((a) => a.id === 'agent-main') ?? agents[0] ?? {
    id: 'agent-main',
    name: 'J.A.R.V.I.S.',
    role: 'Central Coordinator',
    description: 'Central assistant workspace.',
    modelId: 'qwen2.5:7b-instruct-q4_K_M',
    maxPermissionLevel: 2,
    tools: [],
    status: 'idle',
    sharedContextEnabled: true,
  };
}

export function getAgentThemeCssVars(
  theme: AgentThemeDefinition,
  colorScheme: 'dark' | 'light' = 'dark'
): Record<string, string> {
  return {
    '--jarvis-accent': theme.primaryAccent,
    '--jarvis-accent-2': theme.secondaryAccent,
    '--jarvis-accent-rgb': theme.primaryRgb,
    '--jarvis-accent-2-rgb': theme.secondaryRgb,
    '--jarvis-bg-radial':
      colorScheme === 'light'
        ? theme.backgroundTreatment.lightRadial
        : theme.backgroundTreatment.darkRadial,
    '--jarvis-border-glow': theme.glowTreatment.borderSubtle,
    '--jarvis-shadow-glow': theme.glowTreatment.shadowSubtle,
  };
}
