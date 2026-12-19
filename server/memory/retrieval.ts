import type {
  GraphMemoryKind,
  HybridRetrievalHit,
  PrivacyClass,
} from '../../src/shared/types';
import { KnowledgeGraphStore, rowToNode } from './graph';

export interface AgentMemoryPolicy {
  allowedKinds: GraphMemoryKind[];
  allowedPrivacy: PrivacyClass[];
  projectScope?: string | null;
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

function escapeFtsQuery(query: string): string {
  const tokens = tokenize(query).slice(0, 8);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' OR ');
}

export interface RetrieveOptions {
  query: string;
  agentId?: string;
  projectKey?: string | null;
  strictProjectScope?: boolean;
  includeOutdated?: boolean;
  asOf?: string;
  limit?: number;
  maxHops?: number;
}

/**
 * Hybrid retrieval engine:
 * 1) SQLite FTS5 exact/prefix matching ranked with bm25()
 * 2) Local TF cosine vector similarity + alias/entity-type matching
 * 3) Access-scoped multi-hop BFS graph traversal from matched seeds
 * 4) Temporal freshness, point-in-time (asOf), & epistemic confidence weighting
 * 5) Per-agent permission boundary filtering (including intermediate hops)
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

  const scoreMap = new Map<string, { score: number; reasons: Set<string>; hop: number; via?: string }>();

  const allowNode = (
    memoryKind: string,
    privacy: string,
    isCurrent: boolean,
    projectKey: string | null,
    validFrom?: string,
    validTo?: string | null
  ) => {
    if (asOfMs !== null && Number.isFinite(asOfMs)) {
      if (validFrom && new Date(validFrom).getTime() > asOfMs) return false;
      if (validTo && new Date(validTo).getTime() < asOfMs) return false;
    } else if (!options.includeOutdated && !isCurrent) {
      return false;
    }
    if (!policy.allowedKinds.includes(memoryKind as GraphMemoryKind)) return false;
    if (!policy.allowedPrivacy.includes(privacy as PrivacyClass)) return false;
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
        if (!allowNode(node.memoryKind, node.privacy, node.isCurrent, node.projectKey, node.validFrom, node.validTo)) {
          continue;
        }
        const rawRank = Number(row.rank ?? 0);
        // SQLite bm25() returns negative scores where more-negative = stronger match
        const bm25Norm = Math.min(1, 1 / (1 + Math.max(0, 1 + rawRank * 0.15)));
        scoreMap.set(node.id, {
          score: (0.34 + bm25Norm * 0.28) * node.confidence,
          reasons: new Set(['fts-bm25']),
          hop: 0,
        });
      }
    } catch {
      // Fallback smoothly to vector + alias scoring if FTS query syntax fails
    }
  }

  // Stage 2: Local vector cosine similarity + alias/entity-type matching + temporal freshness weighting
  const candidates = graph.listNodes({
    includeOutdated: Boolean(options.includeOutdated || asOfMs !== null),
    limit: 1000,
  });

  for (const node of candidates) {
    if (!allowNode(node.memoryKind, node.privacy, node.isCurrent, node.projectKey, node.validFrom, node.validTo)) {
      continue;
    }
    if (queryTokens.length === 0) {
      scoreMap.set(node.id, {
        score: Number(node.confidence.toFixed(3)),
        reasons: new Set(['scope-browse']),
        hop: 0,
      });
      continue;
    }
    const aliasText = node.aliases.join(' ');
    const docTokens = tokenize(`${node.name} ${aliasText} ${node.description} ${node.tags.join(' ')} ${node.entityType} ${node.projectKey ?? ''}`);
    const sim = cosineSimilarity(queryTokens, docTokens);
    const aliasHit =
      Boolean(normalizedQuery) &&
      (node.name.toLowerCase().includes(normalizedQuery) ||
        node.aliases.some((a) => normalizedQuery.includes(a.toLowerCase()) || a.toLowerCase().includes(normalizedQuery)));
    if (sim <= 0.05 && !aliasHit && !scoreMap.has(node.id)) continue;

    const ageDays = Math.max(0, (Date.now() - new Date(node.updatedAt).getTime()) / (1000 * 60 * 60 * 24));
    const freshnessBoost = Math.max(0.75, 1 - ageDays / 365);
    const statusWeight =
      node.status === 'confirmed'
        ? 1.0
        : node.status === 'external_research'
          ? 0.9
          : node.status === 'inferred'
            ? 0.8
            : node.status === 'outdated'
              ? 0.45
              : 0.72;

    const entry = scoreMap.get(node.id) ?? { score: 0, reasons: new Set<string>(), hop: 0 };
    if (sim > 0.05) {
      entry.score += sim * 0.62 * statusWeight * freshnessBoost * node.confidence;
      entry.reasons.add('semantic-similarity');
    }
    if (aliasHit) {
      entry.score += 0.24 * node.confidence;
      entry.reasons.add('alias-match');
    }
    if (options.projectKey && node.projectKey === options.projectKey) {
      entry.score += 0.18;
      entry.reasons.add('project-scope');
    }
    scoreMap.set(node.id, entry);
  }

  // Stage 3: Access-scoped multi-hop graph traversal from top 4 matched seeds
  // Restricted intermediate nodes can NEVER act as bridges to restricted subgraphs.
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
          allowNode(n.memoryKind, n.privacy, n.isCurrent, n.projectKey, n.validFrom, n.validTo),
      });
      for (const item of neighborhood) {
        if (item.hopDistance === 0) continue;
        const hopBonus = seed.score * (item.hopDistance === 1 ? 0.42 : 0.22) * item.node.confidence;
        const existing = scoreMap.get(item.node.id);
        if (!existing) {
          scoreMap.set(item.node.id, {
            score: hopBonus,
            reasons: new Set([`graph-${item.hopDistance}hop`]),
            hop: item.hopDistance,
            via: item.viaEdge,
          });
        } else {
          existing.score += hopBonus * 0.4;
          existing.reasons.add(`graph-${item.hopDistance}hop`);
        }
      }
    }
  }

  const nodeMap = graph.getNodesByIds([...scoreMap.keys()]);
  const hits: HybridRetrievalHit[] = [];
  for (const [id, info] of scoreMap.entries()) {
    const node = nodeMap.get(id);
    if (!node || info.score <= 0.04) continue;
    hits.push({
      node,
      score: Number(Math.min(1, info.score).toFixed(3)),
      reasons: [...info.reasons],
      hopDistance: info.hop,
      connectedVia: info.via,
    });
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

export function formatRetrievedMemoryForPrompt(hits: HybridRetrievalHit[]): string {
  if (hits.length === 0) return 'Networked Memory Context: no matching records.';
  const lines = hits.map((h) => {
    const n = h.node;
    const hopTag = h.hopDistance > 0 ? `, ${h.hopDistance}-hop via ${h.connectedVia ?? 'LINK'}` : '';
    const src = n.sources[0] ?? 'local';
    const scope = n.projectKey ? `, proj: ${n.projectKey}` : '';
    return `- [${n.entityType}/${n.memoryKind}/${n.status}${hopTag}${scope} | conf ${Math.round(n.confidence * 100)}% | src: ${src}] ${n.name}: ${n.description}`;
  });
  return `Networked Memory Context (compact, permission-scoped):\n${lines.join('\n')}`;
}
