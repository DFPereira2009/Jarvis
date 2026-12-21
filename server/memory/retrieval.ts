import type {
  GraphMemoryKind,
  HybridRetrievalHit,
  PrivacyClass,
  RetrievalScoreBreakdown,
} from '../../src/shared/types';
import { KnowledgeGraphStore, isNodeExpired, rowToNode } from './graph';

export interface AgentMemoryPolicy {
  allowedKinds: GraphMemoryKind[];
  allowedPrivacy: PrivacyClass[];
  projectScope?: string | null;
}

export interface EmbeddingProvider {
  name: string;
  embed(text: string, signal?: AbortSignal): Promise<number[] | null>;
}

const AGENT_POLICIES: Record<string, AgentMemoryPolicy> = {
  'agent-main': {
    allowedKinds: ['semantic', 'episodic', 'procedural', 'preference', 'project', 'working'],
    allowedPrivacy: ['personal', 'project', 'external'],
  },
  'agent-research': {
    allowedKinds: ['project', 'semantic', 'episodic', 'preference'],
    allowedPrivacy: ['project', 'external'],
  },
  'agent-dev': {
    allowedKinds: ['project', 'semantic', 'procedural', 'episodic'],
    allowedPrivacy: ['project', 'external'],
  },
  'agent-security': {
    allowedKinds: ['semantic', 'episodic', 'procedural', 'project'],
    allowedPrivacy: ['personal', 'project', 'external', 'sensitive'],
  },
  'agent-windows': {
    allowedKinds: ['semantic', 'procedural', 'episodic', 'preference'],
    allowedPrivacy: ['personal', 'project'],
  },
  'agent-pm': {
    allowedKinds: ['project', 'episodic', 'preference', 'semantic'],
    allowedPrivacy: ['project', 'external'],
  },
  'agent-automation': {
    allowedKinds: ['procedural', 'preference', 'project', 'episodic'],
    allowedPrivacy: ['personal', 'project'],
  },
  'agent-data': {
    allowedKinds: ['project', 'semantic', 'episodic'],
    allowedPrivacy: ['project', 'external'],
  },
  'agent-creative': {
    allowedKinds: ['preference', 'project', 'semantic'],
    allowedPrivacy: ['personal', 'project'],
  },
  'agent-qa': {
    allowedKinds: ['project', 'procedural', 'episodic', 'semantic'],
    allowedPrivacy: ['project', 'external'],
  },
};

export function getAgentMemoryPolicy(agentId?: string): AgentMemoryPolicy {
  if (!agentId) return AGENT_POLICIES['agent-main'];
  return AGENT_POLICIES[agentId] ?? AGENT_POLICIES['agent-dev'];
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

/**
 * Pure TypeScript local term-frequency cosine similarity fallback (zero external vector server required).
 */
function cosineSimilarity(queryTokens: string[], docTokens: string[]): number {
  if (queryTokens.length === 0 || docTokens.length === 0) return 0;
  const qMap = new Map<string, number>();
  const dMap = new Map<string, number>();
  for (const t of queryTokens) qMap.set(t, (qMap.get(t) ?? 0) + 1);
  for (const t of docTokens) dMap.set(t, (dMap.get(t) ?? 0) + 1);

  let dot = 0;
  let magQ = 0;
  let magD = 0;
  for (const [k, v] of qMap) {
    magQ += v * v;
    if (dMap.has(k)) dot += v * dMap.get(k)!;
  }
  for (const v of dMap.values()) magD += v * v;
  if (magQ === 0 || magD === 0) return 0;
  return dot / (Math.sqrt(magQ) * Math.sqrt(magD));
}

export function denseCosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  if (magA === 0 || magB === 0) return 0;
  return Math.max(0, dot / (Math.sqrt(magA) * Math.sqrt(magB)));
}

function escapeFtsQuery(query: string): string {
  const tokens = tokenize(query).slice(0, 8);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' OR ');
}

function round3(value: number): number {
  return Number(Math.max(0, value).toFixed(3));
}

function emptyBreakdown(): RetrievalScoreBreakdown {
  return {
    fts: 0,
    vector: 0,
    embedding: 0,
    alias: 0,
    graph: 0,
    recency: 0,
    importance: 0,
    confidence: 0,
    project: 0,
    status: 1,
  };
}

