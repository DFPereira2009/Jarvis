import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  Database,
  Download,
  GitFork,
  Layers,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  EpistemicStatus,
  GraphEdge,
  GraphEntityType,
  GraphMemoryKind,
  GraphNode,
  GraphViewPayload,
  HybridRetrievalHit,
  MemoryAccessAuditEntry,
  MemoryBackupInfo,
  MemoryCategory,
  MemoryContradiction,
  MemoryExtractionJobStatus,
  MemoryItem,
  MemoryOverview,
  OpenJarvisState,
  PrivacyClass,
  RelationshipType,
} from '../shared/types';
import { KnowledgeGraphCanvas } from './KnowledgeGraphCanvas';
import { GlassSurface, SectionHeader } from './ui/GlassPrimitives';
import { apiFetch } from '../utils/apiClient';

interface MemoryViewProps {
  state: OpenJarvisState;
  onRefresh: () => Promise<void>;
}

type MemoryTab = 'graph' | 'explorer' | 'contradictions' | 'maintenance';

const MEMORY_KINDS: GraphMemoryKind[] = [
  'semantic',
  'project',
  'preference',
  'procedural',
  'episodic',
  'working',
];

const ENTITY_TYPES: GraphEntityType[] = [
  'fact',
  'project',
  'technology',
  'device',
  'application',
  'preference',
  'routine',
  'procedure',
  'task',
  'event',
  'document',
  'concept',
  'source',
  'research_finding',
  'person',
  'location',
  'agent',
  'user',
];

const REL_TYPES: RelationshipType[] = [
  'RELATED_TO',
  'USES',
  'BELONGS_TO',
  'PART_OF',
  'DEVELOPS',
  'WORKS_ON',
  'CREATED',
  'CREATED_BY',
  'DECIDED',
  'DERIVED_FROM',
  'INTEGRATES',
  'CONFIGURED_WITH',
  'DEPENDS_ON',
  'SUPPORTS',
  'CONTRADICTS',
  'PREFERS',
  'RUNS',
  'OWNS',
  'CONTAINS',
  'DESCRIBES',
  'SUPERSEDES',
  'REPLACED_BY',
  'LEARNED_FROM',
];

const CATEGORIES: Array<{ id: 'all' | MemoryCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'short-term', label: 'Short-term' },
  { id: 'long-term', label: 'Long-term' },
  { id: 'project', label: 'Project' },
  { id: 'preference', label: 'Preferences' },
  { id: 'important', label: 'Important' },
];

