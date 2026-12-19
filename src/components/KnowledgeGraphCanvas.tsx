import React, { useMemo, useRef, useState } from 'react';
import { LocateFixed, Minus, Plus } from 'lucide-react';
import type {
  EpistemicStatus,
  GraphEdge,
  GraphEntityType,
  GraphNode,
} from '../shared/types';

interface KnowledgeGraphCanvasProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedNodeId: string | null;
  onSelectNode: (id: string) => void;
  highlightedPathNodeIds?: string[];
  highlightedPathEdgeIds?: string[];
  highlightedSearchNodeIds?: string[];
  hiddenNeighborCounts?: Record<string, number>;
  onToggleCollapseNode?: (id: string) => void;
}

const ENTITY_COLOR: Record<GraphEntityType, string> = {
  user: '#38bdf8',
  person: '#7dd3fc',
  device: '#22d3ee',
  application: '#2dd4bf',
  project: '#818cf8',
  technology: '#34d399',
  agent: '#60a5fa',
  preference: '#c084fc',
  routine: '#fbbf24',
  procedure: '#2dd4bf',
  event: '#94a3b8',
  task: '#facc15',
  document: '#a5b4fc',
  concept: '#93c5fd',
  source: '#f59e0b',
  research_finding: '#fb923c',
  location: '#4ade80',
  fact: '#cbd5e1',
};

const ENTITY_RADIUS: Record<GraphEntityType, number> = {
  user: 24,
  person: 20,
  project: 22,
  agent: 19,
  device: 19,
  application: 17,
  technology: 17,
  source: 15,
  research_finding: 15,
  document: 15,
  preference: 15,
  routine: 16,
  procedure: 16,
  task: 14,
  event: 14,
  location: 16,
  concept: 15,
  fact: 14,
};

function statusStrokeDash(status: EpistemicStatus): string | undefined {
  switch (status) {
    case 'inferred':
    case 'uncertain':
      return '4 3';
    case 'external_research':
      return '7 2';
    case 'outdated':
      return '2 3';
    case 'temporary':
      return '2 2';
    default:
      return undefined;
  }
}

function statusBadge(status: EpistemicStatus): string {
  switch (status) {
    case 'confirmed':
      return '✓';
    case 'inferred':
      return '?';
    case 'external_research':
      return '↗';
    case 'outdated':
      return '×';
    case 'temporary':
      return '⏱';
    case 'uncertain':
      return '~';
  }
}

function truncateLabel(text: string, max = 16): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

interface PositionedNode {
  node: GraphNode;
  x: number;
  y: number;
}

