import crypto from 'node:crypto';
import { detectSensitiveData } from '../../src/shared/core';
import type {
  EpistemicStatus,
  GraphEntityType,
  GraphMemoryKind,
  GraphNode,
  MemoryContradiction,
  MemoryExtractionJobStatus,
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
const GOAL_MARKERS = /\b(meu objetivo|minha meta|plano de|planeio|my goal|i plan to|roadmap|milestone|objetivo é)\b/i;
const EVENT_MARKERS = /\b(aconteceu|atualiz[aá]mos|conclu[ií]|migr[aá]mos|deployed|upgraded|completed|released|lan[cç]ado)\b/i;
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
  const isGoal = GOAL_MARKERS.test(raw);
  const isEvent = EVENT_MARKERS.test(raw);

  // Don't blindly store ordinary transient questions/chatter
  if (!explicit && !isPref && !isDecision && !isProcedure && !isGoal && !isEvent) {
    return {
      savedNodes: [],
      linkedEdges: 0,
      contradictions: [],
      skippedReason: 'No persistent preference, decision, goal, event, procedure, or explicit remember request detected.',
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
          : isGoal || (isDecision && projectKey)
            ? 'project'
            : isEvent
              ? 'episodic'
              : 'semantic');

  const entityType: GraphEntityType =
    kind === 'preference'
      ? 'preference'
      : kind === 'procedural'
        ? 'procedure'
        : isGoal
          ? 'task'
          : kind === 'project'
            ? 'fact'
            : 'event';

  // Inferred items are never silently promoted to confirmed fact
  const status: EpistemicStatus = isTemp
    ? 'temporary'
    : explicit
      ? 'confirmed'
      : 'inferred';

  const confidence = explicit ? 0.92 : isDecision ? 0.72 : isGoal ? 0.7 : isEvent ? 0.68 : 0.62;
  const importance = isTemp
    ? 0.35
    : explicit
      ? 0.9
      : isPref || isDecision
        ? 0.8
        : isGoal || isProcedure
          ? 0.74
          : 0.62;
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

  // Check structured temporal contradiction patterns (GPU, RAM, LLM model, language, printer IP)
  const gpuMatch = raw.match(/\b(rtx\s*\d{4}|rx\s*\d{4}|gtx\s*\d{4})\b/i);
  if (gpuMatch) {
    const mentionedGpu = gpuMatch[1].toUpperCase().replace(/\s+/g, ' ');
    const gpuNode = graph.listNodes({ entityType: 'device', includeOutdated: false }).find((n) =>
      /\b(rtx|rx|gtx)\b/i.test(n.name)
    );
    if (gpuNode && !`${gpuNode.name} ${gpuNode.aliases.join(' ')}`.toUpperCase().includes(mentionedGpu)) {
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

  const ramMatch = raw.match(/\b(\d{1,3})\s*gb\s*(?:de\s*)?ram\b/i);
  if (ramMatch) {
    const mentionedRam = Number(ramMatch[1]);
    const pcNode = graph.getNode('node-pc') ?? graph.listNodes({ entityType: 'device', includeOutdated: false }).find((n) => /ram/i.test(n.description));
    if (pcNode && mentionedRam >= 4 && mentionedRam <= 512) {
      const existingRam = pcNode.properties.ramGb
        ? Number(pcNode.properties.ramGb)
        : Number((pcNode.description.match(/\b(\d{1,3})\s*gb\s*ram\b/i) ?? [])[1] ?? 0);
      if (existingRam > 0 && existingRam !== mentionedRam) {
        const candidate = graph.createNode({
          entityType: 'fact',
          memoryKind: 'semantic',
          name: `RAM Update (${mentionedRam} GB)`,
          description: raw,
          projectKey: 'jarvis-core',
          properties: { ramGb: mentionedRam },
          status: explicit ? 'confirmed' : 'uncertain',
          privacy: 'personal',
          confidence,
          sources: [input.sourceRef],
          tags: ['ram', 'hardware', 'change'],
          supersedesId: pcNode.id,
        });
        savedNodes.push(candidate);
        const ctr = recordContradiction(
          graph,
          pcNode,
          raw,
          candidate.id,
          `Detected differing workstation RAM (${existingRam} GB vs ${mentionedRam} GB).`
        );
        contradictions.push(ctr);
        if (graph.createEdge({ sourceId: candidate.id, targetId: pcNode.id, type: 'CONTRADICTS', sourceRef: input.sourceRef })) {
          linkedEdges += 1;
        }
        return { savedNodes, linkedEdges, contradictions, skippedReason: null };
      }
    }
  }

  const llmMatch = raw.match(/\b((?:qwen|llama|deepseek|mistral|gemma|phi)[a-z0-9._:-]*)\b/i);
  if (llmMatch && (isDecision || explicit) && /\b(model|modelo|ollama|usar|use|escolhi|chose)\b/i.test(raw)) {
    const mentionedModel = llmMatch[1].toLowerCase();
    const ollamaNode = graph.findNodeByName('Ollama') ?? graph.getNode('node-ollama');
    const existingModel = String(ollamaNode?.properties.activeModel ?? '').toLowerCase();
    if (ollamaNode && existingModel && !existingModel.includes(mentionedModel) && !mentionedModel.includes(existingModel.split(':')[0])) {
      const candidate = graph.createNode({
        entityType: 'technology',
        memoryKind: 'project',
        name: `Model Choice (${llmMatch[1]})`,
        description: raw,
        projectKey: projectKey ?? 'jarvis-core',
        properties: { activeModel: llmMatch[1] },
        status: explicit ? 'confirmed' : 'uncertain',
        privacy: 'project',
        confidence,
        sources: [input.sourceRef],
        tags: ['ollama', 'model', 'change'],
        supersedesId: ollamaNode.id,
      });
      savedNodes.push(candidate);
      const ctr = recordContradiction(
        graph,
        ollamaNode,
        raw,
        candidate.id,
        `Detected differing local LLM model preference (${existingModel} vs ${llmMatch[1]}).`
      );
      contradictions.push(ctr);
      if (graph.createEdge({ sourceId: candidate.id, targetId: ollamaNode.id, type: 'CONTRADICTS', sourceRef: input.sourceRef })) {
        linkedEdges += 1;
      }
      return { savedNodes, linkedEdges, contradictions, skippedReason: null };
    }
  }

  const langMatch = raw.match(/\b(pt-pt|pt-br|en-gb|en-us|portugu[eê]s de portugal|portugu[eê]s do brasil|ingl[eê]s|english)\b/i);
  if (langMatch && (isPref || explicit)) {
    const normLang = /pt-br|brasil/i.test(langMatch[1])
      ? 'pt-BR'
      : /pt-pt|portugal/i.test(langMatch[1])
        ? 'pt-PT'
        : /en-us/i.test(langMatch[1])
          ? 'en-US'
          : 'en-GB';
    const prefNode = graph.getNode('node-pref-voice');
    const existingLang = String(prefNode?.properties.language ?? '');
    if (prefNode && existingLang && existingLang.toLowerCase() !== normLang.toLowerCase()) {
      const candidate = graph.createNode({
        entityType: 'preference',
        memoryKind: 'preference',
        name: `Language Preference (${normLang})`,
        description: raw,
        projectKey: null,
        properties: { language: normLang },
        status: explicit ? 'confirmed' : 'uncertain',
        privacy: 'personal',
        confidence,
        sources: [input.sourceRef],
        tags: ['language', 'preference', 'change'],
        supersedesId: prefNode.id,
      });
      savedNodes.push(candidate);
      const ctr = recordContradiction(
        graph,
        prefNode,
        raw,
        candidate.id,
        `Detected differing language preference (${existingLang} vs ${normLang}).`
      );
      contradictions.push(ctr);
      if (graph.createEdge({ sourceId: candidate.id, targetId: prefNode.id, type: 'CONTRADICTS', sourceRef: input.sourceRef })) {
        linkedEdges += 1;
      }
      return { savedNodes, linkedEdges, contradictions, skippedReason: null };
    }
  }

  const ipMatch = raw.match(/\b((?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1]))\.\d{1,3}\.\d{1,3})\b/);
  if (ipMatch && /(ender|creality|klipper|moonraker|octoprint|printer|impressora)/i.test(raw)) {
    const mentionedIp = ipMatch[1];
    const printerNode =
      graph
        .listNodes({ entityType: 'device', projectKey: '3d-printers', includeOutdated: false })
        .find((n) => Boolean(n.properties.host)) ??
      graph
        .listNodes({ entityType: 'device', projectKey: 'ender-3-v3-ke', includeOutdated: false })
        .find((n) => Boolean(n.properties.host));
    if (printerNode && String(printerNode.properties.host) !== mentionedIp) {
      const candidate = graph.createNode({
        entityType: 'device',
        memoryKind: 'project',
        name: `${printerNode.name} (${mentionedIp})`,
        description: raw,
        projectKey: printerNode.projectKey ?? '3d-printers',
        properties: { host: mentionedIp },
        status: explicit ? 'confirmed' : 'uncertain',
        privacy: 'project',
        confidence,
        sources: [input.sourceRef],
        tags: ['printer', 'ip', 'change'],
        supersedesId: printerNode.id,
      });
      savedNodes.push(candidate);
      const ctr = recordContradiction(
        graph,
        printerNode,
        raw,
        candidate.id,
        `Detected differing printer LAN address (${String(printerNode.properties.host)} vs ${mentionedIp}).`
      );
      contradictions.push(ctr);
      if (graph.createEdge({ sourceId: candidate.id, targetId: printerNode.id, type: 'CONTRADICTS', sourceRef: input.sourceRef })) {
        linkedEdges += 1;
      }
      return { savedNodes, linkedEdges, contradictions, skippedReason: null };
    }
  }

  for (const existing of existingCandidates) {
    const sim = computeTokenSimilarity(cleanTitle, `${existing.name} ${existing.aliases.join(' ')} ${existing.description}`);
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
    importance,
    sources: [input.sourceRef],
    tags: [
      kind,
      ...(projectKey ? [projectKey] : []),
      ...(isPref ? ['preference'] : []),
      ...(isDecision ? ['decision'] : []),
      ...(isGoal ? ['goal'] : []),
    ],
    freshnessDays: isTemp ? 1 : null,
  });
  savedNodes.push(node);

  // Connect to relevant anchor entity in the knowledge graph (aligned with deriveProjectKey)
  const anchorId =
    projectKey === '3d-printers' || projectKey === 'ender-3-v3-ke'
      ? 'node-project-printer'
      : projectKey === 'jarvis-android'
        ? 'node-project-android'
        : projectKey === 'jarvis-core'
          ? 'node-project-jarvis'
          : 'node-user';

  if (graph.getNode(anchorId)) {
    const rel: RelationshipType =
      kind === 'preference'
        ? 'PREFERS'
        : kind === 'procedural'
          ? 'DESCRIBES'
          : isDecision
            ? 'DECIDED'
            : isGoal
              ? 'PART_OF'
              : 'BELONGS_TO';
    if (graph.createEdge({ sourceId: node.id, targetId: anchorId, type: rel, confidence, sourceRef: input.sourceRef })) {
      linkedEdges += 1;
    }
  }

  // Record explicit authorship for decisions and user-requested memories
  if ((isDecision || explicit) && anchorId !== 'node-user' && graph.getNode('node-user')) {
    if (graph.createEdge({ sourceId: node.id, targetId: 'node-user', type: 'CREATED_BY', confidence: 0.9, sourceRef: input.sourceRef })) {
      linkedEdges += 1;
    }
  }

  // Link to known tech/device entities mentioned in text
  const mentions: Array<{ regex: RegExp; nodeId: string; rel: RelationshipType }> = [
    { regex: /\bollama\b/i, nodeId: 'node-ollama', rel: 'DEPENDS_ON' },
    { regex: /\brtx\s*3060\b/i, nodeId: 'node-gpu', rel: 'RELATED_TO' },
    { regex: /\bandroid\b/i, nodeId: 'node-project-android', rel: 'PART_OF' },
    { regex: /\bender|creality|orcaslicer|klipper|moonraker|octoprint\b/i, nodeId: 'node-project-printer', rel: 'PART_OF' },
  ];
  for (const m of mentions) {
    if (m.regex.test(raw) && graph.getNode(m.nodeId) && m.nodeId !== anchorId) {
      if (graph.createEdge({ sourceId: node.id, targetId: m.nodeId, type: m.rel, confidence: 0.78, sourceRef: input.sourceRef })) {
        linkedEdges += 1;
      }
    }
  }

  graph.logAccessAudit({
    actor: input.sourceRef,
    action: 'memory_extract',
    nodeId: node.id,
    detail: `Extracted ${kind}/${status} memory "${node.name}" (importance=${importance.toFixed(2)}).`,
  });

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
      // Close temporal validity on prior active CONTRADICTS edges
      for (const edge of graph.listEdgesForNode(ctr.existingNodeId)) {
        if (edge.type === 'CONTRADICTS' && edge.isCurrent && (edge.sourceId === ctr.proposedNodeId || edge.targetId === ctr.proposedNodeId)) {
          graph.updateEdge(edge.id, { isCurrent: false, validTo: now });
        }
      }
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
      graph.createEdge({
        sourceId: ctr.existingNodeId,
        targetId: ctr.proposedNodeId,
        type: 'REPLACED_BY',
        confidence: 0.95,
        sourceRef: `contradiction:${ctr.id}`,
      });
    } else if (resolution === 'kept-existing' && ctr.proposedNodeId) {
      graph.updateNode(ctr.proposedNodeId, {
        status: 'outdated',
        isCurrent: false,
        validTo: now,
      });
      for (const edge of graph.listEdgesForNode(ctr.proposedNodeId)) {
        if (edge.type === 'CONTRADICTS' && edge.isCurrent) {
          graph.updateEdge(edge.id, { isCurrent: false, validTo: now });
        }
      }
    } else if (resolution === 'preserved-both' && ctr.proposedNodeId) {
      for (const edge of graph.listEdgesForNode(ctr.proposedNodeId)) {
        if (edge.type === 'CONTRADICTS' && edge.isCurrent) {
          graph.updateEdge(edge.id, { isCurrent: false, validTo: now });
        }
      }
      graph.createEdge({
        sourceId: ctr.proposedNodeId,
        targetId: ctr.existingNodeId,
        type: 'RELATED_TO',
        confidence: 0.72,
        sourceRef: `contradiction:${ctr.id}:preserved-both`,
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

const PROTECTED_CORE_NODES = new Set([
  'node-user',
  'node-project-jarvis',
  'node-project-android',
  'node-project-printer',
]);

/**
 * Handles natural-language "forget X" requests safely by matching non-core nodes
 * and marking them outdated (preserving auditability) instead of wiping anchors.
 */
export function forgetMatchingMemory(
  graph: KnowledgeGraphStore,
  text: string
): { forgottenNodes: GraphNode[]; skippedReason: string | null } {
  const cleaned = text
    .replace(/^(esquece|esquecer|apaga essa mem[oó]ria|forget this|forget about)\s*/i, '')
    .replace(/[?!.]+$/g, '')
    .trim();
  if (cleaned.length < 3) {
    return { forgottenNodes: [], skippedReason: 'Please specify which memory topic or node to forget.' };
  }

  const direct = graph.findNodeByName(cleaned);
  if (direct && !PROTECTED_CORE_NODES.has(direct.id)) {
    const now = new Date().toISOString();
    const updated = graph.updateNode(direct.id, { status: 'outdated', isCurrent: false, validTo: now });
    return { forgottenNodes: updated ? [updated] : [], skippedReason: null };
  }

  const candidates = graph.listNodes({ includeOutdated: false, limit: 250 });
  const ranked = candidates
    .filter((n) => !PROTECTED_CORE_NODES.has(n.id))
    .map((node) => ({
      node,
      sim: computeTokenSimilarity(cleaned, `${node.name} ${node.aliases.join(' ')} ${node.description}`),
    }))
    .filter((r) => r.sim >= 0.65)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 3);

  if (ranked.length === 0) {
    return { forgottenNodes: [], skippedReason: `No matching active memory found for "${cleaned}".` };
  }

  const now = new Date().toISOString();
  const forgottenNodes: GraphNode[] = [];
  for (const r of ranked) {
    const updated = graph.updateNode(r.node.id, { status: 'outdated', isCurrent: false, validTo: now });
    if (updated) forgottenNodes.push(updated);
  }
  return { forgottenNodes, skippedReason: null };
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
        node.projectKey === '3d-printers' || node.projectKey === 'ender-3-v3-ke'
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

interface QueuedExtractionJob {
  record: MemoryExtractionJobStatus;
  input: {
    text: string;
    sourceRef: string;
    explicitUserRequest?: boolean;
    allowSensitive?: boolean;
    projectKey?: string | null;
    forceKind?: GraphMemoryKind;
  };
  controller: AbortController;
}

/**
 * Bounded, cancellable async extraction queue so memory extraction never blocks
 * agent responses and never spawns unbounded background work.
 */
export class MemoryExtractionQueue {
  private readonly graph: KnowledgeGraphStore;
  private readonly maxConcurrency: number;
  private readonly maxHistory: number;
  private readonly queue: QueuedExtractionJob[] = [];
  private readonly jobs = new Map<string, QueuedExtractionJob>();
  private runningCount = 0;
  private shuttingDown = false;

  constructor(graph: KnowledgeGraphStore, options: { maxConcurrency?: number; maxHistory?: number } = {}) {
    this.graph = graph;
    this.maxConcurrency = Math.max(1, Math.min(2, options.maxConcurrency ?? 1));
    this.maxHistory = Math.max(10, Math.min(200, options.maxHistory ?? 50));
  }

  public enqueue(input: QueuedExtractionJob['input']): MemoryExtractionJobStatus {
    const id = `mext-${crypto.randomUUID().slice(0, 10)}`;
    const record: MemoryExtractionJobStatus = {
      id,
      sourceRef: input.sourceRef,
      status: this.shuttingDown ? 'cancelled' : 'queued',
      savedNodeIds: [],
      contradictionIds: [],
      linkedEdges: 0,
      skippedReason: this.shuttingDown ? 'Extraction queue is shutting down.' : null,
      error: null,
      createdAt: new Date().toISOString(),
      finishedAt: this.shuttingDown ? new Date().toISOString() : null,
    };
    const job: QueuedExtractionJob = { record, input, controller: new AbortController() };
    this.jobs.set(id, job);
    this.pruneHistory();
    if (!this.shuttingDown) {
      this.queue.push(job);
      queueMicrotask(() => this.drain());
    }
    return { ...record };
  }

  public cancel(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    if (job.record.status === 'completed' || job.record.status === 'failed' || job.record.status === 'cancelled') {
      return false;
    }
    job.controller.abort();
    job.record.status = 'cancelled';
    job.record.skippedReason = 'Cancelled before completion.';
    job.record.finishedAt = new Date().toISOString();
    const idx = this.queue.indexOf(job);
    if (idx >= 0) this.queue.splice(idx, 1);
    return true;
  }

  public getJob(jobId: string): MemoryExtractionJobStatus | null {
    const job = this.jobs.get(jobId);
    return job ? { ...job.record } : null;
  }

  public listJobs(limit = 20): MemoryExtractionJobStatus[] {
    return [...this.jobs.values()]
      .sort((a, b) => b.record.createdAt.localeCompare(a.record.createdAt))
      .slice(0, Math.max(1, Math.min(100, limit)))
      .map((j) => ({ ...j.record }));
  }

  public async waitForIdle(timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while ((this.runningCount > 0 || this.queue.length > 0) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  public shutdown(): void {
    this.shuttingDown = true;
    while (this.queue.length > 0) {
      const job = this.queue.shift();
      if (job) {
        job.controller.abort();
        job.record.status = 'cancelled';
        job.record.skippedReason = 'Shutdown requested.';
        job.record.finishedAt = new Date().toISOString();
      }
    }
  }

  private pruneHistory(): void {
    if (this.jobs.size <= this.maxHistory) return;
    const sorted = [...this.jobs.entries()].sort((a, b) =>
      a[1].record.createdAt.localeCompare(b[1].record.createdAt)
    );
    for (const [id, job] of sorted) {
      if (this.jobs.size <= this.maxHistory) break;
      if (job.record.status === 'running' || job.record.status === 'queued') continue;
      this.jobs.delete(id);
    }
  }

  private drain(): void {
    if (this.shuttingDown) return;
    while (this.runningCount < this.maxConcurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      if (job.controller.signal.aborted || job.record.status === 'cancelled') continue;
      this.runningCount += 1;
      job.record.status = 'running';
      try {
        const res = extractAndStoreMemory(this.graph, job.input);
        job.record.status = 'completed';
        job.record.savedNodeIds = res.savedNodes.map((n) => n.id);
        job.record.contradictionIds = res.contradictions.map((c) => c.id);
        job.record.linkedEdges = res.linkedEdges;
        job.record.skippedReason = res.skippedReason;
        job.record.finishedAt = new Date().toISOString();
      } catch (err) {
        job.record.status = 'failed';
        job.record.error = err instanceof Error ? err.message : 'Memory extraction failed.';
        job.record.finishedAt = new Date().toISOString();
      } finally {
        this.runningCount -= 1;
      }
    }
  }
}