export function MemoryView({ state, onRefresh }: MemoryViewProps) {
  const [tab, setTab] = useState<MemoryTab>('graph');
  const [overview, setOverview] = useState<MemoryOverview | null>(null);
  const [graph, setGraph] = useState<GraphViewPayload | null>(null);
  const [contradictions, setContradictions] = useState<MemoryContradiction[]>([]);
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(null);

  // Graph controls
  const [graphSearch, setGraphSearch] = useState('');
  const [timeRange, setTimeRange] = useState<'all' | '7d' | '30d' | 'outdated'>('all');
  const [projectFilter, setProjectFilter] = useState('');
  const [kindFilter, setKindFilter] = useState('');
  const [entityFilter, setEntityFilter] = useState('');
  const [includeOutdated, setIncludeOutdated] = useState(false);
  const [nodeLimit, setNodeLimit] = useState(80);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [collapsedNodeIds, setCollapsedNodeIds] = useState<string[]>([]);

  // Node editor state
  const [editingNode, setEditingNode] = useState(false);
  const [editNodeName, setEditNodeName] = useState('');
  const [editNodeDesc, setEditNodeDesc] = useState('');
  const [editNodeAliases, setEditNodeAliases] = useState('');
  const [editNodeTags, setEditNodeTags] = useState('');
  const [editNodeStatus, setEditNodeStatus] = useState<EpistemicStatus>('confirmed');
  const [editNodePrivacy, setEditNodePrivacy] = useState<PrivacyClass>('personal');
  const [editNodeProject, setEditNodeProject] = useState('');
  const [editNodeFreshness, setEditNodeFreshness] = useState('');

  // Edge editor state
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null);
  const [editEdgeType, setEditEdgeType] = useState<RelationshipType>('RELATED_TO');
  const [editEdgeCurrent, setEditEdgeCurrent] = useState(true);

  // Path finder
  const [pathStartId, setPathStartId] = useState('');
  const [pathEndId, setPathEndId] = useState('');
  const [pathNodeIds, setPathNodeIds] = useState<string[]>([]);
  const [pathEdgeIds, setPathEdgeIds] = useState<string[]>([]);

  // Quick add node / edge
  const [newNodeName, setNewNodeName] = useState('');
  const [newNodeDesc, setNewNodeDesc] = useState('');
  const [newNodeType, setNewNodeType] = useState<GraphEntityType>('fact');
  const [newNodeKind, setNewNodeKind] = useState<GraphMemoryKind>('semantic');
  const [newNodePrivacy, setNewNodePrivacy] = useState<PrivacyClass>('personal');
  const [newNodeProject, setNewNodeProject] = useState('');
  const [edgeTargetId, setEdgeTargetId] = useState('');
  const [edgeType, setEdgeType] = useState<RelationshipType>('RELATED_TO');

  // Explorer hybrid retrieval
  const [query, setQuery] = useState('');
  const [agentScope, setAgentScope] = useState('agent-main');
  const [category, setCategory] = useState<'all' | MemoryCategory>('all');
  const [hits, setHits] = useState<HybridRetrievalHit[]>([]);
  const [searching, setSearching] = useState(false);

  // Legacy memory note CRUD (kept synced into knowledge graph)
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [newCat, setNewCat] = useState<MemoryCategory>('long-term');
  const [tags, setTags] = useState('');
  const [localOnly, setLocalOnly] = useState(true);
  const [retentionDays, setRetentionDays] = useState(365);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Maintenance & backups
  const [mergeKeepId, setMergeKeepId] = useState('');
  const [mergeDropId, setMergeDropId] = useState('');
  const [deleteProjectKey, setDeleteProjectKey] = useState('');
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [clearConfirmText, setClearConfirmText] = useState('');
  const [clearIncludeResearch, setClearIncludeResearch] = useState(false);
  const [backups, setBackups] = useState<MemoryBackupInfo[]>([]);
  const [restoreTarget, setRestoreTarget] = useState<string | null>(null);
  const [restoreConfirmText, setRestoreConfirmText] = useState('');
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [auditEntries, setAuditEntries] = useState<MemoryAccessAuditEntry[]>([]);
  const [extractJobs, setExtractJobs] = useState<MemoryExtractionJobStatus[]>([]);
  const [asyncExtractText, setAsyncExtractText] = useState('');
  const [pruningExpired, setPruningExpired] = useState(false);
  const importRef = useRef<HTMLInputElement | null>(null);

  const loadGraphAndOverview = async () => {
    const params = new URLSearchParams({ limit: String(nodeLimit) });
    if (projectFilter) params.set('projectKey', projectFilter);
    if (kindFilter) params.set('memoryKind', kindFilter);
    if (entityFilter) params.set('entityType', entityFilter);
    if (focusNodeId) {
      params.set('focusNodeId', focusNodeId);
      params.set('hops', '2');
    }
    if (includeOutdated || timeRange === 'outdated') params.set('includeOutdated', 'true');

    try {
      const [ovRes, gRes, ctrRes] = await Promise.all([
        apiFetch('/api/memory/overview'),
        apiFetch(`/api/memory/graph?${params.toString()}`),
        apiFetch('/api/memory/contradictions'),
      ]);
      if (ovRes.ok) setOverview((await ovRes.json()) as MemoryOverview);
      if (gRes.ok) setGraph((await gRes.json()) as GraphViewPayload);
      if (ctrRes.ok) setContradictions((await ctrRes.json()) as MemoryContradiction[]);
    } catch {
      setFeedback({ text: 'Unable to load knowledge graph right now.', tone: 'rose' });
    }
  };

  const loadBackups = async () => {
    try {
      const resp = await apiFetch('/api/backup/list');
      if (resp.ok) {
        const data = (await resp.json()) as { backups: MemoryBackupInfo[] };
        setBackups(data.backups ?? []);
      }
    } catch {
      // Non-fatal
    }
  };

  const loadMaintenanceExtras = async () => {
    try {
      const [audRes, jobRes] = await Promise.all([
        apiFetch('/api/memory/audit'),
        apiFetch('/api/memory/extract/jobs'),
      ]);
      if (audRes.ok) {
        setAuditEntries((await audRes.json()) as MemoryAccessAuditEntry[]);
      }
      if (jobRes.ok) {
        setExtractJobs((await jobRes.json()) as MemoryExtractionJobStatus[]);
      }
    } catch {
      // Non-fatal
    }
  };

  useEffect(() => {
    void loadGraphAndOverview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectFilter, kindFilter, entityFilter, focusNodeId, includeOutdated, timeRange, nodeLimit]);

  useEffect(() => {
    if (tab === 'maintenance') {
      void loadBackups();
      void loadMaintenanceExtras();
    }
  }, [tab]);

  const runRetrieval = async (searchText: string) => {
    setSearching(true);
    try {
      const params = new URLSearchParams({
        q: searchText,
        agentId: agentScope,
        limit: '16',
        hops: '2',
        includeOutdated: includeOutdated ? 'true' : 'false',
      });
      if (projectFilter) params.set('projectKey', projectFilter);
      const resp = await apiFetch(`/api/memory/retrieve?${params.toString()}`);
      if (resp.ok) {
        const data = (await resp.json()) as { hits: HybridRetrievalHit[] };
        setHits(data.hits);
      }
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    if (tab !== 'explorer') return;
    const timer = window.setTimeout(() => {
      void runRetrieval(query);
    }, 200);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, query, agentScope, projectFilter, includeOutdated]);

  // Apply client-side time-range filter and collapsible hub neighborhoods cleanly
  const { visibleNodes, visibleEdges, hiddenNeighborCounts } = useMemo(() => {
    const rawNodes = graph?.nodes ?? [];
    const rawEdges = graph?.edges ?? [];
    const now = Date.now();

    const timeFiltered = rawNodes.filter((n) => {
      if (timeRange === 'all') return true;
      if (timeRange === 'outdated') return !n.isCurrent || n.status === 'outdated';
      const ts = Date.parse(n.updatedAt || n.learnedAt);
      if (!Number.isFinite(ts)) return true;
      const days = timeRange === '7d' ? 7 : 30;
      return now - ts <= days * 86_400_000;
    });

    const keepIds = new Set(timeFiltered.map((n) => n.id));
    const activeEdges = rawEdges.filter((e) => keepIds.has(e.sourceId) && keepIds.has(e.targetId));

    const collapsedSet = new Set(collapsedNodeIds.filter((id) => keepIds.has(id)));
    const hiddenCounts: Record<string, number> = {};
    const hiddenIds = new Set<string>();

    if (collapsedSet.size > 0) {
      const adj = new Map<string, Set<string>>();
      for (const n of timeFiltered) adj.set(n.id, new Set());
      for (const e of activeEdges) {
        adj.get(e.sourceId)?.add(e.targetId);
        adj.get(e.targetId)?.add(e.sourceId);
      }
      for (const hubId of collapsedSet) {
        let count = 0;
        for (const neighbor of adj.get(hubId) ?? []) {
          if (neighbor === hubId || collapsedSet.has(neighbor) || neighbor === selectedNodeId) continue;
          const neighborLinks = [...(adj.get(neighbor) ?? [])];
          // Hide neighbors exclusively attached to collapsed hub(s)
          const hasVisibleAnchor = neighborLinks.some((id) => !collapsedSet.has(id) && id !== neighbor);
          if (!hasVisibleAnchor) {
            hiddenIds.add(neighbor);
            count += 1;
          }
        }
        if (count > 0) hiddenCounts[hubId] = count;
      }
    }

    const finalNodes = timeFiltered.filter((n) => !hiddenIds.has(n.id));
    const finalNodeSet = new Set(finalNodes.map((n) => n.id));
    const finalEdges = activeEdges.filter((e) => finalNodeSet.has(e.sourceId) && finalNodeSet.has(e.targetId));
    return { visibleNodes: finalNodes, visibleEdges: finalEdges, hiddenNeighborCounts: hiddenCounts };
  }, [graph, timeRange, collapsedNodeIds, selectedNodeId]);

  const searchMatches = useMemo(() => {
    const q = graphSearch.trim().toLowerCase();
    if (!q) return [];
    return visibleNodes.filter(
      (n) =>
        n.name.toLowerCase().includes(q) ||
        n.description.toLowerCase().includes(q) ||
        (n.aliases ?? []).some((a) => a.toLowerCase().includes(q)) ||
        n.tags.some((t) => t.toLowerCase().includes(q)) ||
        (n.projectKey ?? '').toLowerCase().includes(q)
    );
  }, [visibleNodes, graphSearch]);

  const selectedNode = useMemo(
    () => graph?.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph, selectedNodeId]
  );

  useEffect(() => {
    setEditingNode(false);
    setEditingEdgeId(null);
    if (selectedNode) {
      setEditNodeName(selectedNode.name);
      setEditNodeDesc(selectedNode.description);
      setEditNodeAliases((selectedNode.aliases ?? []).join(', '));
      setEditNodeTags(selectedNode.tags.join(', '));
      setEditNodeStatus(selectedNode.status);
      setEditNodePrivacy(selectedNode.privacy);
      setEditNodeProject(selectedNode.projectKey ?? '');
      setEditNodeFreshness(selectedNode.freshnessDays ? String(selectedNode.freshnessDays) : '');
    }
  }, [selectedNode]);

  const selectedEdges = useMemo(() => {
    if (!graph || !selectedNodeId) return [];
    return graph.edges.filter(
      (e) => e.sourceId === selectedNodeId || e.targetId === selectedNodeId
    );
  }, [graph, selectedNodeId]);

  const nodeNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const n of graph?.nodes ?? []) map.set(n.id, n.name);
    return map;
  }, [graph]);

  const filteredLegacy = useMemo(() => {
    const q = query.trim().toLowerCase();
    return state.memories.filter((m) => {
      if (category !== 'all' && m.category !== category) return false;
      if (!q) return true;
      return (
        m.title.toLowerCase().includes(q) ||
        m.content.toLowerCase().includes(q) ||
        m.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [state.memories, query, category]);

  const handleCreateNode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNodeName.trim()) return;
    const resp = await apiFetch('/api/memory/nodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newNodeName.trim(),
        description: newNodeDesc.trim(),
        entityType: newNodeType,
        memoryKind: newNodeKind,
        privacy: newNodePrivacy,
        projectKey: newNodeProject.trim() || null,
        connectToId: selectedNodeId || undefined,
        relType: selectedNodeId ? edgeType : undefined,
      }),
    });
    if (resp.ok) {
      const created = (await resp.json()) as GraphNode;
      setNewNodeName('');
      setNewNodeDesc('');
      setSelectedNodeId(created.id);
      setFeedback({ text: `Added graph node "${created.name}".`, tone: 'ok' });
      await loadGraphAndOverview();
    }
  };

  const handleConnectEdge = async () => {
    if (!selectedNodeId || !edgeTargetId || selectedNodeId === edgeTargetId) return;
    const resp = await apiFetch('/api/memory/edges', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceId: selectedNodeId,
        targetId: edgeTargetId,
        type: edgeType,
      }),
    });
    if (resp.ok) {
      setEdgeTargetId('');
      setFeedback({ text: `Linked relationship ${edgeType}.`, tone: 'ok' });
      await loadGraphAndOverview();
    }
  };

  const handleMarkNodeOutdated = async (node: GraphNode) => {
    const resp = await apiFetch(`/api/memory/nodes/${encodeURIComponent(node.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'outdated', isCurrent: false }),
    });
    if (resp.ok) {
      setFeedback({ text: `Marked "${node.name}" as outdated.`, tone: 'amber' });
      await loadGraphAndOverview();
    }
  };

  const handleSaveNodeEdits = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNode || !editNodeName.trim()) return;
    const parsedFreshness = editNodeFreshness.trim() ? Number(editNodeFreshness.trim()) : null;
    const resp = await apiFetch(`/api/memory/nodes/${encodeURIComponent(selectedNode.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: editNodeName.trim(),
        description: editNodeDesc.trim(),
        aliases: editNodeAliases
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean),
        tags: editNodeTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        status: editNodeStatus,
        isCurrent: editNodeStatus !== 'outdated',
        privacy: editNodePrivacy,
        projectKey: editNodeProject.trim() || null,
        freshnessDays:
          parsedFreshness !== null && Number.isFinite(parsedFreshness) && parsedFreshness > 0
            ? Math.round(parsedFreshness)
            : null,
      }),
    });
    if (resp.ok) {
      setEditingNode(false);
      setFeedback({ text: `Updated "${editNodeName.trim()}".`, tone: 'ok' });
      await loadGraphAndOverview();
    } else {
      setFeedback({ text: 'Failed to save node changes.', tone: 'rose' });
    }
  };

  const handleToggleCollapseNode = (nodeId: string) => {
    setCollapsedNodeIds((prev) =>
      prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId]
    );
  };

  const handleStartEditEdge = (edge: GraphEdge) => {
    setEditingEdgeId(edge.id);
    setEditEdgeType(edge.type);
    setEditEdgeCurrent(edge.isCurrent !== false);
  };

  const handleSaveEdge = async (edgeId: string) => {
    const resp = await apiFetch(`/api/memory/edges/${encodeURIComponent(edgeId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: editEdgeType, isCurrent: editEdgeCurrent }),
    });
    if (resp.ok) {
      setEditingEdgeId(null);
      setFeedback({ text: `Updated relationship to ${editEdgeType}.`, tone: 'ok' });
      await loadGraphAndOverview();
    }
  };

  const handleDeleteEdge = async (edgeId: string) => {
    const resp = await apiFetch(`/api/memory/edges/${encodeURIComponent(edgeId)}`, {
      method: 'DELETE',
    });
    if (resp.ok) {
      if (editingEdgeId === edgeId) setEditingEdgeId(null);
      setFeedback({ text: 'Removed relationship from graph.', tone: 'ok' });
      await loadGraphAndOverview();
    }
  };

  const handleDeleteNode = async (nodeId: string) => {
    const resp = await apiFetch(`/api/memory/nodes/${encodeURIComponent(nodeId)}`, {
      method: 'DELETE',
    });
    if (resp.ok) {
      if (selectedNodeId === nodeId) setSelectedNodeId(null);
      if (focusNodeId === nodeId) setFocusNodeId(null);
      setCollapsedNodeIds((prev) => prev.filter((id) => id !== nodeId));
      setFeedback({ text: 'Memory node deleted from knowledge graph.', tone: 'ok' });
      await loadGraphAndOverview();
    }
  };

  const handleFindPath = async () => {
    if (!pathStartId || !pathEndId) return;
    const resp = await apiFetch('/api/memory/graph/path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceId: pathStartId, targetId: pathEndId }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { nodeIds: string[]; edgeIds: string[] };
      const nodes = data.nodeIds ?? [];
      setPathNodeIds(nodes);
      setPathEdgeIds(data.edgeIds ?? []);
      setFeedback({
        text:
          nodes.length > 0
            ? `Highlighted ${Math.max(0, nodes.length - 1)}-hop path between selected nodes.`
            : 'No path connects those two nodes in the graph.',
        tone: nodes.length > 0 ? 'ok' : 'amber',
      });
    }
  };

  const handleResolveContradiction = async (
    id: string,
    resolution: 'kept-existing' | 'accepted-new' | 'preserved-both'
  ) => {
    const resp = await apiFetch(`/api/memory/contradictions/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolution }),
    });
    if (resp.ok) {
      setFeedback({ text: `Contradiction resolved (${resolution}).`, tone: 'ok' });
      await loadGraphAndOverview();
    }
  };

  const handleSaveLegacy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    const payload = {
      title: title.trim(),
      content: content.trim(),
      category: newCat,
      tags: tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      localOnly,
      retentionDays,
    };

    if (editingId) {
      await apiFetch(`/api/memory/${encodeURIComponent(editingId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } else {
      await apiFetch('/api/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    }
    setTitle('');
    setContent('');
    setTags('');
    setEditingId(null);
    await onRefresh();
    await loadGraphAndOverview();
  };

  const handleEditLegacy = (item: MemoryItem) => {
    setEditingId(item.id);
    setTitle(item.title);
    setContent(item.content);
    setNewCat(item.category);
    setTags(item.tags.join(', '));
    setLocalOnly(item.localOnly);
    setRetentionDays(item.retentionDays);
  };

  const handleDeleteLegacy = async (id: string) => {
    await apiFetch(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (editingId === id) {
      setEditingId(null);
      setTitle('');
      setContent('');
    }
    await onRefresh();
    await loadGraphAndOverview();
  };

  const handleExportGraph = async () => {
    const resp = await apiFetch('/api/memory/export');
    const data = resp.ok ? await resp.json() : { memories: state.memories };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jarvis-memory-graph-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}')) as unknown;
        if (Array.isArray(parsed)) {
          await apiFetch('/api/memory/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ items: parsed }),
          });
          setFeedback({ text: 'Imported legacy memory entries.', tone: 'ok' });
        } else {
          const resp = await apiFetch('/api/memory/import/graph', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(parsed),
          });
          if (resp.ok) {
            const summary = (await resp.json()) as { nodesAdded?: number; edgesAdded?: number };
            setFeedback({
              text: `Imported ${summary.nodesAdded ?? 0} node(s) and ${summary.edgesAdded ?? 0} edge(s).`,
              tone: 'ok',
            });
          }
        }
        await onRefresh();
        await loadGraphAndOverview();
      } catch {
        setFeedback({ text: 'Malformed JSON import file.', tone: 'rose' });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleConsolidate = async () => {
    const resp = await apiFetch('/api/memory/consolidate', { method: 'POST' });
    if (resp.ok) {
      const r = (await resp.json()) as {
        duplicatesMerged: number;
        orphansLinked: number;
        preferencesPromoted: number;
        outdatedFlagged: number;
      };
      setFeedback({
        text: `Consolidated: ${r.duplicatesMerged} merged, ${r.orphansLinked} linked, ${r.preferencesPromoted} promoted, ${r.outdatedFlagged} flagged outdated.`,
        tone: 'ok',
      });
      await loadGraphAndOverview();
    }
  };

  const handleIntegrityCheck = async () => {
    const resp = await apiFetch('/api/memory/integrity');
    if (resp.ok) {
      const data = (await resp.json()) as { ok: boolean; detail: string };
      setFeedback({
        text: `SQLite integrity check: ${data.ok ? 'OK' : 'Issue'} (${data.detail})`,
        tone: data.ok ? 'ok' : 'rose',
      });
      await loadGraphAndOverview();
    }
  };

  const handleMergeNodes = async () => {
    if (!mergeKeepId || !mergeDropId || mergeKeepId === mergeDropId) return;
    const resp = await apiFetch('/api/memory/nodes/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keepId: mergeKeepId, mergeId: mergeDropId }),
    });
    if (resp.ok) {
      setMergeDropId('');
      setFeedback({ text: 'Merged duplicate nodes and preserved relationships.', tone: 'ok' });
      await loadGraphAndOverview();
    }
  };

  const handleDeleteProject = async () => {
    if (!deleteProjectKey.trim()) return;
    const resp = await apiFetch(
      `/api/memory/projects/${encodeURIComponent(deleteProjectKey.trim())}`,
      { method: 'DELETE' }
    );
    if (resp.ok) {
      const data = (await resp.json()) as { removed: number };
      setFeedback({ text: `Removed ${data.removed} node(s) from project "${deleteProjectKey}".`, tone: 'amber' });
      setDeleteProjectKey('');
      await loadGraphAndOverview();
    }
  };

  const handleRebuildFts = async () => {
    const resp = await apiFetch('/api/memory/rebuild-fts', { method: 'POST' });
    if (resp.ok) {
      const data = (await resp.json()) as { indexed: number };
      setFeedback({ text: `Rebuilt search index across ${data.indexed} node(s).`, tone: 'ok' });
      await loadGraphAndOverview();
    }
  };

  const handlePruneExpired = async () => {
    setPruningExpired(true);
    try {
      const resp = await apiFetch('/api/memory/prune', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includeConfirmed: false }),
      });
      const data = (await resp.json()) as { removedCount?: number; error?: string };
      if (resp.ok) {
        setFeedback({
          text: `Pruned ${data.removedCount ?? 0} expired non-confirmed memory node(s).`,
          tone: 'ok',
        });
        await loadGraphAndOverview();
        await loadMaintenanceExtras();
      } else {
        setFeedback({ text: String(data.error || 'Could not prune expired memories.'), tone: 'amber' });
      }
    } finally {
      setPruningExpired(false);
    }
  };

  const handleAsyncExtract = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = asyncExtractText.trim();
    if (!trimmed) return;
    const resp = await apiFetch('/api/memory/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: trimmed, explicit: true, async: true }),
    });
    const data = (await resp.json()) as MemoryExtractionJobStatus & { error?: string };
    if (resp.ok) {
      setAsyncExtractText('');
      setFeedback({ text: `Queued extraction job ${data.id}.`, tone: 'ok' });
      await loadMaintenanceExtras();
      window.setTimeout(() => {
        void loadMaintenanceExtras();
        void loadGraphAndOverview();
      }, 600);
    } else {
      setFeedback({ text: String(data.error || 'Could not queue extraction job.'), tone: 'amber' });
    }
  };

  const handleCancelExtractJob = async (jobId: string) => {
    const resp = await apiFetch(`/api/memory/extract/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    });
    if (resp.ok) {
      setFeedback({ text: `Cancelled extraction job ${jobId}.`, tone: 'amber' });
      await loadMaintenanceExtras();
    }
  };

  const handleCreateBackup = async () => {
    setCreatingBackup(true);
    try {
      const resp = await apiFetch('/api/backup', { method: 'POST' });
      const data = await resp.json();
      if (resp.ok) {
        setFeedback({
          text: `Created backup snapshot ${data.memoryBackup || data.filename}.`,
          tone: 'ok',
        });
        await loadBackups();
        await onRefresh();
      } else {
        setFeedback({ text: String(data?.error || 'Backup failed.'), tone: 'rose' });
      }
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleRestoreBackup = async () => {
    if (!restoreTarget) return;
    const resp = await apiFetch('/api/backup/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: restoreTarget,
        confirmation: restoreConfirmText.trim(),
      }),
    });
    const data = await resp.json();
    if (resp.ok) {
      setRestoreTarget(null);
      setRestoreConfirmText('');
      setSelectedNodeId(null);
      setFeedback({
        text: `Restored ${data.nodesRestored} node(s) and ${data.edgesRestored} edge(s).`,
        tone: 'ok',
      });
      await loadGraphAndOverview();
      await loadBackups();
    } else {
      setFeedback({ text: String(data?.error || 'Restore failed.'), tone: 'rose' });
    }
  };

  const handleClearAll = async () => {
    const resp = await apiFetch('/api/memory/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmation: clearConfirmText.trim(),
        includeResearch: clearIncludeResearch,
      }),
    });
    if (resp.ok) {
      setClearModalOpen(false);
      setClearConfirmText('');
      setClearIncludeResearch(false);
      setSelectedNodeId(null);
      setFeedback({
        text: clearIncludeResearch
          ? 'Cleared all knowledge graph memory and stored research records.'
          : 'Cleared all knowledge graph memory.',
        tone: 'amber',
      });
      await loadGraphAndOverview();
    } else {
      setFeedback({ text: 'Type DELETE_ALL_MEMORY to confirm.', tone: 'rose' });
    }
  };

  const openContradictionsCount = contradictions.filter((c) => c.status === 'open').length;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-sky-200/10 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Memory Center
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Local SQLite + FTS5 networked knowledge graph with provenance, contradiction tracking, and agent scoping
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={importRef}
            type="file"
            accept="application/json"
            onChange={handleImport}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => importRef.current?.click()}
            className="flex items-center gap-1.5 rounded-xl border border-sky-200/15 bg-slate-900/60 px-3 py-2 text-xs text-slate-200 hover:border-sky-300/40"
          >
            <Upload className="h-3.5 w-3.5" />
            Import JSON
          </button>
          <button
            type="button"
            onClick={() => void handleExportGraph()}
            className="flex items-center gap-1.5 rounded-xl border border-sky-200/15 bg-slate-900/60 px-3 py-2 text-xs text-slate-200 hover:border-sky-300/40"
          >
            <Download className="h-3.5 w-3.5" />
            Export Graph
          </button>
        </div>
      </div>

      {/* Overview Metric Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <GlassSurface as="div" tone="subtle" className="p-3.5">
          <div className="text-[11px] text-slate-400">Graph Nodes</div>
          <div className="mt-1 font-mono text-xl font-semibold text-slate-100 tabular-nums">
            {overview?.currentNodes ?? '—'}
            <span className="ml-1.5 text-[11px] font-normal text-slate-400">
              / {overview?.totalNodes ?? 0}
            </span>
          </div>
        </GlassSurface>
        <GlassSurface as="div" tone="subtle" className="p-3.5">
          <div className="text-[11px] text-slate-400">Relationships</div>
          <div className="mt-1 font-mono text-xl font-semibold text-sky-200 tabular-nums">
            {overview?.totalEdges ?? '—'}
          </div>
        </GlassSurface>
        <GlassSurface as="div" tone="subtle" className="p-3.5">
          <div className="text-[11px] text-slate-400">Contradictions</div>
          <div
            className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
              openContradictionsCount > 0 ? 'text-amber-300' : 'text-emerald-300'
            }`}
          >
            {openContradictionsCount}
          </div>
        </GlassSurface>
        <GlassSurface as="div" tone="subtle" className="p-3.5">
          <div className="text-[11px] text-slate-400">External Sources</div>
          <div className="mt-1 font-mono text-xl font-semibold text-slate-100 tabular-nums">
            {overview?.externalSources ?? 0}
          </div>
        </GlassSurface>
        <GlassSurface as="div" tone="subtle" className="p-3.5 col-span-2 sm:col-span-1">
          <div className="text-[11px] text-slate-400">Engine Integrity</div>
          <div className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-emerald-300">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>{overview?.lastIntegrityOk === false ? 'Check needed' : 'SQLite FTS5 OK'}</span>
          </div>
        </GlassSurface>
      </div>

      {feedback && (
        <GlassSurface
          as="div"
          tone={feedback.tone === 'rose' ? 'rose' : feedback.tone === 'amber' ? 'amber' : 'subtle'}
          className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline">
            Dismiss
          </button>
        </GlassSurface>
      )}

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-sky-200/10 bg-slate-950/55 p-1.5">
        {(
          [
            { id: 'graph', label: 'Network Graph', icon: GitFork },
            { id: 'explorer', label: 'Memory Explorer', icon: Search },
            {
              id: 'contradictions',
              label: `Contradictions${openContradictionsCount ? ` (${openContradictionsCount})` : ''}`,
              icon: AlertTriangle,
            },
            { id: 'maintenance', label: 'Maintenance', icon: Database },
          ] as Array<{ id: MemoryTab; label: string; icon: React.ComponentType<{ className?: string }> }>
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-sky-400/18 text-sky-100 shadow-[inset_0_0_0_1px_rgba(125,211,252,0.3)]'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Interactive Network Graph */}
      {tab === 'graph' && (
        <div className="space-y-4">
          <GlassSurface className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="search"
                  value={graphSearch}
                  onChange={(e) => setGraphSearch(e.target.value)}
                  placeholder="Search graph (name, alias, tag, project)…"
                  aria-label="Search knowledge graph"
                  className="w-full rounded-xl border border-sky-200/15 bg-slate-950/70 py-1.5 pl-8 pr-2.5 text-xs text-slate-100 placeholder:text-slate-500"
                />
              </div>
              <select
                value={timeRange}
                onChange={(e) => setTimeRange(e.target.value as 'all' | '7d' | '30d' | 'outdated')}
                aria-label="Time range filter"
                className="rounded-xl border border-sky-200/15 bg-slate-950/70 px-3 py-1.5 text-xs text-slate-200"
              >
                <option value="all">All time</option>
                <option value="7d">Last 7d</option>
                <option value="30d">Last 30d</option>
                <option value="outdated">Outdated only</option>
              </select>
              <select
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                aria-label="Filter by project"
                className="rounded-xl border border-sky-200/15 bg-slate-950/70 px-3 py-1.5 text-xs text-slate-200"
              >
                <option value="">All projects</option>
                {(graph?.projects ?? []).map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <select
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value)}
                aria-label="Filter by memory kind"
                className="rounded-xl border border-sky-200/15 bg-slate-950/70 px-3 py-1.5 text-xs text-slate-200"
              >
                <option value="">All memory kinds</option>
                {MEMORY_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
              <select
                value={entityFilter}
                onChange={(e) => setEntityFilter(e.target.value)}
                aria-label="Filter by entity type"
                className="rounded-xl border border-sky-200/15 bg-slate-950/70 px-3 py-1.5 text-xs text-slate-200"
              >
                <option value="">All entity types</option>
                {ENTITY_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <select
                value={nodeLimit}
                onChange={(e) => setNodeLimit(Number(e.target.value))}
                aria-label="Node display limit"
                className="rounded-xl border border-sky-200/15 bg-slate-950/70 px-3 py-1.5 font-mono text-xs text-slate-200"
              >
                <option value={25}>Cap 25</option>
                <option value={40}>Cap 40</option>
                <option value={80}>Cap 80</option>
                <option value={150}>Cap 150</option>
                <option value={300}>Cap 300</option>
              </select>
              <label className="flex items-center gap-1.5 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={includeOutdated}
                  onChange={(e) => setIncludeOutdated(e.target.checked)}
                  className="accent-sky-400"
                />
                Show outdated
              </label>
              {collapsedNodeIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCollapsedNodeIds([])}
                  className="rounded-xl border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 text-xs text-sky-200"
                >
                  Expand all ({collapsedNodeIds.length})
                </button>
              )}
              {focusNodeId && (
                <button
                  type="button"
                  onClick={() => setFocusNodeId(null)}
                  className="rounded-xl border border-amber-400/35 bg-amber-500/12 px-2.5 py-1 text-xs text-amber-200"
                >
                  Clear focus
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setPathNodeIds([]);
                  setPathEdgeIds([]);
                  void loadGraphAndOverview();
                }}
                className="ml-auto flex items-center gap-1 rounded-xl border border-sky-200/15 px-2.5 py-1.5 text-xs text-slate-200 hover:border-sky-300/40"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </button>
            </div>
            {graphSearch.trim() && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-slate-400">
                  {searchMatches.length} match(es):
                </span>
                {searchMatches.slice(0, 8).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedNodeId(m.id)}
                    className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-200 hover:bg-emerald-500/20"
                  >
                    {m.name}
                  </button>
                ))}
              </div>
            )}
            {graph && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-slate-400">
                <span>
                  Showing {visibleNodes.length}/{graph.totalNodes} nodes · {visibleEdges.length} edges
                </span>
                {graph.totalNodes > nodeLimit && (
                  <button
                    type="button"
                    onClick={() => setNodeLimit((l) => Math.min(300, l + 40))}
                    className="text-sky-300 hover:underline"
                  >
                    Load more (+40)
                  </button>
                )}
                {graph.clusters.slice(0, 6).map((c) => (
                  <span key={c.entityType}>
                    {c.entityType}:{c.count}
                  </span>
                ))}
              </div>
            )}
          </GlassSurface>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-8">
              <KnowledgeGraphCanvas
                nodes={visibleNodes}
                edges={visibleEdges}
                selectedNodeId={selectedNodeId}
                onSelectNode={(id) => setSelectedNodeId(id)}
                highlightedPathNodeIds={pathNodeIds}
                highlightedPathEdgeIds={pathEdgeIds}
                highlightedSearchNodeIds={searchMatches.map((m) => m.id)}
                hiddenNeighborCounts={hiddenNeighborCounts}
                onToggleCollapseNode={handleToggleCollapseNode}
              />

              {/* Multi-hop Path Finder */}
              <GlassSurface as="div" tone="subtle" className="flex flex-wrap items-center gap-2.5 p-3.5">
                <span className="flex items-center gap-1.5 text-xs font-medium text-slate-200">
                  <Link2 className="h-3.5 w-3.5 text-sky-300" />
                  Path finder:
                </span>
                <select
                  value={pathStartId}
                  onChange={(e) => setPathStartId(e.target.value)}
                  aria-label="Start node"
                  className="min-w-[150px] flex-1 rounded-lg border border-slate-700 bg-slate-950/75 px-2.5 py-1.5 text-xs text-slate-200"
                >
                  <option value="">Start node…</option>
                  {(graph?.nodes ?? []).map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
                </select>
                <select
                  value={pathEndId}
                  onChange={(e) => setPathEndId(e.target.value)}
                  aria-label="Target node"
                  className="min-w-[150px] flex-1 rounded-lg border border-slate-700 bg-slate-950/75 px-2.5 py-1.5 text-xs text-slate-200"
                >
                  <option value="">Target node…</option>
                  {(graph?.nodes ?? []).map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleFindPath()}
                  disabled={!pathStartId || !pathEndId}
                  className="rounded-lg bg-sky-500/85 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-45"
                >
                  Trace Path
                </button>
              </GlassSurface>
            </div>

            {/* Inspector + Add Node */}
            <div className="space-y-4 lg:col-span-4">
              <GlassSurface className="space-y-3 p-4">
                <SectionHeader
                  title={selectedNode ? selectedNode.name : 'Node Inspector'}
                  meta={selectedNode ? selectedNode.entityType : 'Select a node'}
                />
                {!selectedNode ? (
                  <p className="text-xs text-slate-400">
                    Click any node in the graph to inspect its epistemic status, confidence, provenance, temporal validity, and connected relationships.
                  </p>
                ) : editingNode ? (
                  <form onSubmit={handleSaveNodeEdits} className="space-y-2 text-xs">
                    <input
                      type="text"
                      value={editNodeName}
                      onChange={(e) => setEditNodeName(e.target.value)}
                      placeholder="Node name"
                      aria-label="Edit node name"
                      required
                      className="w-full rounded-lg border border-sky-200/15 bg-slate-950/75 px-2.5 py-1.5 text-slate-100"
                    />
                    <textarea
                      rows={3}
                      value={editNodeDesc}
                      onChange={(e) => setEditNodeDesc(e.target.value)}
                      placeholder="Description…"
                      aria-label="Edit node description"
                      className="w-full rounded-lg border border-sky-200/15 bg-slate-950/75 px-2.5 py-1.5 text-slate-100"
                    />
                    <input
                      type="text"
                      value={editNodeAliases}
                      onChange={(e) => setEditNodeAliases(e.target.value)}
                      placeholder="Aliases (comma-separated)"
                      aria-label="Edit node aliases"
                      className="w-full rounded-lg border border-sky-200/15 bg-slate-950/75 px-2.5 py-1.5 text-slate-100"
                    />
                    <input
                      type="text"
                      value={editNodeTags}
                      onChange={(e) => setEditNodeTags(e.target.value)}
                      placeholder="Tags (comma-separated)"
                      aria-label="Edit node tags"
                      className="w-full rounded-lg border border-sky-200/15 bg-slate-950/75 px-2.5 py-1.5 text-slate-100"
                    />
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        value={editNodeStatus}
                        onChange={(e) => setEditNodeStatus(e.target.value as EpistemicStatus)}
                        aria-label="Edit node status"
                        className="rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-200"
                      >
                        <option value="confirmed">confirmed</option>
                        <option value="inferred">inferred</option>
                        <option value="external_research">external_research</option>
                        <option value="temporary">temporary</option>
                        <option value="uncertain">uncertain</option>
                        <option value="outdated">outdated</option>
                      </select>
                      <select
                        value={editNodePrivacy}
                        onChange={(e) => setEditNodePrivacy(e.target.value as PrivacyClass)}
                        aria-label="Edit node privacy"
                        className="rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-200"
                      >
                        <option value="personal">personal</option>
                        <option value="project">project</option>
                        <option value="external">external</option>
                        <option value="sensitive">sensitive</option>
                      </select>
                      <input
                        type="text"
                        value={editNodeProject}
                        onChange={(e) => setEditNodeProject(e.target.value)}
                        placeholder="project key"
                        aria-label="Edit node project key"
                        className="rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-200"
                      />
                      <input
                        type="number"
                        min={1}
                        max={3650}
                        value={editNodeFreshness}
                        onChange={(e) => setEditNodeFreshness(e.target.value)}
                        placeholder="freshness days"
                        aria-label="Edit freshness days"
                        className="rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1 font-mono text-[11px] text-slate-200"
                      />
                    </div>
                    <div className="flex gap-2 pt-1">
                      <button
                        type="submit"
                        className="flex-1 rounded-lg bg-sky-500 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                      >
                        Save Changes
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingNode(false)}
                        className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="space-y-3 text-xs">
                    <p className="leading-relaxed text-slate-200">{selectedNode.description || 'No description.'}</p>
                    {selectedNode.aliases && selectedNode.aliases.length > 0 && (
                      <div className="text-[11px] text-slate-400">
                        <span className="font-semibold text-slate-300">Aliases: </span>
                        {selectedNode.aliases.join(', ')}
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-2 rounded-xl border border-sky-200/10 bg-slate-950/50 p-2.5 font-mono text-[11px]">
                      <div>
                        <span className="text-slate-500">Status: </span>
                        <span className="text-slate-200">{selectedNode.status}</span>
                      </div>
                      <div>
                        <span className="text-slate-500">Kind: </span>
                        <span className="text-slate-200">{selectedNode.memoryKind}</span>
                      </div>
                      <div>
                        <span className="text-slate-500">Privacy: </span>
                        <span className="text-slate-200">{selectedNode.privacy}</span>
                      </div>
                      <div>
                        <span className="text-slate-500">Conf: </span>
                        <span className="text-sky-200 tabular-nums">
                          {Math.round(selectedNode.confidence * 100)}%
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">Evidence: </span>
                        <span className="text-slate-200 tabular-nums">{selectedNode.evidenceCount}</span>
                      </div>
                      <div>
                        <span className="text-slate-500">Current: </span>
                        <span className="text-slate-200">{selectedNode.isCurrent ? 'yes' : 'no'}</span>
                      </div>
                    </div>
                    {selectedNode.sources.length > 0 && (
                      <div className="text-[11px] text-slate-400">
                        <span className="font-semibold text-slate-300">Sources: </span>
                        <span className="font-mono break-all">{selectedNode.sources.join(', ')}</span>
                      </div>
                    )}
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-300">
                        Relationships ({selectedEdges.length})
                      </div>
                      <div className="max-h-44 space-y-1 overflow-y-auto pr-1">
                        {selectedEdges.map((e) => {
                          const isOut = e.sourceId === selectedNode.id;
                          const otherId = isOut ? e.targetId : e.sourceId;
                          const isEditingThisEdge = editingEdgeId === e.id;
                          return (
                            <div
                              key={e.id}
                              className="space-y-1 rounded-lg border border-sky-200/8 bg-slate-950/40 px-2 py-1 text-[11px]"
                            >
                              <div className="flex items-center justify-between gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setSelectedNodeId(otherId)}
                                  className="min-w-0 truncate text-left text-sky-200 hover:underline"
                                >
                                  {isOut ? '→' : '←'} {e.type}{' '}
                                  <span className="text-slate-200">{nodeNameById.get(otherId) ?? otherId}</span>
                                </button>
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditEdge(e)}
                                    aria-label={`Edit relationship ${e.type}`}
                                    className="rounded p-0.5 text-slate-400 hover:text-sky-200"
                                  >
                                    <Pencil className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteEdge(e.id)}
                                    aria-label={`Delete relationship ${e.type}`}
                                    className="rounded p-0.5 text-slate-500 hover:text-rose-400"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                              {isEditingThisEdge && (
                                <div className="flex flex-wrap items-center gap-1.5 border-t border-sky-200/10 pt-1">
                                  <select
                                    value={editEdgeType}
                                    onChange={(ev) => setEditEdgeType(ev.target.value as RelationshipType)}
                                    aria-label="Edit relationship type"
                                    className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-200"
                                  >
                                    {REL_TYPES.map((rt) => (
                                      <option key={rt} value={rt}>
                                        {rt}
                                      </option>
                                    ))}
                                  </select>
                                  <label className="flex items-center gap-1 text-[10px] text-slate-300">
                                    <input
                                      type="checkbox"
                                      checked={editEdgeCurrent}
                                      onChange={(ev) => setEditEdgeCurrent(ev.target.checked)}
                                      className="accent-sky-400"
                                    />
                                    Current
                                  </label>
                                  <button
                                    type="button"
                                    onClick={() => void handleSaveEdge(e.id)}
                                    className="rounded bg-sky-500 px-2 py-0.5 text-[10px] font-semibold text-slate-950"
                                  >
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingEdgeId(null)}
                                    className="text-[10px] text-slate-400 hover:text-slate-200"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Link to another node */}
                    <div className="flex flex-wrap gap-1.5 border-t border-sky-200/10 pt-2.5">
                      <select
                        value={edgeType}
                        onChange={(e) => setEdgeType(e.target.value as RelationshipType)}
                        aria-label="Relationship type"
                        className="rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1 font-mono text-[10px] text-slate-200"
                      >
                        {REL_TYPES.map((rt) => (
                          <option key={rt} value={rt}>
                            {rt}
                          </option>
                        ))}
                      </select>
                      <select
                        value={edgeTargetId}
                        onChange={(e) => setEdgeTargetId(e.target.value)}
                        aria-label="Target node to link"
                        className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-200"
                      >
                        <option value="">Link to…</option>
                        {(graph?.nodes ?? [])
                          .filter((n) => n.id !== selectedNode.id)
                          .map((n) => (
                            <option key={n.id} value={n.id}>
                              {n.name}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleConnectEdge()}
                        disabled={!edgeTargetId}
                        className="rounded-lg border border-sky-400/35 px-2.5 py-1 text-[11px] text-sky-200 hover:bg-sky-500/15 disabled:opacity-40"
                      >
                        Link
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => setEditingNode(true)}
                        className="flex items-center gap-1 rounded-lg border border-sky-400/35 px-2.5 py-1 text-[11px] text-sky-200 hover:bg-sky-500/15"
                      >
                        <Pencil className="h-3 w-3" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setFocusNodeId(selectedNode.id)}
                        className="rounded-lg border border-sky-200/15 px-2.5 py-1 text-[11px] text-slate-200 hover:border-sky-300/40"
                      >
                        Focus 2-hop
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleCollapseNode(selectedNode.id)}
                        className="rounded-lg border border-sky-200/15 px-2.5 py-1 text-[11px] text-slate-200 hover:border-sky-300/40"
                      >
                        {collapsedNodeIds.includes(selectedNode.id) ? 'Expand' : 'Collapse'}
                      </button>
                      {selectedNode.isCurrent && (
                        <button
                          type="button"
                          onClick={() => void handleMarkNodeOutdated(selectedNode)}
                          className="rounded-lg border border-amber-400/30 px-2.5 py-1 text-[11px] text-amber-200 hover:bg-amber-500/12"
                        >
                          Mark Outdated
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDeleteNode(selectedNode.id)}
                        className="ml-auto rounded-lg border border-rose-400/30 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/12"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                )}
              </GlassSurface>

              {/* Quick Add Node */}
              <GlassSurface className="space-y-2.5 p-4">
                <SectionHeader title="Add Knowledge Node" meta={selectedNode ? 'Links to selected' : 'Standalone'} />
                <form onSubmit={handleCreateNode} className="space-y-2">
                  <input
                    type="text"
                    value={newNodeName}
                    onChange={(e) => setNewNodeName(e.target.value)}
                    placeholder="Entity or fact name"
                    aria-label="New node name"
                    className="w-full rounded-xl border border-sky-200/15 bg-slate-950/65 px-3 py-1.5 text-xs text-slate-100"
                  />
                  <textarea
                    rows={2}
                    value={newNodeDesc}
                    onChange={(e) => setNewNodeDesc(e.target.value)}
                    placeholder="Context or description…"
                    aria-label="New node description"
                    className="w-full rounded-xl border border-sky-200/15 bg-slate-950/65 px-3 py-1.5 text-xs text-slate-100"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={newNodeType}
                      onChange={(e) => setNewNodeType(e.target.value as GraphEntityType)}
                      aria-label="Entity type"
                      className="rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-200"
                    >
                      {ENTITY_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                    <select
                      value={newNodeKind}
                      onChange={(e) => setNewNodeKind(e.target.value as GraphMemoryKind)}
                      aria-label="Memory kind"
                      className="rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-200"
                    >
                      {MEMORY_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                    <select
                      value={newNodePrivacy}
                      onChange={(e) => setNewNodePrivacy(e.target.value as PrivacyClass)}
                      aria-label="Privacy class"
                      className="rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-200"
                    >
                      <option value="personal">personal</option>
                      <option value="project">project</option>
                      <option value="external">external</option>
                      <option value="sensitive">sensitive</option>
                    </select>
                    <input
                      type="text"
                      value={newNodeProject}
                      onChange={(e) => setNewNodeProject(e.target.value)}
                      placeholder="project key"
                      className="rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-200"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={!newNodeName.trim()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-sky-500 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-45"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Node
                  </button>
                </form>
              </GlassSurface>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Hybrid Explorer & Saved Notes */}
      {tab === 'explorer' && (
        <div className="space-y-5">
          <GlassSurface className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Hybrid search (FTS5 + local vector cosine + 2-hop graph)…"
                  aria-label="Hybrid memory search"
                  className="w-full rounded-xl border border-sky-200/15 bg-slate-950/65 py-2 pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500"
                />
              </div>
              <select
                value={agentScope}
                onChange={(e) => setAgentScope(e.target.value)}
                aria-label="Agent permission scope"
                className="rounded-xl border border-sky-200/15 bg-slate-950/70 px-3 py-2 text-xs text-slate-200"
              >
                <option value="agent-main">Scope: J.A.R.V.I.S. (no sensitive)</option>
                <option value="agent-research">Scope: J.O.C.A.S.T.A. (project/external)</option>
                <option value="agent-dev">Scope: T.A.D.A.S.H.I. (project/external)</option>
                <option value="agent-security">Scope: E.D.I.T.H. (full + sensitive)</option>
                <option value="agent-automation">Scope: V.E.R.O.N.I.C.A.</option>
              </select>
            </div>
            <div className="text-[11px] text-slate-400">
              {searching
                ? 'Searching SQLite FTS5 & graph neighbors…'
                : `${hits.length} ranked hit(s) under ${agentScope} privacy policy`}
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {hits.map((hit) => (
                <article
                  key={hit.node.id}
                  className="flex flex-col justify-between rounded-xl border border-sky-200/10 bg-slate-950/45 p-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-100">{hit.node.name}</h3>
                      <span className="font-mono text-[11px] text-sky-300 tabular-nums">
                        {hit.score.toFixed(2)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                      {hit.node.description}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-slate-400">
                      <span
                        className={`rounded border px-1.5 py-0.5 ${
                          hit.node.status === 'confirmed'
                            ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                            : hit.node.status === 'external_research'
                              ? 'border-sky-400/30 bg-sky-500/10 text-sky-200'
                              : hit.node.status === 'outdated'
                                ? 'border-amber-400/30 bg-amber-500/10 text-amber-200'
                                : 'border-slate-600/40 bg-slate-800/40 text-slate-300'
                        }`}
                      >
                        {hit.node.status}
                      </span>
                      {typeof hit.node.importance === 'number' && (
                        <span>imp {Math.round(hit.node.importance * 100)}%</span>
                      )}
                      {hit.node.expiresAt && (
                        <span className="text-amber-300/90">
                          exp {hit.node.expiresAt.slice(0, 10)}
                        </span>
                      )}
                    </div>
                    {hit.scoreBreakdown && (
                      <div className="mt-1.5 flex flex-wrap gap-1 font-mono text-[10px] text-slate-400">
                        {hit.scoreBreakdown.fts > 0 && (
                          <span className="rounded bg-slate-900/80 px-1.5 py-0.5">
                            fts {hit.scoreBreakdown.fts.toFixed(2)}
                          </span>
                        )}
                        {hit.scoreBreakdown.vector > 0 && (
                          <span className="rounded bg-slate-900/80 px-1.5 py-0.5">
                            vec {hit.scoreBreakdown.vector.toFixed(2)}
                          </span>
                        )}
                        {hit.scoreBreakdown.embedding > 0 && (
                          <span className="rounded bg-sky-950/70 px-1.5 py-0.5 text-sky-300">
                            emb {hit.scoreBreakdown.embedding.toFixed(2)}
                          </span>
                        )}
                        {hit.scoreBreakdown.alias > 0 && (
                          <span className="rounded bg-slate-900/80 px-1.5 py-0.5">
                            alias {hit.scoreBreakdown.alias.toFixed(2)}
                          </span>
                        )}
                        {hit.scoreBreakdown.graph > 0 && (
                          <span className="rounded bg-slate-900/80 px-1.5 py-0.5">
                            graph {hit.scoreBreakdown.graph.toFixed(2)}
                          </span>
                        )}
                        <span className="rounded bg-slate-900/80 px-1.5 py-0.5">
                          conf {hit.scoreBreakdown.confidence.toFixed(2)}
                        </span>
                        <span className="rounded bg-slate-900/80 px-1.5 py-0.5">
                          imp {hit.scoreBreakdown.importance.toFixed(2)}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-sky-200/8 pt-2 text-[11px] font-mono text-slate-400">
                    <span>
                      {hit.node.entityType} · {hit.node.privacy}
                      {hit.hopDistance > 0 ? ` · ${hit.hopDistance}-hop` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedNodeId(hit.node.id);
                        setTab('graph');
                      }}
                      className="text-sky-300 hover:underline"
                    >
                      Inspect in Graph
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </GlassSurface>

          {/* Saved Memory Entries CRUD (Synced to Graph) */}
          <GlassSurface className="space-y-4 p-5">
            <SectionHeader title={editingId ? 'Edit Memory Entry' : 'Save New Local Memory'} meta="Synced into Knowledge Graph" />
            <form onSubmit={handleSaveLegacy} className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Memory title"
                  aria-label="Memory title"
                  required
                  className="rounded-xl border border-sky-200/15 bg-slate-950/65 px-3 py-2 text-sm text-slate-100 sm:col-span-2"
                />
                <select
                  value={newCat}
                  onChange={(e) => setNewCat(e.target.value as MemoryCategory)}
                  aria-label="Memory category"
                  className="rounded-xl border border-sky-200/15 bg-slate-950/65 px-3 py-2 text-sm text-slate-100"
                >
                  <option value="short-term">Short-term</option>
                  <option value="long-term">Long-term</option>
                  <option value="project">Project</option>
                  <option value="preference">Preference</option>
                  <option value="important">Important</option>
                </select>
              </div>
              <textarea
                rows={2}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="Store only useful, authorized facts or project context…"
                aria-label="Memory content"
                required
                className="w-full rounded-xl border border-sky-200/15 bg-slate-950/65 px-3 py-2 text-sm text-slate-100"
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    type="text"
                    value={tags}
                    onChange={(e) => setTags(e.target.value)}
                    placeholder="Tags (comma-separated)"
                    className="rounded-xl border border-sky-200/15 bg-slate-950/65 px-3 py-1.5 text-xs text-slate-100"
                  />
                  <label className="flex items-center gap-2 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={localOnly}
                      onChange={(e) => setLocalOnly(e.target.checked)}
                      className="accent-sky-400"
                    />
                    Local-only
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-slate-400">
                    Retention
                    <input
                      type="number"
                      min={1}
                      max={3650}
                      value={retentionDays}
                      onChange={(e) => setRetentionDays(Number(e.target.value))}
                      className="w-16 rounded border border-slate-700 bg-slate-950/75 px-2 py-1 font-mono text-xs text-slate-100 tabular-nums"
                    />
                    d
                  </label>
                </div>
                <div className="flex gap-2">
                  {editingId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(null);
                        setTitle('');
                        setContent('');
                      }}
                      className="rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-300"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="submit"
                    className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {editingId ? 'Update Memory' : 'Save Memory'}
                  </button>
                </div>
              </div>
            </form>

            <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-950/60 p-1">
              {CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategory(c.id)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    category === c.id ? 'bg-sky-500 text-slate-950' : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {filteredLegacy.map((item) => (
                <article
                  key={item.id}
                  className="flex flex-col justify-between rounded-xl border border-sky-200/10 bg-slate-950/40 p-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-100">{item.title}</h3>
                      <div className="flex items-center gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => handleEditLegacy(item)}
                          className="text-sky-300 hover:underline"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteLegacy(item.id)}
                          aria-label={`Delete memory ${item.title}`}
                          className="text-slate-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{item.content}</p>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-sky-200/8 pt-2 text-[11px] text-slate-400">
                    <span className="capitalize">{item.category}</span>
                    <span>·</span>
                    <span>{item.localOnly ? 'Local-only' : 'Cloud-eligible'}</span>
                    <span>·</span>
                    <span className="tabular-nums">{item.retentionDays}d</span>
                  </div>
                </article>
              ))}
            </div>
          </GlassSurface>
        </div>
      )}

      {/* TAB 3: Contradictions & Review */}
      {tab === 'contradictions' && (
        <GlassSurface className="space-y-4 p-5">
          <SectionHeader
            title="Contradiction Review"
            meta={`${openContradictionsCount} open · ${contradictions.length} total`}
          />
          {contradictions.length === 0 ? (
            <p className="text-sm text-slate-400">
              No conflicting facts detected. When a newer statement conflicts with an existing fact, Jarvis records both values here for review without silently overwriting history.
            </p>
          ) : (
            <div className="space-y-3">
              {contradictions.map((c) => (
                <article
                  key={c.id}
                  className="space-y-3 rounded-xl border border-amber-400/20 bg-amber-950/10 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-100">{c.subjectName}</h3>
                      <p className="mt-0.5 text-xs text-slate-400">{c.reason}</p>
                    </div>
                    <span className="font-mono text-[11px] text-amber-200">{c.status}</span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 text-xs">
                    <div className="rounded-lg border border-sky-200/10 bg-slate-950/55 p-3">
                      <div className="font-mono text-[10px] uppercase text-slate-400">Existing value</div>
                      <p className="mt-1 text-slate-200">{c.existingValue}</p>
                    </div>
                    <div className="rounded-lg border border-amber-400/25 bg-slate-950/55 p-3">
                      <div className="font-mono text-[10px] uppercase text-amber-300">Proposed value</div>
                      <p className="mt-1 text-slate-100">{c.proposedValue}</p>
                    </div>
                  </div>
                  {c.status === 'open' && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void handleResolveContradiction(c.id, 'kept-existing')}
                        className="rounded-lg border border-slate-600 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                      >
                        Keep existing
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResolveContradiction(c.id, 'accepted-new')}
                        className="rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                      >
                        Accept new (archive old)
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResolveContradiction(c.id, 'preserved-both')}
                        className="rounded-lg border border-amber-400/35 px-3 py-1.5 text-xs text-amber-200 hover:bg-amber-500/12"
                      >
                        Preserve both
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </GlassSurface>
      )}

      {/* TAB 4: Maintenance */}
      {tab === 'maintenance' && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <GlassSurface className="space-y-3 p-5 md:col-span-2">
            <SectionHeader title="Consolidation & Integrity" meta="Local SQLite" />
            <p className="text-xs leading-relaxed text-slate-400">
              Merges duplicate nodes, links orphan facts to projects, promotes inferred preferences only after repeated evidence, and flags expired temporary memories.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleConsolidate()}
                className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Run Consolidation
              </button>
              <button
                type="button"
                onClick={() => void handleIntegrityCheck()}
                className="flex items-center gap-1.5 rounded-xl border border-sky-200/15 bg-slate-900/60 px-4 py-2 text-xs text-slate-200 hover:border-sky-300/40"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Integrity Check
              </button>
              <button
                type="button"
                onClick={() => void handleRebuildFts()}
                className="flex items-center gap-1.5 rounded-xl border border-sky-200/15 bg-slate-900/60 px-4 py-2 text-xs text-slate-200 hover:border-sky-300/40"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Rebuild Search Index
              </button>
              <button
                type="button"
                onClick={() => void handlePruneExpired()}
                disabled={pruningExpired}
                className="flex items-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {pruningExpired ? 'Pruning…' : 'Prune Expired'}
              </button>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-1 font-mono text-[11px] text-slate-400">
              <span>Expired nodes: {overview?.expiredNodes ?? 0}</span>
              <span>Dense embeddings: {overview?.embeddingsCount ?? 0}</span>
              <span>Audit events: {overview?.auditEventsCount ?? auditEntries.length}</span>
              {overview?.lastConsolidationAt && (
                <span>
                  Last consolidation: {new Date(overview.lastConsolidationAt).toLocaleString('pt-PT')}
                </span>
              )}
            </div>
          </GlassSurface>

          <GlassSurface className="space-y-3 p-5">
            <SectionHeader title="Async Memory Extraction" meta={`${extractJobs.length} recent job(s)`} />
            <form onSubmit={handleAsyncExtract} className="flex gap-2">
              <input
                type="text"
                value={asyncExtractText}
                onChange={(e) => setAsyncExtractText(e.target.value)}
                placeholder="Remember that I prefer concise TypeScript examples…"
                aria-label="Async extract memory text"
                className="min-w-0 flex-1 rounded-xl border border-sky-200/15 bg-slate-950/65 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
              />
              <button
                type="submit"
                disabled={!asyncExtractText.trim()}
                className="rounded-xl bg-sky-500/90 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
              >
                Queue
              </button>
            </form>
            {extractJobs.length === 0 ? (
              <p className="text-xs text-slate-400">No background extraction jobs recorded yet.</p>
            ) : (
              <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                {extractJobs.slice(0, 10).map((job) => (
                  <div
                    key={job.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-sky-200/10 bg-slate-950/45 px-3 py-2 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 font-mono">
                        <span className="truncate text-slate-200">{job.sourceRef}</span>
                        <span
                          className={
                            job.status === 'completed'
                              ? 'text-emerald-300'
                              : job.status === 'failed'
                                ? 'text-rose-300'
                                : job.status === 'cancelled'
                                  ? 'text-amber-300'
                                  : 'text-sky-300'
                          }
                        >
                          {job.status}
                        </span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                        {job.savedNodeIds.length} saved · {job.linkedEdges} edge(s)
                        {job.skippedReason ? ` · ${job.skippedReason}` : ''}
                      </div>
                    </div>
                    {(job.status === 'queued' || job.status === 'running') && (
                      <button
                        type="button"
                        onClick={() => void handleCancelExtractJob(job.id)}
                        className="rounded border border-amber-400/35 px-2 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/15"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </GlassSurface>

          <GlassSurface className="space-y-3 p-5">
            <div className="flex items-center justify-between gap-2">
              <SectionHeader title="Memory Access Audit" meta={`${auditEntries.length} recent`} />
              <button
                type="button"
                onClick={() => void loadMaintenanceExtras()}
                className="rounded-lg border border-sky-200/15 px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-300/40"
              >
                Refresh
              </button>
            </div>
            {auditEntries.length === 0 ? (
              <p className="text-xs text-slate-400">No memory access audit events recorded yet.</p>
            ) : (
              <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                {auditEntries.slice(0, 20).map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-lg border border-sky-200/10 bg-slate-950/45 px-3 py-1.5 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-slate-300">
                      <span className="truncate font-semibold text-sky-200">{entry.action}</span>
                      <span className="shrink-0 text-slate-500">
                        {new Date(entry.timestamp).toLocaleTimeString('pt-PT')}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-slate-400">
                      {entry.actor} — {entry.detail}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </GlassSurface>

          <GlassSurface className="space-y-3 p-5 md:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SectionHeader title="SQLite Backups & Restore" meta={`${backups.length} snapshot(s)`} />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadBackups()}
                  className="rounded-xl border border-sky-200/15 px-3 py-1.5 text-xs text-slate-300 hover:border-sky-300/40"
                >
                  Refresh List
                </button>
                <button
                  type="button"
                  onClick={() => void handleCreateBackup()}
                  disabled={creatingBackup}
                  className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                >
                  <ArchiveRestore className="h-3.5 w-3.5" />
                  {creatingBackup ? 'Creating…' : 'Create Backup Snapshot'}
                </button>
              </div>
            </div>
            {backups.length === 0 ? (
              <p className="text-xs text-slate-400">
                No SQLite memory snapshots found yet. Create one to enable point-in-time recovery.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                {backups.map((b) => (
                  <div
                    key={b.filename}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200/10 bg-slate-950/45 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[11px] text-slate-100">{b.filename}</div>
                      <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                        {new Date(b.createdAt).toLocaleString('pt-PT')} · {(b.sizeBytes / 1024).toFixed(1)} KB
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setRestoreTarget(b.filename);
                        setRestoreConfirmText('');
                      }}
                      className="rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-200 hover:bg-amber-500/20"
                    >
                      Restore…
                    </button>
                  </div>
                ))}
              </div>
            )}
            {restoreTarget && (
              <div className="space-y-2 rounded-xl border border-amber-400/35 bg-amber-950/20 p-3.5 text-xs">
                <p className="text-amber-100">
                  Restore memory database from <span className="font-mono">{restoreTarget}</span>? A safety snapshot will be created automatically before restoring.
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={restoreConfirmText}
                    onChange={(e) => setRestoreConfirmText(e.target.value)}
                    placeholder="Type RESTORE_MEMORY_BACKUP"
                    aria-label="Backup restore confirmation phrase"
                    className="min-w-[220px] flex-1 rounded-lg border border-amber-400/40 bg-slate-950/80 px-3 py-1.5 font-mono text-xs text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => void handleRestoreBackup()}
                    disabled={restoreConfirmText.trim() !== 'RESTORE_MEMORY_BACKUP'}
                    className="rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-slate-950 disabled:opacity-45"
                  >
                    Confirm Restore
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRestoreTarget(null);
                      setRestoreConfirmText('');
                    }}
                    className="rounded-lg border border-slate-600 px-3 py-1.5 text-xs text-slate-200"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </GlassSurface>

          <GlassSurface className="space-y-3 p-5">
            <SectionHeader title="Merge Duplicate Nodes" meta="Preserves edges" />
            <div className="space-y-2">
              <select
                value={mergeKeepId}
                onChange={(e) => setMergeKeepId(e.target.value)}
                aria-label="Node to keep"
                className="w-full rounded-xl border border-sky-200/15 bg-slate-950/70 px-3 py-2 text-xs text-slate-200"
              >
                <option value="">Keep node…</option>
                {(graph?.nodes ?? []).map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name} ({n.entityType})
                  </option>
                ))}
              </select>
              <select
                value={mergeDropId}
                onChange={(e) => setMergeDropId(e.target.value)}
                aria-label="Node to merge into kept node"
                className="w-full rounded-xl border border-sky-200/15 bg-slate-950/70 px-3 py-2 text-xs text-slate-200"
              >
                <option value="">Merge duplicate…</option>
                {(graph?.nodes ?? [])
                  .filter((n) => n.id !== mergeKeepId)
                  .map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name} ({n.entityType})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                onClick={() => void handleMergeNodes()}
                disabled={!mergeKeepId || !mergeDropId}
                className="flex items-center gap-1.5 rounded-xl border border-sky-400/35 px-4 py-2 text-xs text-sky-200 hover:bg-sky-500/15 disabled:opacity-45"
              >
                <Layers className="h-3.5 w-3.5" />
                Merge Nodes
              </button>
            </div>
          </GlassSurface>

          <GlassSurface className="space-y-3 p-5">
            <SectionHeader title="Delete Project Memory" meta="Scoped cleanup" />
            <div className="flex gap-2">
              <select
                value={deleteProjectKey}
                onChange={(e) => setDeleteProjectKey(e.target.value)}
                aria-label="Project to delete"
                className="min-w-0 flex-1 rounded-xl border border-sky-200/15 bg-slate-950/70 px-3 py-2 text-xs text-slate-200"
              >
                <option value="">Select project…</option>
                {(overview?.projects ?? []).map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleDeleteProject()}
                disabled={!deleteProjectKey}
                className="rounded-xl border border-amber-400/35 px-4 py-2 text-xs text-amber-200 hover:bg-amber-500/12 disabled:opacity-45"
              >
                Delete Project
              </button>
            </div>
          </GlassSurface>

          <GlassSurface as="div" tone="rose" className="space-y-3 p-5">
            <SectionHeader title="Clear All Knowledge Graph" meta="Irreversible" />
            <p className="text-xs text-rose-200/90">
              Permanently deletes all graph nodes, relationships, and contradiction records from the local SQLite database. Requires explicit confirmation.
            </p>
            {!clearModalOpen ? (
              <button
                type="button"
                onClick={() => setClearModalOpen(true)}
                className="rounded-xl border border-rose-400/45 bg-rose-500/20 px-4 py-2 text-xs font-semibold text-rose-100 hover:bg-rose-500/30"
              >
                Clear All Memory…
              </button>
            ) : (
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs text-rose-200">
                  <input
                    type="checkbox"
                    checked={clearIncludeResearch}
                    onChange={(e) => setClearIncludeResearch(e.target.checked)}
                    className="accent-rose-400"
                  />
                  Also delete stored research sources and reports
                </label>
                <input
                  type="text"
                  value={clearConfirmText}
                  onChange={(e) => setClearConfirmText(e.target.value)}
                  placeholder="Type DELETE_ALL_MEMORY"
                  aria-label="Confirmation phrase"
                  className="w-full rounded-xl border border-rose-400/40 bg-slate-950/80 px-3 py-2 font-mono text-xs text-slate-100"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void handleClearAll()}
                    disabled={clearConfirmText.trim() !== 'DELETE_ALL_MEMORY'}
                    className="rounded-xl bg-rose-500 px-4 py-2 text-xs font-semibold text-white disabled:opacity-45"
                  >
                    Confirm Clear
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setClearModalOpen(false);
                      setClearConfirmText('');
                      setClearIncludeResearch(false);
                    }}
                    className="rounded-xl border border-slate-600 px-3 py-2 text-xs text-slate-200"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </GlassSurface>
        </div>
      )}
    </div>
  );
}