function computeDeterministicLayout(nodes: GraphNode[], edges: GraphEdge[]): Map<string, PositionedNode> {
  const width = 960;
  const height = 560;
  const cx = width / 2;
  const cy = height / 2;
  const count = nodes.length;
  const map = new Map<string, PositionedNode>();
  if (count === 0) return map;

  const deg = new Map<string, number>();
  for (const n of nodes) deg.set(n.id, 0);
  for (const e of edges) {
    if (deg.has(e.sourceId)) deg.set(e.sourceId, (deg.get(e.sourceId) ?? 0) + 1);
    if (deg.has(e.targetId)) deg.set(e.targetId, (deg.get(e.targetId) ?? 0) + 1);
  }

  // Group nodes deterministically into concentric rings by centrality / type
  const ordered = [...nodes].sort((a, b) => {
    const typeScore = (n: GraphNode) =>
      n.entityType === 'user' ? 100 : n.entityType === 'project' ? 80 : n.entityType === 'agent' ? 60 : 0;
    const diff = typeScore(b) + (deg.get(b.id) ?? 0) * 4 - (typeScore(a) + (deg.get(a.id) ?? 0) * 4);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });

  const positions = ordered.map((node, idx) => {
    if (idx === 0 && count > 2) {
      return { node, x: cx, y: cy };
    }
    const ring = idx <= 6 ? 1 : idx <= 16 ? 2 : 3;
    const ringStart = ring === 1 ? 1 : ring === 2 ? 7 : 17;
    const ringCapacity =
      ring === 1
        ? Math.min(6, count - 1)
        : ring === 2
          ? Math.min(10, count - 7)
          : Math.max(1, count - 17);
    const localIdx = idx - ringStart;
    const radiusX = ring === 1 ? 210 : ring === 2 ? 380 : 440;
    const radiusY = ring === 1 ? 140 : ring === 2 ? 220 : 245;
    const angle = (localIdx / Math.max(1, ringCapacity)) * Math.PI * 2 - Math.PI / 2 + ring * 0.42;
    return {
      node,
      x: cx + Math.cos(angle) * radiusX,
      y: cy + Math.sin(angle) * radiusY,
    };
  });

  // Deterministic force relaxation so connected nodes separate cleanly and labels remain legible
  const indexById = new Map<string, number>();
  positions.forEach((p, idx) => indexById.set(p.node.id, idx));

  const vx = new Float64Array(positions.length);
  const vy = new Float64Array(positions.length);

  for (let iter = 0; iter < 80; iter++) {
    const cooling = 1 - iter / 85;
    for (let i = 0; i < positions.length; i++) {
      for (let j = i + 1; j < positions.length; j++) {
        let dx = positions[j].x - positions[i].x;
        let dy = positions[j].y - positions[i].y;
        const distSq = dx * dx + dy * dy + 1;
        const dist = Math.sqrt(distSq);
        const minGap = count <= 24 ? 132 : 96;
        if (dist < minGap) {
          const push = ((minGap - dist) / minGap) * 4.2 * cooling;
          dx /= dist;
          dy /= dist;
          vx[i] -= dx * push;
          vy[i] -= dy * push;
          vx[j] += dx * push;
          vy[j] += dy * push;
        } else if (distSq < 340 * 340) {
          const force = (5200 / distSq) * 0.36 * cooling;
          dx /= dist;
          dy /= dist;
          vx[i] -= dx * force;
          vy[i] -= dy * force;
          vx[j] += dx * force;
          vy[j] += dy * force;
        }
      }
    }

    for (const edge of edges) {
      const i = indexById.get(edge.sourceId);
      const j = indexById.get(edge.targetId);
      if (i === undefined || j === undefined) continue;
      let dx = positions[j].x - positions[i].x;
      let dy = positions[j].y - positions[i].y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const targetLen = count <= 24 ? 185 : 140;
      const pull = (dist - targetLen) * 0.018 * cooling;
      dx /= dist;
      dy /= dist;
      vx[i] += dx * pull;
      vy[i] += dy * pull;
      vx[j] -= dx * pull;
      vy[j] -= dy * pull;
    }

    for (let i = 0; i < positions.length; i++) {
      const isAnchor = i === 0 && count > 2;
      if (!isAnchor) {
        vx[i] += (cx - positions[i].x) * 0.004 * cooling;
        vy[i] += (cy - positions[i].y) * 0.005 * cooling;
      }
      positions[i].x = Math.max(76, Math.min(width - 76, positions[i].x + vx[i]));
      positions[i].y = Math.max(58, Math.min(height - 72, positions[i].y + vy[i]));
      vx[i] *= 0.62;
      vy[i] *= 0.62;
    }
  }

  // Fit layout bounding box comfortably across canvas for small-to-medium graphs
  if (positions.length >= 3) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of positions) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const padX = 90;
    const padTop = 62;
    const padBottom = 86;
    const targetW = width - padX * 2;
    const targetH = height - padTop - padBottom;
    for (const p of positions) {
      p.x = padX + ((p.x - minX) / spanX) * targetW;
      p.y = padTop + ((p.y - minY) / spanY) * targetH;
    }
  }

  for (const p of positions) map.set(p.node.id, p);
  return map;
}

