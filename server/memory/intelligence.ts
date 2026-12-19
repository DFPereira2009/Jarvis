import crypto from 'node:crypto';
import { detectSensitiveData } from '../../src/shared/core';
import type {
  EpistemicStatus,
  GraphEntityType,
  GraphMemoryKind,
  GraphNode,
  MemoryContradiction,
  RelationshipType,
} from '../../src/shared/types';
import { deriveProjectKey } from './db';
import { KnowledgeGraphStore, rowToContradiction } from './graph';

export interface ExtractionResult {
  savedNodes: GraphNode[];
  linkedEdges: number;
  contradictions: MemoryContradiction[];
  skippedReason: string | null;
}

export interface ConsolidationReport {
  ranAt: string;
  duplicatesMerged: number;
  orphansLinked: number;
  preferencesPromoted: number;
  outdatedFlagged: number;
  contradictionsFound: number;
}

const TEMPORARY_MARKERS = /\b(hoje|agora|temporariamente|neste momento|today|right now|temporarily|for a second|teste|testando)\b/i;
const PREFERENCE_MARKERS = /\b(prefiro|gosto de|prefer|always use|usa sempre|em português|in portuguese|quero respostas|keep answers)\b/i;
const DECISION_MARKERS = /\b(decidimos|decidi|escolhemos|escolhi|we decided|i chose|architecture|arquitetura|vamos usar|usamos)\b/i;
const PROCEDURE_MARKERS = /\b(como iniciar|how to|passos:|steps:|prerequisites|pré-requisitos|para configurar|troubleshooting|resolver o erro)\b/i;
const EXPLICIT_REMEMBER = /\b(lembra-te|lembrar|guarda isto|guardar mem[oó]ria|remember this|remember that|save this to memory|add this to the project)\b/i;
const FORGET_MARKER = /\b(esquece|esquecer|apaga essa mem[oó]ria|forget this|forget about)\b/i;

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeTokenSimilarity(a: string, b: string): number {
  const tokensA = new Set(normalizeText(a).split(' ').filter((t) => t.length > 2));
  const tokensB = new Set(normalizeText(b).split(' ').filter((t) => t.length > 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap += 1;
  }
  return overlap / Math.min(tokensA.size, tokensB.size);
}

export function isForgetRequest(text: string): boolean {
  return FORGET_MARKER.test(text);
}

export function isExplicitRememberRequest(text: string): boolean {
  return EXPLICIT_REMEMBER.test(text);
}

function recordContradiction(
  graph: KnowledgeGraphStore,
  existing: GraphNode,
  proposedValue: string,
  proposedNodeId: string | null,
  reason: string
): MemoryContradiction {
  const now = new Date().toISOString();
  const id = `ctr-${crypto.randomUUID().slice(0, 8)}`;
  graph.memoryDb.db
    .prepare(
      `INSERT INTO memory_contradictions (
        id, existing_node_id, existing_value, proposed_node_id, proposed_value,
        subject_name, reason, status, detected_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, NULL)`
    )
    .run(id, existing.id, existing.description, proposedNodeId, proposedValue, existing.name, reason, now);
  const row = graph.memoryDb.db.prepare('SELECT * FROM memory_contradictions WHERE id = ?').get(id);
  return rowToContradiction(row!);
}

/**
 * Extracts structured, provenance-tracked graph memories from conversation turns or explicit requests.
 * Never promotes inferred data to confirmed fact, and blocks sensitive data without explicit user request.
 */
export function extractAndStoreMemory(
  graph: KnowledgeGraphStore,
  input: {
    text: string;
    sourceRef: string;
    explicitUserRequest?: boolean;
    allowSensitive?: boolean;
    projectKey?: string | null;
    forceKind?: GraphMemoryKind;
  }
): ExtractionResult {
  const raw = input.text.trim();
  if (raw.length < 10) {
    return { savedNodes: [], linkedEdges: 0, contradictions: [], skippedReason: 'Text too short to remember.' };
  }

  const sensitive = detectSensitiveData(raw);
  if (sensitive.length > 0 && !input.allowSensitive) {
    return {
      savedNodes: [],
      linkedEdges: 0,
      contradictions: [],
      skippedReason: `Blocked automatic storage because sensitive data was detected (${sensitive.join(', ')}). Explicit permission is required.`,
    };
  }

  const explicit = Boolean(input.explicitUserRequest || EXPLICIT_REMEMBER.test(raw));
  const isTemp = TEMPORARY_MARKERS.test(raw) && !explicit;
  const isPref = PREFERENCE_MARKERS.test(raw);
  const isDecision = DECISION_MARKERS.test(raw);
  const isProcedure = PROCEDURE_MARKERS.test(raw);

  // Don't blindly store ordinary transient questions/chatter
  if (!explicit && !isPref && !isDecision && !isProcedure) {
    return {
      savedNodes: [],
      linkedEdges: 0,
      contradictions: [],
      skippedReason: 'No persistent preference, decision, procedure, or explicit remember request detected.',
    };
  }

  const projectKey = input.projectKey ?? deriveProjectKey(raw);
  const kind: GraphMemoryKind =
    input.forceKind ??
    (isTemp
      ? 'working'
      : isPref
        ? 'preference'
        : isProcedure
          ? 'procedural'
          : isDecision && projectKey
            ? 'project'
            : 'episodic');

  const entityType: GraphEntityType =
    kind === 'preference'
      ? 'preference'
      : kind === 'procedural'
        ? 'procedure'
        : kind === 'project'
          ? 'fact'
          : 'event';

  // Inferred items are never silently promoted to confirmed fact
  const status: EpistemicStatus = isTemp
    ? 'temporary'
    : explicit
      ? 'confirmed'
      : 'inferred';

  const confidence = explicit ? 0.92 : isDecision ? 0.72 : 0.62;
  const cleanTitle = raw
    .replace(/^(lembra-te de|lembra-te que|guarda isto:|remember this:|remember that|save this:)\s*/i, '')
    .slice(0, 68)
    .trim();

  const savedNodes: GraphNode[] = [];
  const contradictions: MemoryContradiction[] = [];
  let linkedEdges = 0;

  // Duplicate & contradiction check against existing current nodes
  const existingCandidates = graph.listNodes({
    projectKey: projectKey ?? undefined,
    includeOutdated: false,
    limit: 120,
  });

  // Check explicit "model/gpu/computer changed" temporal contradiction pattern
  const gpuMatch = raw.match(/\b(rtx\s*\d{4}|rx\s*\d{4}|gtx\s*\d{4})\b/i);
  if (gpuMatch) {
    const mentionedGpu = gpuMatch[1].toUpperCase().replace(/\s+/g, ' ');
    const gpuNode = graph.listNodes({ entityType: 'device', includeOutdated: false }).find((n) =>
      /\b(rtx|rx|gtx)\b/i.test(n.name)
    );
    if (gpuNode && !gpuNode.name.toUpperCase().includes(mentionedGpu)) {
      const candidate = graph.createNode({
        entityType: 'device',
        memoryKind: 'semantic',
        name: mentionedGpu,
        description: raw,
        projectKey: 'jarvis-core',
        status: explicit ? 'confirmed' : 'uncertain',
        privacy: 'personal',
        confidence,
        sources: [input.sourceRef],
        tags: ['gpu', 'hardware', 'change'],
        supersedesId: gpuNode.id,
      });
      savedNodes.push(candidate);
      const ctr = recordContradiction(
        graph,
        gpuNode,
        raw,
        candidate.id,
        `Detected differing GPU hardware (${gpuNode.name} vs ${mentionedGpu}). History preserved for review.`
      );
      contradictions.push(ctr);
      if (graph.createEdge({ sourceId: candidate.id, targetId: gpuNode.id, type: 'CONTRADICTS', sourceRef: input.sourceRef })) {
        linkedEdges += 1;
      }
      return { savedNodes, linkedEdges, contradictions, skippedReason: null };
    }
  }

  for (const existing of existingCandidates) {
    const sim = computeTokenSimilarity(cleanTitle, `${existing.name} ${existing.description}`);
    if (sim >= 0.85 && existing.memoryKind === kind) {
      // Reinforce existing evidence instead of creating duplicate noise
      const now = new Date().toISOString();
      const mergedSources = [...new Set([...existing.sources, input.sourceRef])];
      graph.memoryDb.db
        .prepare('UPDATE memory_nodes SET evidence_count = ?, sources_json = ?, confidence = ?, updated_at = ? WHERE id = ?')
        .run(
          existing.evidenceCount + 1,
          JSON.stringify(mergedSources),
          Math.min(1, existing.confidence + 0.05),
          now,
          existing.id
        );
      return {
        savedNodes: [graph.getNode(existing.id)!],
        linkedEdges: 0,
        contradictions: [],
        skippedReason: 'Reinforced existing matching memory node instead of duplicating.',
      };
    }
  }

  const node = graph.createNode({
    entityType,
    memoryKind: kind,
    name: cleanTitle || raw.slice(0, 60),
    description: raw,
    projectKey,
    status,
    privacy: projectKey ? 'project' : 'personal',
    confidence,
    sources: [input.sourceRef],
    tags: [kind, ...(projectKey ? [projectKey] : []), ...(isPref ? ['preference'] : [])],
    freshnessDays: isTemp ? 1 : null,
  });
  savedNodes.push(node);

  // Connect to relevant anchor entity in the knowledge graph
  const anchorId =
    projectKey === 'ender-3-v3-ke'
      ? 'node-project-printer'
      : projectKey === 'jarvis-android'
        ? 'node-project-android'
        : projectKey === 'jarvis-core'
          ? 'node-project-jarvis'
          : 'node-user';

  if (graph.getNode(anchorId)) {
    const rel: RelationshipType = kind === 'preference' ? 'PREFERS' : kind === 'procedural' ? 'DESCRIBES' : 'BELONGS_TO';
    if (graph.createEdge({ sourceId: node.id, targetId: anchorId, type: rel, confidence, sourceRef: input.sourceRef })) {
      linkedEdges += 1;
    }
  }

  // Link to known tech/device entities mentioned in text
  const mentions: Array<{ regex: RegExp; nodeId: string }> = [
    { regex: /\bollama\b/i, nodeId: 'node-ollama' },
    { regex: /\brtx\s*3060\b/i, nodeId: 'node-gpu' },
    { regex: /\bandroid\b/i, nodeId: 'node-project-android' },
    { regex: /\bender|creality|orcaslicer\b/i, nodeId: 'node-project-printer' },
  ];
  for (const m of mentions) {
    if (m.regex.test(raw) && graph.getNode(m.nodeId) && m.nodeId !== anchorId) {
      if (graph.createEdge({ sourceId: node.id, targetId: m.nodeId, type: 'RELATED_TO', confidence: 0.78, sourceRef: input.sourceRef })) {
        linkedEdges += 1;
      }
    }
  }

  return { savedNodes, linkedEdges, contradictions, skippedReason: null };
}

/**
 * Resolves a detected contradiction while preserving historical provenance.
 */
export function resolveContradiction(
  graph: KnowledgeGraphStore,
  contradictionId: string,
  resolution: 'kept-existing' | 'accepted-new' | 'preserved-both'
): MemoryContradiction | null {
  const row = graph.memoryDb.db
    .prepare('SELECT * FROM memory_contradictions WHERE id = ?')
    .get(contradictionId);
  if (!row) return null;
  const ctr = rowToContradiction(row);
  const now = new Date().toISOString();

  graph.memoryDb.transaction(() => {
    if (resolution === 'accepted-new' && ctr.proposedNodeId) {
      graph.updateNode(ctr.existingNodeId, {
        status: 'outdated',
        isCurrent: false,
        validTo: now,
      });
      graph.updateNode(ctr.proposedNodeId, {
        status: 'confirmed',
        isCurrent: true,
        confidence: 0.95,
      });
      graph.createEdge({
        sourceId: ctr.proposedNodeId,
        targetId: ctr.existingNodeId,
        type: 'SUPERSEDES',
        confidence: 0.95,
        sourceRef: `contradiction:${ctr.id}`,
      });
    } else if (resolution === 'kept-existing' && ctr.proposedNodeId) {
      graph.updateNode(ctr.proposedNodeId, {
        status: 'outdated',
        isCurrent: false,
        validTo: now,
      });
    }
    graph.memoryDb.db
      .prepare('UPDATE memory_contradictions SET status = ?, resolved_at = ? WHERE id = ?')
      .run(resolution, now, contradictionId);
  });

  const updated = graph.memoryDb.db
    .prepare('SELECT * FROM memory_contradictions WHERE id = ?')
    .get(contradictionId);
  return updated ? rowToContradiction(updated) : null;
}

/**
 * Consolidation pass: merges near-duplicate nodes, promotes high-evidence inferred preferences,
 * links isolated nodes to matching project/user anchors, and marks expired temporary/stale records.
 */
export function runMemoryConsolidation(graph: KnowledgeGraphStore): ConsolidationReport {
  const nodes = graph.listNodes({ includeOutdated: false, limit: 1000 });
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  let duplicatesMerged = 0;
  let orphansLinked = 0;
  let preferencesPromoted = 0;
  let outdatedFlagged = 0;
  let contradictionsFound = 0;

  // 1. Flag expired temporary / freshness-bounded memories
  for (const node of nodes) {
    if (node.freshnessDays && node.freshnessDays > 0) {
      const ageDays = (now - new Date(node.updatedAt).getTime()) / (1000 * 60 * 60 * 24);
      if (ageDays > node.freshnessDays && node.isCurrent) {
        graph.updateNode(node.id, { status: 'outdated', isCurrent: false, validTo: nowIso });
        outdatedFlagged += 1;
      }
    }
    // 2. Promote inferred preferences only after >=3 independent evidence hits
    if (
      node.memoryKind === 'preference' &&
      node.status === 'inferred' &&
      node.evidenceCount >= 3
    ) {
      graph.updateNode(node.id, { status: 'confirmed', confidence: Math.max(0.88, node.confidence) });
      preferencesPromoted += 1;
    }
  }

  // 3. Merge exact/near-duplicate non-core nodes inside same project & memory kind
  const active = graph.listNodes({ includeOutdated: false, limit: 1000 });
  const removed = new Set<string>();
  for (let i = 0; i < active.length; i += 1) {
    const a = active[i];
    if (removed.has(a.id) || a.entityType === 'user' || a.entityType === 'project') continue;
    for (let j = i + 1; j < active.length; j += 1) {
      const b = active[j];
      if (removed.has(b.id) || b.entityType === 'user' || b.entityType === 'project') continue;
      if (a.memoryKind !== b.memoryKind || a.projectKey !== b.projectKey) continue;
      const sim = computeTokenSimilarity(a.name, b.name);
      if (sim >= 0.92 && normalizeText(a.name) === normalizeText(b.name)) {
        graph.mergeNodes(a.id, b.id);
        removed.add(b.id);
        duplicatesMerged += 1;
      }
    }
  }

  // 4. Link orphan nodes to matching project or user root
  const refreshed = graph.listNodes({ includeOutdated: false, limit: 1000 });
  for (const node of refreshed) {
    if (node.id === 'node-user') continue;
    const edges = graph.listEdgesForNode(node.id);
    if (edges.length === 0) {
      const anchor =
        node.projectKey === 'ender-3-v3-ke'
          ? 'node-project-printer'
          : node.projectKey === 'jarvis-android'
            ? 'node-project-android'
            : node.projectKey === 'jarvis-core'
              ? 'node-project-jarvis'
              : 'node-user';
      if (graph.getNode(anchor)) {
        graph.createEdge({
          sourceId: node.id,
          targetId: anchor,
          type: 'RELATED_TO',
          confidence: 0.55,
          sourceRef: 'consolidation',
        });
        orphansLinked += 1;
      }
    }
  }

  contradictionsFound = graph.listContradictions().filter((c) => c.status === 'open').length;
  graph.memoryDb.setMeta('last_consolidation_at', nowIso);

  return {
    ranAt: nowIso,
    duplicatesMerged,
    orphansLinked,
    preferencesPromoted,
    outdatedFlagged,
    contradictionsFound,
  };
}
