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
  includeOutdated?: boolean;
  limit?: number;
  maxHops?: number;
}

/**
 * Hybrid retrieval engine:
 * 1) SQLite FTS5 exact/prefix matching
 * 2) Local TF cosine vector similarity
 * 3) Multi-hop BFS graph traversal from matched seeds
 * 4) Temporal freshness & epistemic confidence weighting
 * 5) Per-agent permission boundary filtering
 */
export function retrieveHybridMemories(
  graph: KnowledgeGraphStore,
  options: RetrieveOptions
): HybridRetrievalHit[] {
  const limit = Math.max(1, Math.min(30, Number(options.limit ?? 8)));
  const maxHops = Math.max(0, Math.min(3, Number(options.maxHops ?? 2)));
  const policy = getAgentMemoryPolicy(options.agentId);
  const queryTokens = tokenize(options.query);

  const scoreMap = new Map<string, { score: number; reasons: Set<string>; hop: number; via?: string }>();

  const allowNode = (memoryKind: string, privacy: string, isCurrent: boolean, projectKey: string | null) => {
    if (!options.includeOutdated && !isCurrent) return false;
    if (!policy.allowedKinds.includes(memoryKind as GraphMemoryKind)) return false;
    if (!policy.allowedPrivacy.includes(privacy as PrivacyClass)) return false;
    if (options.projectKey && projectKey && projectKey !== options.projectKey) return false;
    return true;
  };

  // Stage 1: FTS5 lexical match
  const ftsExpr = escapeFtsQuery(options.query);
  if (ftsExpr) {
    try {
      const ftsRows = graph.memoryDb.db
        .prepare(
          `SELECT n.* FROM memory_nodes_fts f
           JOIN memory_nodes n ON n.id = f.id
           WHERE memory_nodes_fts MATCH ?
           LIMIT 24`
        )
        .all(ftsExpr);
      for (const row of ftsRows) {
        const node = rowToNode(row);
        if (!allowNode(node.memoryKind, node.privacy, node.isCurrent, node.projectKey)) continue;
        scoreMap.set(node.id, {
          score: 0.52 * node.confidence,
          reasons: new Set(['fts-match']),
          hop: 0,
        });
      }
    } catch {
      // Fallback smoothly to vector + substring scoring if FTS query syntax fails
    }
  }

  // Stage 2: Local vector cosine similarity + temporal freshness weighting
  const candidates = graph.listNodes({
    includeOutdated: Boolean(options.includeOutdated),
    limit: 500,
  });

  for (const node of candidates) {
    if (!allowNode(node.memoryKind, node.privacy, node.isCurrent, node.projectKey)) continue;
    if (queryTokens.length === 0) {
      scoreMap.set(node.id, {
        score: Number(node.confidence.toFixed(3)),
        reasons: new Set(['scope-browse']),
        hop: 0,
      });
      continue;
    }
    const docTokens = tokenize(`${node.name} ${node.description} ${node.tags.join(' ')} ${node.projectKey ?? ''}`);
    const sim = cosineSimilarity(queryTokens, docTokens);
    if (sim <= 0.05 && !scoreMap.has(node.id)) continue;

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
      entry.score += sim * 0.65 * statusWeight * freshnessBoost * node.confidence;
      entry.reasons.add('semantic-similarity');
    }
    if (options.projectKey && node.projectKey === options.projectKey) {
      entry.score += 0.18;
      entry.reasons.add('project-scope');
    }
    scoreMap.set(node.id, entry);
  }

  // Stage 3: Multi-hop graph traversal from top 4 matched seeds
  if (maxHops > 0) {
    const seeds = [...scoreMap.entries()]
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, 4)
      .map(([id, info]) => ({ id, score: info.score }));

    for (const seed of seeds) {
      const neighborhood = graph.traverseNeighborhood(seed.id, maxHops, 16);
      for (const item of neighborhood) {
        if (item.hopDistance === 0) continue;
        if (!allowNode(item.node.memoryKind, item.node.privacy, item.node.isCurrent, item.node.projectKey)) continue;
        const hopBonus = (seed.score * (item.hopDistance === 1 ? 0.42 : 0.22)) * item.node.confidence;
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

  const hits: HybridRetrievalHit[] = [];
  for (const [id, info] of scoreMap.entries()) {
    const node = graph.getNode(id);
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
    return `- [${n.memoryKind}/${n.status}${hopTag} | conf ${Math.round(n.confidence * 100)}% | src: ${src}] ${n.name}: ${n.description}`;
  });
  return `Networked Memory Context (compact, permission-scoped):\n${lines.join('\n')}`;
}