export interface RetrieveOptions {
  query: string;
  agentId?: string;
  projectKey?: string | null;
  strictProjectScope?: boolean;
  includeOutdated?: boolean;
  includeExpired?: boolean;
  excludeSensitive?: boolean;
  forCloud?: boolean;
  allowPersonalForCloud?: boolean;
  asOf?: string;
  limit?: number;
  maxHops?: number;
  queryEmbedding?: number[] | null;
  auditActor?: string;
}

/**
 * Hybrid retrieval engine:
 * 1) SQLite FTS5 exact/prefix matching ranked with bm25()
 * 2) Optional dense embedding cosine similarity (if vectors exist & queryEmbedding provided)
 * 3) Local TF cosine vector similarity + alias/entity-type matching
 * 4) Access-scoped multi-hop BFS graph traversal from matched seeds
 * 5) Recency, importance, expiration, point-in-time (asOf), & epistemic confidence weighting
 * 6) Per-agent, sensitive, and cloud-provider permission boundary filtering
 */
export function retrieveHybridMemories(
  graph: KnowledgeGraphStore,
  options: RetrieveOptions
): HybridRetrievalHit[] {
  const limit = Math.max(1, Math.min(30, Number(options.limit ?? 8)));
  const maxHops = Math.max(0, Math.min(3, Number(options.maxHops ?? 2)));
  const policy = getAgentMemoryPolicy(options.agentId);
  const queryTokens = tokenize(options.query);
  const normalizedQuery = options.query
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  const asOfMs = options.asOf ? new Date(options.asOf).getTime() : null;
  const nowMs = Date.now();
  const queryEmb =
    Array.isArray(options.queryEmbedding) && options.queryEmbedding.length > 0
      ? options.queryEmbedding
      : null;
  const storedEmbeddings = queryEmb ? graph.listEmbeddings() : null;

  const scoreMap = new Map<
    string,
    { score: number; reasons: Set<string>; hop: number; via?: string; breakdown: RetrievalScoreBreakdown }
  >();

  const allowNode = (
    memoryKind: string,
    privacy: string,
    isCurrent: boolean,
    projectKey: string | null,
    validFrom?: string,
    validTo?: string | null,
    expiresAt?: string | null
  ) => {
    if (asOfMs !== null && Number.isFinite(asOfMs)) {
      if (validFrom && new Date(validFrom).getTime() > asOfMs) return false;
      if (validTo && new Date(validTo).getTime() < asOfMs) return false;
    } else if (!options.includeOutdated && !isCurrent) {
      return false;
    }
    if (!options.includeExpired && isNodeExpired({ expiresAt }, nowMs)) {
      return false;
    }
    if (!policy.allowedKinds.includes(memoryKind as GraphMemoryKind)) return false;
    if (!policy.allowedPrivacy.includes(privacy as PrivacyClass)) return false;
    if ((options.excludeSensitive || options.forCloud) && privacy === 'sensitive') {
      return false;
    }
    if (options.forCloud && !options.allowPersonalForCloud && privacy === 'personal') {
      return false;
    }
    if (options.projectKey) {
      if (options.strictProjectScope && projectKey !== options.projectKey) return false;
      if (projectKey && projectKey !== options.projectKey) return false;
    }
    return true;
  };

  // Stage 1: FTS5 lexical match ordered by bm25() relevance
  const ftsExpr = escapeFtsQuery(options.query);
  if (ftsExpr) {
    try {
      const ftsRows = graph.memoryDb.db
        .prepare(
          `SELECT n.*, bm25(memory_nodes_fts, 0.0, 4.0, 1.5, 2.0, 1.0) AS rank
           FROM memory_nodes_fts
           JOIN memory_nodes n ON n.id = memory_nodes_fts.id
           WHERE memory_nodes_fts MATCH ?
           ORDER BY rank ASC
           LIMIT 32`
        )
        .all(ftsExpr) as Array<Record<string, unknown>>;
      for (const row of ftsRows) {
        const node = rowToNode(row);
        if (
          !allowNode(
            node.memoryKind,
            node.privacy,
            node.isCurrent,
            node.projectKey,
            node.validFrom,
            node.validTo,
            node.expiresAt
          )
        ) {
          continue;
        }
        const rawRank = Number(row.rank ?? 0);
        const bm25Norm = Math.min(1, 1 / (1 + Math.max(0, 1 + rawRank * 0.15)));
        const ftsPart = round3((0.32 + bm25Norm * 0.26) * node.confidence);
        const breakdown = emptyBreakdown();
        breakdown.fts = ftsPart;
        breakdown.confidence = round3(node.confidence);
        scoreMap.set(node.id, {
          score: ftsPart,
          reasons: new Set(['fts-bm25']),
          hop: 0,
          breakdown,
        });
      }
    } catch {
      // Fallback smoothly to vector + alias scoring if FTS query syntax fails
    }
  }

  // Stage 2: Optional dense embedding + local TF cosine similarity + alias + importance/recency weighting
  const candidates = graph.listNodes({
    includeOutdated: Boolean(options.includeOutdated || asOfMs !== null),
    limit: 1000,
  });

  for (const node of candidates) {
    if (
      !allowNode(
        node.memoryKind,
        node.privacy,
        node.isCurrent,
        node.projectKey,
        node.validFrom,
        node.validTo,
        node.expiresAt
      )
    ) {
      continue;
    }
    const importance = Math.max(0, Math.min(1, node.importance ?? 0.6));
    if (queryTokens.length === 0) {
      const breakdown = emptyBreakdown();
      breakdown.confidence = round3(node.confidence);
      breakdown.importance = round3(importance);
      scoreMap.set(node.id, {
        score: round3(node.confidence * 0.7 + importance * 0.3),
        reasons: new Set(['scope-browse']),
        hop: 0,
        breakdown,
      });
      continue;
    }

    const aliasText = node.aliases.join(' ');
    const docTokens = tokenize(
      `${node.name} ${aliasText} ${node.description} ${node.tags.join(' ')} ${node.entityType} ${node.projectKey ?? ''}`
    );
    const sim = cosineSimilarity(queryTokens, docTokens);
    const storedVec = queryEmb && storedEmbeddings ? storedEmbeddings.get(node.id) : undefined;
    const embSim = queryEmb && storedVec ? denseCosineSimilarity(queryEmb, storedVec) : 0;
    const aliasHit =
      Boolean(normalizedQuery) &&
      (node.name.toLowerCase().includes(normalizedQuery) ||
        node.aliases.some(
          (a) =>
            normalizedQuery.includes(a.toLowerCase()) || a.toLowerCase().includes(normalizedQuery)
        ));

    if (sim <= 0.05 && embSim <= 0.2 && !aliasHit && !scoreMap.has(node.id)) continue;

    const ageDays = Math.max(0, (nowMs - new Date(node.updatedAt).getTime()) / (1000 * 60 * 60 * 24));
    const freshnessBoost = Math.max(0.72, 1 - ageDays / 365);
    const statusWeight =
      node.status === 'confirmed'
        ? 1.0
        : node.status === 'external_research'
          ? 0.88
          : node.status === 'inferred'
            ? 0.8
            : node.status === 'outdated'
              ? 0.45
              : 0.7;

    const entry = scoreMap.get(node.id) ?? {
      score: 0,
      reasons: new Set<string>(),
      hop: 0,
      breakdown: emptyBreakdown(),
    };
    entry.breakdown.recency = round3(freshnessBoost);
    entry.breakdown.importance = round3(importance);
    entry.breakdown.confidence = round3(node.confidence);
    entry.breakdown.status = round3(statusWeight);

    if (sim > 0.05) {
      const vecPart = round3(sim * 0.56 * statusWeight * freshnessBoost * node.confidence);
      entry.score += vecPart;
      entry.breakdown.vector = vecPart;
      entry.reasons.add('semantic-similarity');
    }
    if (embSim > 0.2) {
      const embPart = round3(embSim * 0.4 * statusWeight * node.confidence);
      entry.score += embPart;
      entry.breakdown.embedding = embPart;
      entry.reasons.add('embedding-vector');
    }
    if (aliasHit) {
      const aliasPart = round3(0.24 * node.confidence);
      entry.score += aliasPart;
      entry.breakdown.alias = aliasPart;
      entry.reasons.add('alias-match');
    }
    // Gentle importance tie-breaker (bounded so irrelevant high-importance nodes never dominate)
    const impBonus = round3((importance - 0.5) * 0.14);
    if (impBonus > 0) {
      entry.score += impBonus;
      entry.reasons.add('importance-boost');
    }
    if (options.projectKey && node.projectKey === options.projectKey) {
      entry.score += 0.18;
      entry.breakdown.project = 0.18;
      entry.reasons.add('project-scope');
    }
    scoreMap.set(node.id, entry);
  }

  // Stage 3: Access-scoped multi-hop graph traversal from top 4 matched seeds
  // Restricted or sensitive intermediate nodes can NEVER act as bridges to restricted subgraphs.
  if (maxHops > 0) {
    const seeds = [...scoreMap.entries()]
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, 4)
      .map(([id, info]) => ({ id, score: info.score }));

    for (const seed of seeds) {
      const neighborhood = graph.traverseNeighborhood(seed.id, maxHops, 18, {
        includeOutdatedEdges: Boolean(options.includeOutdated),
        asOf: options.asOf,
        canTraverseNode: (n) =>
          allowNode(
            n.memoryKind,
            n.privacy,
            n.isCurrent,
            n.projectKey,
            n.validFrom,
            n.validTo,
            n.expiresAt
          ),
      });
      for (const item of neighborhood) {
        if (item.hopDistance === 0) continue;
        const hopBonus = round3(seed.score * (item.hopDistance === 1 ? 0.4 : 0.2) * item.node.confidence);
        const existing = scoreMap.get(item.node.id);
        if (!existing) {
          const breakdown = emptyBreakdown();
          breakdown.graph = hopBonus;
          breakdown.confidence = round3(item.node.confidence);
          breakdown.importance = round3(item.node.importance ?? 0.6);
          scoreMap.set(item.node.id, {
            score: hopBonus,
            reasons: new Set([`graph-${item.hopDistance}hop`]),
            hop: item.hopDistance,
            via: item.viaEdge,
            breakdown,
          });
        } else {
          const add = round3(hopBonus * 0.4);
          existing.score += add;
          existing.breakdown.graph = round3(existing.breakdown.graph + add);
          existing.reasons.add(`graph-${item.hopDistance}hop`);
        }
      }
    }
  }

  const nodeMap = graph.getNodesByIds([...scoreMap.keys()]);
  const rawHits: HybridRetrievalHit[] = [];
  for (const [id, info] of scoreMap.entries()) {
    const node = nodeMap.get(id);
    if (!node || info.score <= 0.04) continue;
    rawHits.push({
      node,
      score: round3(Math.min(1, info.score)),
      reasons: [...info.reasons],
      hopDistance: info.hop,
      connectedVia: info.via,
      scoreBreakdown: info.breakdown,
    });
  }

  rawHits.sort((a, b) => b.score - a.score);

  // Deduplicate exact canonical duplicates when both nodes represent the same entity/kind
  const seenCanonical = new Set<string>();
  const hits: HybridRetrievalHit[] = [];
  for (const hit of rawHits) {
    const dedupKey = `${hit.node.memoryKind}:${hit.node.projectKey ?? ''}:${hit.node.canonicalKey ?? hit.node.id}`;
    if (hit.node.isCurrent && seenCanonical.has(dedupKey)) continue;
    if (hit.node.isCurrent) seenCanonical.add(dedupKey);
    hits.push(hit);
    if (hits.length >= limit) break;
  }

  if (options.auditActor) {
    graph.logAccessAudit({
      actor: options.auditActor,
      agentId: options.agentId ?? null,
      action: 'memory_retrieve',
      detail: `Retrieved ${hits.length} hit(s) for query "${options.query.slice(0, 60)}" (forCloud=${Boolean(options.forCloud)}).`,
    });
  }

  return hits;
}

function epistemicLabel(status: HybridRetrievalHit['node']['status']): string {
  switch (status) {
    case 'confirmed':
      return 'user-confirmed';
    case 'inferred':
      return 'inferred';
    case 'external_research':
      return 'external-research';
    case 'temporary':
      return 'temporary';
    case 'uncertain':
      return 'uncertain';
    case 'outdated':
      return 'outdated';
    default:
      return status;
  }
}

export function formatRetrievedMemoryForPrompt(hits: HybridRetrievalHit[]): string {
  if (hits.length === 0) return 'Networked Memory Context: no matching records.';
  const lines = hits.map((h) => {
    const n = h.node;
    const hopTag = h.hopDistance > 0 ? `, ${h.hopDistance}-hop via ${h.connectedVia ?? 'LINK'}` : '';
    const src = n.sources[0] ?? 'local';
    const scope = n.projectKey ? `, proj: ${n.projectKey}` : '';
    return `- [${n.entityType}/${n.memoryKind}/${epistemicLabel(n.status)}${hopTag}${scope} | conf ${Math.round(n.confidence * 100)}% | src: ${src}] ${n.name}: ${n.description}`;
  });
  return `Networked Memory Context (compact, permission-scoped):\n${lines.join('\n')}`;
}