export function KnowledgeGraphCanvas({
  nodes,
  edges,
  selectedNodeId,
  onSelectNode,
  highlightedPathNodeIds = [],
  highlightedPathEdgeIds = [],
  highlightedSearchNodeIds = [],
  hiddenNeighborCounts = {},
  onToggleCollapseNode,
}: KnowledgeGraphCanvasProps) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const positions = useMemo(() => computeDeterministicLayout(nodes, edges), [nodes, edges]);

  const pathNodeSet = useMemo(() => new Set(highlightedPathNodeIds), [highlightedPathNodeIds]);
  const pathEdgeSet = useMemo(() => new Set(highlightedPathEdgeIds), [highlightedPathEdgeIds]);
  const searchNodeSet = useMemo(() => new Set(highlightedSearchNodeIds), [highlightedSearchNodeIds]);

  const activeFocus = hoveredId ?? selectedNodeId;
  const connectedSet = useMemo(() => {
    const s = new Set<string>();
    if (!activeFocus) return s;
    s.add(activeFocus);
    for (const e of edges) {
      if (e.sourceId === activeFocus) s.add(e.targetId);
      if (e.targetId === activeFocus) s.add(e.sourceId);
    }
    return s;
  }, [activeFocus, edges]);

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest('[data-graph-node="true"]')) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current.active) return;
    setPan({
      x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
      y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
    });
  };

  const handlePointerUp = () => {
    dragRef.current.active = false;
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    setZoom((z) => Math.max(0.5, Math.min(2.4, Number((z * factor).toFixed(2)))));
  };

  const handleReset = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  if (nodes.length === 0) {
    return (
      <div className="flex h-[380px] items-center justify-center rounded-2xl border border-sky-200/10 bg-slate-950/35 text-sm text-slate-400">
        No graph nodes match the current filters.
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-2xl border border-sky-200/12 bg-[#040811]/85">
      {/* Zoom / Reset controls */}
      <div className="absolute right-3 top-3 z-10 flex items-center gap-1 rounded-xl border border-sky-200/15 bg-slate-950/80 p-1 backdrop-blur">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.15).toFixed(2))))}
          aria-label="Zoom in"
          className="rounded-lg p-1.5 text-slate-300 transition-colors hover:bg-sky-500/15 hover:text-white"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        <span className="min-w-[40px] text-center font-mono text-[10px] text-slate-400 tabular-nums">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
          aria-label="Zoom out"
          className="rounded-lg p-1.5 text-slate-300 transition-colors hover:bg-sky-500/15 hover:text-white"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={handleReset}
          aria-label="Reset view"
          className="rounded-lg p-1.5 text-slate-300 transition-colors hover:bg-sky-500/15 hover:text-white"
        >
          <LocateFixed className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Legend (accessible shape/dash + text labels) */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-sky-200/12 bg-slate-950/75 px-3 py-1.5 text-[10px] text-slate-300 backdrop-blur">
        <span>✓ Solid: Confirmed</span>
        <span>? Dashed: Inferred</span>
        <span>↗ Long-dash: External Research</span>
        <span>× Dotted: Outdated</span>
      </div>

      <svg
        viewBox="0 0 960 560"
        className="h-[460px] w-full cursor-grab touch-none select-none active:cursor-grabbing md:h-[520px]"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onWheel={handleWheel}
        role="img"
        aria-label={`Interactive memory knowledge graph showing ${nodes.length} nodes and ${edges.length} relationships`}
      >
        <defs>
          <marker
            id="kg-arrow"
            viewBox="0 0 10 10"
            refX="23"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="rgba(125,211,252,0.45)" />
          </marker>
          <marker
            id="kg-arrow-path"
            viewBox="0 0 10 10"
            refX="23"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />
          </marker>
        </defs>

        <g transform={`translate(${pan.x}, ${pan.y}) translate(480, 280) scale(${zoom}) translate(-480, -280)`}>
          {/* Edges */}
          {edges.map((edge) => {
            const from = positions.get(edge.sourceId);
            const to = positions.get(edge.targetId);
            if (!from || !to) return null;
            const onPath = pathEdgeSet.has(edge.id);
            const isConnected =
              activeFocus === null || edge.sourceId === activeFocus || edge.targetId === activeFocus;
            const strokeColor =
              onPath
                ? '#38bdf8'
                : edge.type === 'CONTRADICTS'
                  ? 'rgba(248, 113, 113, 0.7)'
                  : edge.type === 'SUPERSEDES'
                    ? 'rgba(251, 191, 36, 0.6)'
                    : 'rgba(148, 163, 184, 0.28)';
            const mx = (from.x + to.x) / 2;
            const my = (from.y + to.y) / 2;
            const showEdgeLabel =
              onPath || activeFocus === edge.sourceId || activeFocus === edge.targetId;

            return (
              <g key={edge.id} style={{ opacity: pathEdgeSet.size > 0 ? (onPath ? 1 : 0.16) : isConnected ? 1 : 0.16 }}>
                <line
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  stroke={strokeColor}
                  strokeWidth={onPath ? 2.4 : showEdgeLabel ? 1.5 : 1}
                  strokeDasharray={edge.type === 'CONTRADICTS' ? '4 3' : undefined}
                  markerEnd={onPath ? 'url(#kg-arrow-path)' : 'url(#kg-arrow)'}
                />
                {showEdgeLabel && (
                  <g transform={`translate(${mx}, ${my})`}>
                    <rect
                      x={-34}
                      y={-8}
                      width={68}
                      height={15}
                      rx={4}
                      fill="rgba(6, 12, 24, 0.9)"
                      stroke="rgba(125,211,252,0.22)"
                      strokeWidth={0.7}
                    />
                    <text
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#bae6fd"
                      fontSize="7.5"
                      fontFamily="monospace"
                    >
                      {edge.type.slice(0, 12)}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Nodes */}
          {nodes.map((node) => {
            const p = positions.get(node.id);
            if (!p) return null;
            const r = ENTITY_RADIUS[node.entityType] ?? 15;
            const color = ENTITY_COLOR[node.entityType] ?? '#cbd5e1';
            const isSelected = node.id === selectedNodeId;
            const onPath = pathNodeSet.has(node.id);
            const isSearchMatch = searchNodeSet.has(node.id);
            const hiddenCount = hiddenNeighborCounts[node.id] ?? 0;
            const faded =
              (pathNodeSet.size > 0 && !onPath) ||
              (pathNodeSet.size === 0 && searchNodeSet.size > 0 && !isSearchMatch && !isSelected) ||
              (pathNodeSet.size === 0 && searchNodeSet.size === 0 && activeFocus !== null && !connectedSet.has(node.id));
            const dash = statusStrokeDash(node.status);

            return (
              <g
                key={node.id}
                data-graph-node="true"
                transform={`translate(${p.x}, ${p.y})`}
                onClick={() => onSelectNode(node.id)}
                onDoubleClick={() => onToggleCollapseNode?.(node.id)}
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() => setHoveredId(null)}
                className="cursor-pointer transition-opacity duration-150"
                style={{ opacity: faded ? 0.24 : node.isCurrent ? 1 : 0.62 }}
                role="button"
                tabIndex={0}
                aria-label={`${node.name}, ${node.entityType}, ${node.status}${hiddenCount > 0 ? `, ${hiddenCount} collapsed neighbors` : ''}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectNode(node.id);
                  }
                }}
              >
                <title>
                  {node.name} ({node.entityType} · {node.status})
                  {node.aliases && node.aliases.length > 0 ? `\nAliases: ${node.aliases.join(', ')}` : ''}
                </title>
                {(isSelected || onPath || isSearchMatch) && (
                  <circle
                    r={r + 7}
                    fill="none"
                    stroke={onPath ? '#38bdf8' : isSearchMatch ? '#34d399' : '#e0f2fe'}
                    strokeWidth={2}
                    strokeDasharray={isSearchMatch && !isSelected && !onPath ? '4 2' : undefined}
                    opacity={0.82}
                  />
                )}
                <circle
                  r={r}
                  fill="rgba(10, 18, 34, 0.94)"
                  stroke={color}
                  strokeWidth={isSelected ? 2.6 : 1.8}
                  strokeDasharray={dash}
                />
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill={color}
                  fontSize="11"
                  fontWeight={600}
                  fontFamily="monospace"
                >
                  {statusBadge(node.status)}
                </text>
                {hiddenCount > 0 && (
                  <g transform={`translate(${r * 0.78}, ${-r * 0.78})`}>
                    <circle r={9} fill="#0f172a" stroke="#38bdf8" strokeWidth={1.3} />
                    <text
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill="#bae6fd"
                      fontSize="8"
                      fontFamily="monospace"
                      fontWeight={700}
                    >
                      +{hiddenCount}
                    </text>
                  </g>
                )}
                <text
                  y={r + 13}
                  textAnchor="middle"
                  fill={isSelected || onPath ? '#f8fafc' : '#cbd5e1'}
                  fontSize="10.5"
                  fontWeight={isSelected ? 600 : 500}
                >
                  {truncateLabel(node.name, 18)}
                </text>
                <text
                  y={r + 24}
                  textAnchor="middle"
                  fill="rgba(148,163,184,0.72)"
                  fontSize="8.5"
                  fontFamily="monospace"
                >
                  {node.entityType}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
