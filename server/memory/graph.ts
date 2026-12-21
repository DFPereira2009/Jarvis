import crypto from 'node:crypto';
import type {
  EpistemicStatus,
  GraphEdge,
  GraphEntityType,
  GraphMemoryKind,
  GraphNode,
  GraphViewPayload,
  MemoryAccessAuditEntry,
  MemoryContradiction,
  MemoryOverview,
  PrivacyClass,
  RelationshipType,
} from '../../src/shared/types';
import { CURRENT_SCHEMA_VERSION, MemoryDatabase, deriveCanonicalKey, normalizeAlias } from './db';

export const VALID_ENTITY_TYPES: ReadonlySet<GraphEntityType> = new Set<GraphEntityType>([
  'user',
  'person',
  'device',
  'application',
  'project',
  'technology',
  'agent',
  'preference',
  'routine',
  'procedure',
  'event',
  'task',
  'document',
  'concept',
  'source',
  'research_finding',
  'location',
  'fact',
]);

export const VALID_MEMORY_KINDS: ReadonlySet<GraphMemoryKind> = new Set<GraphMemoryKind>([
  'episodic',
  'semantic',
  'procedural',
  'preference',
  'project',
  'working',
]);

export const VALID_EPISTEMIC_STATUSES: ReadonlySet<EpistemicStatus> = new Set<EpistemicStatus>([
  'confirmed',
  'inferred',
  'temporary',
  'uncertain',
  'outdated',
  'external_research',
]);

export const VALID_PRIVACY_CLASSES: ReadonlySet<PrivacyClass> = new Set<PrivacyClass>([
  'personal',
  'project',
  'external',
  'sensitive',
]);

export const VALID_RELATIONSHIP_TYPES: ReadonlySet<RelationshipType> = new Set<RelationshipType>([
  'OWNS',
  'CONTAINS',
  'PART_OF',
  'USES',
  'RUNS',
  'DEVELOPS',
  'WORKS_ON',
  'CREATED',
  'CREATED_BY',
  'DECIDED',
  'DERIVED_FROM',
  'INTEGRATES',
  'CONFIGURED_WITH',
  'PREFERS',
  'BELONGS_TO',
  'CAUSED',
  'DESCRIBES',
  'COMPLETED',
  'DEPENDS_ON',
  'SUPPORTS',
  'CONTRADICTS',
  'SUPERSEDES',
  'REPLACED_BY',
  'RELATED_TO',
  'LEARNED_FROM',
]);

export function normalizeRelationshipType(raw: string): RelationshipType | null {
  const normalized = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (VALID_RELATIONSHIP_TYPES.has(normalized as RelationshipType)) {
    return normalized as RelationshipType;
  }
  return null;
}

const PROTECTED_CORE_NODE_IDS = new Set([
  'node-user',
  'node-project-jarvis',
  'node-project-android',
  'node-project-printer',
]);

function clamp01(value: unknown, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, num));
}

function isPlainSafeObject(val: unknown): val is Record<string, string | number | boolean | null> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  for (const key of Object.keys(val)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return false;
  }
  return true;
}

export function isNodeExpired(node: Pick<GraphNode, 'expiresAt'>, nowMs = Date.now()): boolean {
  if (!node.expiresAt) return false;
  const expMs = Date.parse(node.expiresAt);
  return Number.isFinite(expMs) && expMs <= nowMs;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return typeof raw === 'string' ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function rowToNode(row: Record<string, unknown>): GraphNode {
  return {
    id: String(row.id),
    entityType: String(row.entity_type) as GraphEntityType,
    memoryKind: String(row.memory_kind) as GraphMemoryKind,
    name: String(row.name),
    canonicalKey: row.canonical_key ? String(row.canonical_key) : deriveCanonicalKey(String(row.name), String(row.entity_type)),
    aliases: parseJson(row.aliases_json, []),
    description: String(row.description ?? ''),
    projectKey: row.project_key ? String(row.project_key) : null,
    properties: parseJson(row.properties_json, {}),
    status: String(row.status) as EpistemicStatus,
    privacy: String(row.privacy) as PrivacyClass,
    confidence: Number(row.confidence ?? 0.8),
    sources: parseJson(row.sources_json, []),
    tags: parseJson(row.tags_json, []),
    validFrom: String(row.valid_from),
    validTo: row.valid_to ? String(row.valid_to) : null,
    learnedAt: String(row.learned_at),
    updatedAt: String(row.updated_at),
    isCurrent: Boolean(row.is_current),
    supersedesId: row.supersedes_id ? String(row.supersedes_id) : null,
    evidenceCount: Number(row.evidence_count ?? 1),
    freshnessDays: row.freshness_days === null || row.freshness_days === undefined ? null : Number(row.freshness_days),
    importance: row.importance === null || row.importance === undefined ? 0.6 : clamp01(row.importance, 0.6),
    expiresAt: row.expires_at ? String(row.expires_at) : null,
  };
}

export function rowToEdge(row: Record<string, unknown>): GraphEdge {
  const createdAt = String(row.created_at);
  return {
    id: String(row.id),
    sourceId: String(row.source_id),
    targetId: String(row.target_id),
    type: String(row.rel_type) as RelationshipType,
    confidence: Number(row.confidence ?? 0.8),
    sourceRef: row.source_ref ? String(row.source_ref) : null,
    validFrom: String(row.valid_from),
    validTo: row.valid_to ? String(row.valid_to) : null,
    isCurrent: row.is_current === undefined ? !row.valid_to : Boolean(row.is_current),
    createdAt,
    updatedAt: row.updated_at ? String(row.updated_at) : createdAt,
  };
}

export function rowToContradiction(row: Record<string, unknown>): MemoryContradiction {
  return {
    id: String(row.id),
    existingNodeId: String(row.existing_node_id),
    existingValue: String(row.existing_value),
    proposedNodeId: row.proposed_node_id ? String(row.proposed_node_id) : null,
    proposedValue: String(row.proposed_value),
    subjectName: String(row.subject_name),
    reason: String(row.reason),
    status: String(row.status) as MemoryContradiction['status'],
    detectedAt: String(row.detected_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
  };
}

export interface CreateNodeInput {
  id?: string;
  entityType: GraphEntityType;
  memoryKind: GraphMemoryKind;
  name: string;
  canonicalKey?: string;
  aliases?: string[];
  description?: string;
  projectKey?: string | null;
  properties?: Record<string, string | number | boolean | null>;
  status?: EpistemicStatus;
  privacy?: PrivacyClass;
  confidence?: number;
  sources?: string[];
  tags?: string[];
  validFrom?: string;
  validTo?: string | null;
  learnedAt?: string;
  updatedAt?: string;
  isCurrent?: boolean;
  evidenceCount?: number;
  supersedesId?: string | null;
  freshnessDays?: number | null;
  importance?: number;
  expiresAt?: string | null;
}

export interface UpdateNodeInput {
  name?: string;
  canonicalKey?: string;
  aliases?: string[];
  description?: string;
  entityType?: GraphEntityType;
  memoryKind?: GraphMemoryKind;
  projectKey?: string | null;
  properties?: Record<string, string | number | boolean | null>;
  status?: EpistemicStatus;
  privacy?: PrivacyClass;
  confidence?: number;
  tags?: string[];
  isCurrent?: boolean;
  validTo?: string | null;
  freshnessDays?: number | null;
  importance?: number;
  expiresAt?: string | null;
}

export interface UpdateEdgeInput {
  type?: RelationshipType;
  confidence?: number;
  sourceRef?: string | null;
  isCurrent?: boolean;
  validTo?: string | null;
}

export class KnowledgeGraphStore {
  public readonly memoryDb: MemoryDatabase;

  constructor(memoryDb: MemoryDatabase) {
    this.memoryDb = memoryDb;
  }

  private get db() {
    return this.memoryDb.db;
  }

  public syncNodeFts(node: GraphNode): void {
    this.db.prepare('DELETE FROM memory_nodes_fts WHERE id = ?').run(node.id);
    this.db
      .prepare('INSERT INTO memory_nodes_fts (id, name, description, tags, project_key) VALUES (?, ?, ?, ?, ?)')
      .run(node.id, node.name, node.description, [...node.tags, ...node.aliases].join(' '), node.projectKey ?? '');
  }

  private syncNodeAliasesTable(nodeId: string, aliases: string[]): void {
    const now = new Date().toISOString();
    this.db.prepare('DELETE FROM memory_aliases WHERE node_id = ?').run(nodeId);
    const ins = this.db.prepare(
      'INSERT OR IGNORE INTO memory_aliases (alias_norm, node_id, alias, created_at) VALUES (?, ?, ?, ?)'
    );
    for (const raw of aliases) {
      const cleaned = raw.trim();
      const norm = normalizeAlias(cleaned);
      if (norm) ins.run(norm, nodeId, cleaned, now);
    }
  }

  public getNode(id: string): GraphNode | null {
    const row = this.db.prepare('SELECT * FROM memory_nodes WHERE id = ?').get(id);
    return row ? rowToNode(row) : null;
  }

  public listNodes(filters: {
    entityType?: string;
    memoryKind?: string;
    projectKey?: string;
    status?: string;
    includeOutdated?: boolean;
    limit?: number;
    offset?: number;
  } = {}): GraphNode[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters.entityType) {
      clauses.push('entity_type = ?');
      params.push(filters.entityType);
    }
    if (filters.memoryKind) {
      clauses.push('memory_kind = ?');
      params.push(filters.memoryKind);
    }
    if (filters.projectKey) {
      clauses.push('project_key = ?');
      params.push(filters.projectKey);
    }
    if (filters.status) {
      clauses.push('status = ?');
      params.push(filters.status);
    }
    if (filters.includeOutdated === false) {
      clauses.push('is_current = 1');
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(2000, Number(filters.limit ?? 200)));
    const offset = Math.max(0, Number(filters.offset ?? 0));
    params.push(limit, offset);

    const rows = this.db
      .prepare(`SELECT * FROM memory_nodes ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
      .all(...params);
    return rows.map(rowToNode);
  }

  public findNodeByName(name: string, projectKey?: string | null): GraphNode | null {
    const trimmed = name.trim();
    const normLower = trimmed.toLowerCase();
    const aliasNorm = normalizeAlias(trimmed);
    if (!normLower) return null;

    if (projectKey) {
      const scoped = this.db
        .prepare('SELECT * FROM memory_nodes WHERE LOWER(name) = ? AND project_key = ? AND is_current = 1 LIMIT 1')
        .get(normLower, projectKey);
      if (scoped) return rowToNode(scoped);
    }
    const exact = this.db
      .prepare('SELECT * FROM memory_nodes WHERE LOWER(name) = ? AND is_current = 1 LIMIT 1')
      .get(normLower);
    if (exact) return rowToNode(exact);

    // Resolve via normalized alias table
    if (aliasNorm) {
      const viaAlias = this.db
        .prepare(
          `SELECT n.* FROM memory_aliases a
           JOIN memory_nodes n ON n.id = a.node_id
           WHERE a.alias_norm = ? AND n.is_current = 1
           LIMIT 1`
        )
        .get(aliasNorm);
      if (viaAlias) return rowToNode(viaAlias);

      // Resolve via canonical key (ignoring entity_type prefix)
      const slug = aliasNorm.replace(/\s+/g, '-');
      const viaCanonical = this.db
        .prepare(
          `SELECT * FROM memory_nodes
           WHERE (canonical_key = ? OR canonical_key LIKE ?) AND is_current = 1
           LIMIT 1`
        )
        .get(slug, `%:${slug}`);
      if (viaCanonical) return rowToNode(viaCanonical);
    }

    return null;
  }

  public listAliases(nodeId: string): string[] {
    const rows = this.db
      .prepare('SELECT alias FROM memory_aliases WHERE node_id = ? ORDER BY alias ASC')
      .all(nodeId) as Array<{ alias?: string }>;
    return rows.map((r) => String(r.alias ?? '')).filter(Boolean);
  }

  public addAlias(nodeId: string, alias: string): GraphNode | null {
    const node = this.getNode(nodeId);
    const cleaned = alias.trim();
    const norm = normalizeAlias(cleaned);
    if (!node || !cleaned || !norm) return null;
    if (node.aliases.some((a) => normalizeAlias(a) === norm)) return node;

    const nextAliases = [...node.aliases, cleaned];
    return this.updateNode(nodeId, { aliases: nextAliases });
  }

  public removeAlias(nodeId: string, alias: string): GraphNode | null {
    const node = this.getNode(nodeId);
    const norm = normalizeAlias(alias);
    if (!node || !norm) return null;
    const nextAliases = node.aliases.filter((a) => normalizeAlias(a) !== norm);
    return this.updateNode(nodeId, { aliases: nextAliases });
  }

  public createNode(input: CreateNodeInput): GraphNode {
    const now = new Date().toISOString();
    const cleanName = input.name.trim();
    const uniqueAliases: string[] = [];
    const seenNorm = new Set<string>();
    for (const raw of input.aliases ?? []) {
      const cleaned = raw.trim();
      const norm = normalizeAlias(cleaned);
      if (norm && !seenNorm.has(norm)) {
        seenNorm.add(norm);
        uniqueAliases.push(cleaned);
      }
    }
    const status = input.status ?? 'confirmed';
    const isCurrent = input.isCurrent !== undefined ? input.isCurrent : status !== 'outdated';

    const node: GraphNode = {
      id: input.id || `node-${crypto.randomUUID().slice(0, 8)}`,
      entityType: input.entityType,
      memoryKind: input.memoryKind,
      name: cleanName,
      canonicalKey: input.canonicalKey?.trim() || deriveCanonicalKey(cleanName, input.entityType),
      aliases: uniqueAliases,
      description: (input.description ?? '').trim(),
      projectKey: input.projectKey?.trim() || null,
      properties: input.properties ?? {},
      status,
      privacy: input.privacy ?? 'personal',
      confidence: Math.max(0, Math.min(1, Number(input.confidence ?? 0.85))),
      sources: input.sources ?? ['user'],
      tags: [...new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))],
      validFrom: input.validFrom ?? now,
      validTo: input.validTo ?? null,
      learnedAt: input.learnedAt ?? now,
      updatedAt: input.updatedAt ?? now,
      isCurrent,
      supersedesId: input.supersedesId ?? null,
      evidenceCount: Math.max(1, Number(input.evidenceCount ?? 1)),
      freshnessDays: input.freshnessDays ?? null,
      importance: clamp01(input.importance, status === 'confirmed' ? 0.72 : 0.55),
      expiresAt: input.expiresAt ?? (input.freshnessDays && input.freshnessDays > 0
        ? new Date(Date.now() + input.freshnessDays * 86_400_000).toISOString()
        : null),
    };

    this.memoryDb.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO memory_nodes (
            id, entity_type, memory_kind, name, canonical_key, aliases_json, description, project_key, properties_json,
            status, privacy, confidence, sources_json, tags_json,
            valid_from, valid_to, learned_at, updated_at, is_current, supersedes_id, evidence_count, freshness_days,
            importance, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          node.id,
          node.entityType,
          node.memoryKind,
          node.name,
          node.canonicalKey,
          JSON.stringify(node.aliases),
          node.description,
          node.projectKey,
          JSON.stringify(node.properties),
          node.status,
          node.privacy,
          node.confidence,
          JSON.stringify(node.sources),
          JSON.stringify(node.tags),
          node.validFrom,
          node.validTo,
          node.learnedAt,
          node.updatedAt,
          node.isCurrent ? 1 : 0,
          node.supersedesId,
          node.evidenceCount,
          node.freshnessDays,
          node.importance ?? 0.6,
          node.expiresAt ?? null
        );
      this.syncNodeAliasesTable(node.id, node.aliases);
      this.syncNodeFts(node);
    });

    return node;
  }

  public updateNode(id: string, patch: UpdateNodeInput): GraphNode | null {
    const existing = this.getNode(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const nextStatus = patch.status ?? existing.status;
    const nextIsCurrent =
      patch.isCurrent !== undefined
        ? patch.isCurrent
        : nextStatus === 'outdated'
          ? false
          : existing.isCurrent;
    const nextName = patch.name !== undefined ? patch.name.trim() || existing.name : existing.name;
    const nextEntityType = patch.entityType ?? existing.entityType;
    const nextAliases =
      patch.aliases !== undefined
        ? patch.aliases
            .map((a) => a.trim())
            .filter((a, idx, arr) => {
              const norm = normalizeAlias(a);
              return Boolean(norm) && arr.findIndex((x) => normalizeAlias(x) === norm) === idx;
            })
        : existing.aliases;

    const updated: GraphNode = {
      ...existing,
      name: nextName,
      canonicalKey:
        patch.canonicalKey !== undefined
          ? patch.canonicalKey.trim() || deriveCanonicalKey(nextName, nextEntityType)
          : existing.canonicalKey || deriveCanonicalKey(nextName, nextEntityType),
      aliases: nextAliases,
      description: patch.description !== undefined ? patch.description.trim() : existing.description,
      entityType: nextEntityType,
      memoryKind: patch.memoryKind ?? existing.memoryKind,
      projectKey: patch.projectKey !== undefined ? patch.projectKey?.trim() || null : existing.projectKey,
      properties: patch.properties !== undefined ? { ...existing.properties, ...patch.properties } : existing.properties,
      status: nextStatus,
      privacy: patch.privacy ?? existing.privacy,
      confidence: patch.confidence !== undefined ? Math.max(0, Math.min(1, patch.confidence)) : existing.confidence,
      tags: patch.tags !== undefined ? [...new Set(patch.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))] : existing.tags,
      isCurrent: nextIsCurrent,
      validTo: patch.validTo !== undefined ? patch.validTo : !nextIsCurrent && !existing.validTo ? now : existing.validTo,
      freshnessDays: patch.freshnessDays !== undefined ? patch.freshnessDays : existing.freshnessDays,
      importance: patch.importance !== undefined ? clamp01(patch.importance, existing.importance ?? 0.6) : (existing.importance ?? 0.6),
      expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : (existing.expiresAt ?? null),
      updatedAt: now,
    };

    this.memoryDb.transaction(() => {
      this.db
        .prepare(
          `UPDATE memory_nodes SET
            entity_type = ?, memory_kind = ?, name = ?, canonical_key = ?, aliases_json = ?, description = ?, project_key = ?,
            properties_json = ?, status = ?, privacy = ?, confidence = ?, tags_json = ?,
            is_current = ?, valid_to = ?, freshness_days = ?, importance = ?, expires_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          updated.entityType,
          updated.memoryKind,
          updated.name,
          updated.canonicalKey,
          JSON.stringify(updated.aliases),
          updated.description,
          updated.projectKey,
          JSON.stringify(updated.properties),
          updated.status,
          updated.privacy,
          updated.confidence,
          JSON.stringify(updated.tags),
          updated.isCurrent ? 1 : 0,
          updated.validTo,
          updated.freshnessDays,
          updated.importance ?? 0.6,
          updated.expiresAt ?? null,
          updated.updatedAt,
          id
        );
      if (patch.aliases !== undefined) {
        this.syncNodeAliasesTable(id, updated.aliases);
      }
      this.syncNodeFts(updated);
    });

    return updated;
  }

  public logAccessAudit(entry: {
    actor: string;
    agentId?: string | null;
    action: string;
    nodeId?: string | null;
    detail: string;
  }): void {
    try {
      this.db
        .prepare(
          `INSERT INTO memory_access_audit (id, actor, agent_id, action, node_id, detail, timestamp)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          `maud-${crypto.randomUUID().slice(0, 10)}`,
          entry.actor.slice(0, 80),
          entry.agentId ? entry.agentId.slice(0, 80) : null,
          entry.action.slice(0, 60),
          entry.nodeId ? entry.nodeId.slice(0, 100) : null,
          entry.detail.slice(0, 400),
          new Date().toISOString()
        );
    } catch {
      // Auditing must never crash primary operations
    }
  }

  public listAccessAudit(limit = 50): MemoryAccessAuditEntry[] {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    const rows = this.db
      .prepare('SELECT * FROM memory_access_audit ORDER BY timestamp DESC LIMIT ?')
      .all(safeLimit);
    return rows.map((r) => ({
      id: String(r.id),
      actor: String(r.actor),
      agentId: r.agent_id ? String(r.agent_id) : null,
      action: String(r.action),
      nodeId: r.node_id ? String(r.node_id) : null,
      detail: String(r.detail),
      timestamp: String(r.timestamp),
    }));
  }

  public saveEmbedding(nodeId: string, provider: string, vector: number[]): boolean {
    if (!this.getNode(nodeId) || !Array.isArray(vector) || vector.length === 0) return false;
    const clean = vector.filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (clean.length === 0) return false;
    this.db
      .prepare(
        `INSERT INTO memory_embeddings (node_id, provider, dims, vector_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(node_id) DO UPDATE SET
           provider = excluded.provider,
           dims = excluded.dims,
           vector_json = excluded.vector_json,
           updated_at = excluded.updated_at`
      )
      .run(nodeId, provider.slice(0, 80), clean.length, JSON.stringify(clean), new Date().toISOString());
    return true;
  }

  public getEmbedding(nodeId: string): { provider: string; vector: number[] } | null {
    const row = this.db
      .prepare('SELECT provider, vector_json FROM memory_embeddings WHERE node_id = ?')
      .get(nodeId);
    if (!row) return null;
    const parsed = parseJson<unknown>(row.vector_json, []);
    if (!Array.isArray(parsed)) return null;
    const vector = parsed.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (vector.length === 0) return null;
    return { provider: String(row.provider), vector };
  }

  public listEmbeddings(): Map<string, number[]> {
    const map = new Map<string, number[]>();
    const rows = this.db.prepare('SELECT node_id, vector_json FROM memory_embeddings').all();
    for (const row of rows) {
      const parsed = parseJson<unknown>(row.vector_json, []);
      if (Array.isArray(parsed)) {
        const vector = parsed.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        if (vector.length > 0) map.set(String(row.node_id), vector);
      }
    }
    return map;
  }

  public deleteNode(id: string, actor = 'system'): boolean {
    let deleted = false;
    this.memoryDb.transaction(() => {
      this.db
        .prepare('UPDATE research_sources SET saved_to_memory_node_id = NULL WHERE saved_to_memory_node_id = ?')
        .run(id);
      this.db.prepare('DELETE FROM memory_embeddings WHERE node_id = ?').run(id);
      this.db.prepare('DELETE FROM memory_aliases WHERE node_id = ?').run(id);
      this.db.prepare('DELETE FROM memory_nodes_fts WHERE id = ?').run(id);
      const res = this.db.prepare('DELETE FROM memory_nodes WHERE id = ?').run(id);
      deleted = Number(res.changes) > 0;
    });
    if (deleted) {
      this.logAccessAudit({ actor, action: 'node_delete', nodeId: id, detail: `Deleted node ${id} and cascaded index/embedding/source references.` });
    }
    return deleted;
  }

  public deleteProject(projectKey: string, actor = 'system'): number {
    const key = projectKey.trim();
    if (!key) return 0;
    let removed = 0;
    this.memoryDb.transaction(() => {
      const rows = this.db.prepare('SELECT id FROM memory_nodes WHERE project_key = ?').all(key);
      for (const row of rows) {
        const id = String(row.id);
        this.db
          .prepare('UPDATE research_sources SET saved_to_memory_node_id = NULL WHERE saved_to_memory_node_id = ?')
          .run(id);
        this.db.prepare('DELETE FROM memory_embeddings WHERE node_id = ?').run(id);
        this.db.prepare('DELETE FROM memory_aliases WHERE node_id = ?').run(id);
        this.db.prepare('DELETE FROM memory_nodes_fts WHERE id = ?').run(id);
      }
      const res = this.db.prepare('DELETE FROM memory_nodes WHERE project_key = ?').run(key);
      removed = Number(res.changes);
    });
    if (removed > 0) {
      this.logAccessAudit({ actor, action: 'project_delete', detail: `Deleted ${removed} node(s) in project "${key}".` });
    }
    return removed;
  }

  public pruneExpiredNodes(options: { includeConfirmed?: boolean; actor?: string } = {}): {
    removedIds: string[];
    removedCount: number;
  } {
    const nowIso = new Date().toISOString();
    const rows = this.db
      .prepare('SELECT id, status, expires_at FROM memory_nodes WHERE expires_at IS NOT NULL AND expires_at <= ?')
      .all(nowIso);
    const removedIds: string[] = [];
    for (const row of rows) {
      const id = String(row.id);
      const status = String(row.status);
      if (PROTECTED_CORE_NODE_IDS.has(id)) continue;
      if (!options.includeConfirmed && status === 'confirmed') continue;
      if (this.deleteNode(id, options.actor ?? 'retention-prune')) {
        removedIds.push(id);
      }
    }
    return { removedIds, removedCount: removedIds.length };
  }

  public getEdge(id: string): GraphEdge | null {
    const row = this.db.prepare('SELECT * FROM memory_edges WHERE id = ?').get(id);
    return row ? rowToEdge(row) : null;
  }

  public createEdge(input: {
    id?: string;
    sourceId: string;
    targetId: string;
    type: RelationshipType;
    confidence?: number;
    sourceRef?: string | null;
    validFrom?: string;
    validTo?: string | null;
    isCurrent?: boolean;
    createdAt?: string;
    updatedAt?: string;
  }): GraphEdge | null {
    if (input.sourceId === input.targetId) return null;
    const normalizedType = normalizeRelationshipType(String(input.type));
    if (!normalizedType) return null;
    if (!this.getNode(input.sourceId) || !this.getNode(input.targetId)) return null;

    const existing = this.db
      .prepare(
        'SELECT * FROM memory_edges WHERE source_id = ? AND target_id = ? AND rel_type = ? LIMIT 1'
      )
      .get(input.sourceId, input.targetId, normalizedType);
    if (existing) return rowToEdge(existing);

    const now = new Date().toISOString();
    const isCurrent = input.isCurrent !== undefined ? input.isCurrent : !input.validTo;
    const edge: GraphEdge = {
      id: input.id || `edge-${crypto.randomUUID().slice(0, 8)}`,
      sourceId: input.sourceId,
      targetId: input.targetId,
      type: normalizedType,
      confidence: Math.max(0, Math.min(1, Number(input.confidence ?? 0.85))),
      sourceRef: input.sourceRef ?? null,
      validFrom: input.validFrom ?? now,
      validTo: input.validTo ?? null,
      isCurrent,
      createdAt: input.createdAt ?? now,
      updatedAt: input.updatedAt ?? now,
    };

    this.db
      .prepare(
        `INSERT INTO memory_edges (
          id, source_id, target_id, rel_type, confidence, source_ref, valid_from, valid_to, is_current, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        edge.id,
        edge.sourceId,
        edge.targetId,
        edge.type,
        edge.confidence,
        edge.sourceRef,
        edge.validFrom,
        edge.validTo,
        edge.isCurrent ? 1 : 0,
        edge.createdAt,
        edge.updatedAt
      );
    return edge;
  }

  public updateEdge(id: string, patch: UpdateEdgeInput): GraphEdge | null {
    const existing = this.getEdge(id);
    if (!existing) return null;
    const nextType = patch.type !== undefined ? normalizeRelationshipType(String(patch.type)) : existing.type;
    if (!nextType) return null;
    const now = new Date().toISOString();
    const nextIsCurrent = patch.isCurrent !== undefined ? patch.isCurrent : existing.isCurrent;
    const nextValidTo =
      patch.validTo !== undefined
        ? patch.validTo
        : !nextIsCurrent && !existing.validTo
          ? now
          : existing.validTo;
    const updated: GraphEdge = {
      ...existing,
      type: nextType,
      confidence: patch.confidence !== undefined ? Math.max(0, Math.min(1, Number(patch.confidence))) : existing.confidence,
      sourceRef: patch.sourceRef !== undefined ? patch.sourceRef : existing.sourceRef,
      isCurrent: nextIsCurrent,
      validTo: nextValidTo,
      updatedAt: now,
    };
    this.db
      .prepare(
        `UPDATE memory_edges SET
          rel_type = ?, confidence = ?, source_ref = ?, is_current = ?, valid_to = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        updated.type,
        updated.confidence,
        updated.sourceRef,
        updated.isCurrent ? 1 : 0,
        updated.validTo,
        updated.updatedAt,
        id
      );
    return updated;
  }

  public deleteEdge(id: string): boolean {
    const res = this.db.prepare('DELETE FROM memory_edges WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public listEdgesForNode(nodeId: string): GraphEdge[] {
    const rows = this.db
      .prepare('SELECT * FROM memory_edges WHERE source_id = ? OR target_id = ? ORDER BY created_at DESC')
      .all(nodeId, nodeId);
    return rows.map(rowToEdge);
  }

  public listAllEdges(): GraphEdge[] {
    return this.db.prepare('SELECT * FROM memory_edges ORDER BY created_at DESC').all().map(rowToEdge);
  }

  public mergeNodes(keepId: string, mergeId: string): GraphNode | null {
    if (keepId === mergeId) return this.getNode(keepId);
    const keep = this.getNode(keepId);
    const victim = this.getNode(mergeId);
    if (!keep || !victim) return null;

    const mergedTags = [...new Set([...keep.tags, ...victim.tags])];
    const mergedSources = [...new Set([...keep.sources, ...victim.sources])];
    const candidateAliases = [...keep.aliases, ...victim.aliases, victim.name];
    const mergedAliases = candidateAliases.filter((a, idx, arr) => {
      const norm = normalizeAlias(a);
      return Boolean(norm) && norm !== normalizeAlias(keep.name) && arr.findIndex((x) => normalizeAlias(x) === norm) === idx;
    });
    const mergedDesc =
      keep.description.includes(victim.description) || !victim.description
        ? keep.description
        : `${keep.description}\n${victim.description}`.trim();

    this.memoryDb.transaction(() => {
      const victimEdges = this.listEdgesForNode(mergeId);
      for (const edge of victimEdges) {
        const nextSource = edge.sourceId === mergeId ? keepId : edge.sourceId;
        const nextTarget = edge.targetId === mergeId ? keepId : edge.targetId;
        if (nextSource !== nextTarget) {
          this.createEdge({
            sourceId: nextSource,
            targetId: nextTarget,
            type: edge.type,
            confidence: edge.confidence,
            sourceRef: edge.sourceRef,
            validFrom: edge.validFrom,
            validTo: edge.validTo,
            isCurrent: edge.isCurrent,
          });
        }
      }
      this.db
        .prepare('UPDATE research_sources SET saved_to_memory_node_id = ? WHERE saved_to_memory_node_id = ?')
        .run(keepId, mergeId);
      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE memory_nodes SET
            description = ?, tags_json = ?, sources_json = ?, aliases_json = ?,
            evidence_count = ?, confidence = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          mergedDesc,
          JSON.stringify(mergedTags),
          JSON.stringify(mergedSources),
          JSON.stringify(mergedAliases),
          keep.evidenceCount + victim.evidenceCount,
          Math.min(1, Math.max(keep.confidence, victim.confidence) + 0.04),
          now,
          keepId
        );
      this.db.prepare('DELETE FROM memory_embeddings WHERE node_id = ?').run(mergeId);
      this.db.prepare('DELETE FROM memory_aliases WHERE node_id = ?').run(mergeId);
      this.db.prepare('DELETE FROM memory_nodes_fts WHERE id = ?').run(mergeId);
      this.db.prepare('DELETE FROM memory_nodes WHERE id = ?').run(mergeId);
      this.syncNodeAliasesTable(keepId, mergedAliases);
      const updated = this.getNode(keepId);
      if (updated) this.syncNodeFts(updated);
    });

    return this.getNode(keepId);
  }

  public getGraphView(options: {
    limit?: number;
    projectKey?: string;
    memoryKind?: string;
    entityType?: string;
    focusNodeId?: string;
    hops?: number;
    includeOutdated?: boolean;
  } = {}): GraphViewPayload {
    const maxNodes = Math.max(10, Math.min(250, Number(options.limit ?? 80)));
    const totalNodes = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM memory_nodes').get() as { cnt?: number } | undefined)?.cnt ?? 0
    );
    const totalEdges = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM memory_edges').get() as { cnt?: number } | undefined)?.cnt ?? 0
    );

    const projectRows = this.db
      .prepare('SELECT DISTINCT project_key FROM memory_nodes WHERE project_key IS NOT NULL ORDER BY project_key ASC')
      .all();
    const projects = projectRows.map((r) => String(r.project_key));

    const clusterRows = this.db
      .prepare('SELECT entity_type, COUNT(*) AS cnt FROM memory_nodes GROUP BY entity_type ORDER BY cnt DESC')
      .all();
    const clusters = clusterRows.map((r) => ({
      entityType: String(r.entity_type) as GraphEntityType,
      count: Number(r.cnt),
    }));

    let nodes: GraphNode[];
    if (options.focusNodeId && this.getNode(options.focusNodeId)) {
      const visited = this.traverseNeighborhood(options.focusNodeId, options.hops ?? 2, maxNodes);
      nodes = visited.map((v) => v.node);
    } else {
      nodes = this.listNodes({
        projectKey: options.projectKey,
        memoryKind: options.memoryKind,
        entityType: options.entityType,
        includeOutdated: options.includeOutdated,
        limit: maxNodes,
      });
    }

    const idSet = new Set(nodes.map((n) => n.id));
    const edges = this.listAllEdges().filter((e) => idSet.has(e.sourceId) && idSet.has(e.targetId));

    return {
      nodes,
      edges,
      totalNodes,
      totalEdges,
      truncated: nodes.length < totalNodes,
      projects,
      clusters,
    };
  }

  public getNodesByIds(ids: string[]): Map<string, GraphNode> {
    const map = new Map<string, GraphNode>();
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return map;
    const chunkSize = 200;
    for (let i = 0; i < unique.length; i += chunkSize) {
      const chunk = unique.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = this.db
        .prepare(`SELECT * FROM memory_nodes WHERE id IN (${placeholders})`)
        .all(...chunk);
      for (const row of rows) {
        const node = rowToNode(row);
        map.set(node.id, node);
      }
    }
    return map;
  }

  public traverseNeighborhood(
    startNodeId: string,
    maxHops = 2,
    maxNodes = 40,
    options: {
      includeOutdatedEdges?: boolean;
      canTraverseNode?: (node: GraphNode) => boolean;
      asOf?: string;
    } = {}
  ): Array<{ node: GraphNode; hopDistance: number; viaEdge?: RelationshipType }> {
    const safeMaxHops = Math.max(0, Math.min(4, Math.floor(Number(maxHops) || 0)));
    const safeMaxNodes = Math.max(1, Math.min(200, Math.floor(Number(maxNodes) || 40)));
    const start = this.getNode(startNodeId);
    if (!start) return [];

    const allEdges = this.listAllEdges().filter((edge) => {
      if (!options.includeOutdatedEdges && !edge.isCurrent) return false;
      if (options.asOf) {
        const t = new Date(options.asOf).getTime();
        if (new Date(edge.validFrom).getTime() > t) return false;
        if (edge.validTo && new Date(edge.validTo).getTime() < t) return false;
      }
      return true;
    });

    const adjacency = new Map<string, Array<{ neighbor: string; type: RelationshipType }>>();
    const allReferencedIds = new Set<string>([startNodeId]);
    for (const edge of allEdges) {
      if (!adjacency.has(edge.sourceId)) adjacency.set(edge.sourceId, []);
      if (!adjacency.has(edge.targetId)) adjacency.set(edge.targetId, []);
      adjacency.get(edge.sourceId)!.push({ neighbor: edge.targetId, type: edge.type });
      adjacency.get(edge.targetId)!.push({ neighbor: edge.sourceId, type: edge.type });
      allReferencedIds.add(edge.sourceId);
      allReferencedIds.add(edge.targetId);
    }

    const nodeCache = this.getNodesByIds([...allReferencedIds]);
    const visited = new Map<string, { hop: number; via?: RelationshipType }>();
    const queue: Array<{ id: string; hop: number }> = [{ id: startNodeId, hop: 0 }];
    visited.set(startNodeId, { hop: 0 });

    while (queue.length > 0 && visited.size < safeMaxNodes) {
      const current = queue.shift()!;
      if (current.hop >= safeMaxHops) continue;
      for (const next of adjacency.get(current.id) ?? []) {
        if (visited.has(next.neighbor)) continue;
        const neighborNode = nodeCache.get(next.neighbor);
        if (!neighborNode) continue;
        // Enforce access/privacy checks before traversing through intermediate nodes
        if (options.canTraverseNode && !options.canTraverseNode(neighborNode)) continue;
        visited.set(next.neighbor, { hop: current.hop + 1, via: next.type });
        queue.push({ id: next.neighbor, hop: current.hop + 1 });
        if (visited.size >= safeMaxNodes) break;
      }
    }

    const results: Array<{ node: GraphNode; hopDistance: number; viaEdge?: RelationshipType }> = [];
    for (const [id, info] of visited.entries()) {
      const node = nodeCache.get(id);
      if (node) {
        results.push({ node, hopDistance: info.hop, viaEdge: info.via });
      }
    }
    return results.sort((a, b) => a.hopDistance - b.hopDistance);
  }

  public findShortestPath(
    sourceId: string,
    targetId: string,
    maxDepth = 6,
    options: { includeOutdatedEdges?: boolean } = {}
  ): { nodeIds: string[]; edgeIds: string[] } {
    if (sourceId === targetId) return { nodeIds: [sourceId], edgeIds: [] };
    const safeMaxDepth = Math.max(1, Math.min(8, Math.floor(Number(maxDepth) || 6)));
    const edges = this.listAllEdges().filter((e) => options.includeOutdatedEdges || e.isCurrent);
    const adj = new Map<string, Array<{ next: string; edgeId: string }>>();
    for (const e of edges) {
      if (!adj.has(e.sourceId)) adj.set(e.sourceId, []);
      if (!adj.has(e.targetId)) adj.set(e.targetId, []);
      adj.get(e.sourceId)!.push({ next: e.targetId, edgeId: e.id });
      adj.get(e.targetId)!.push({ next: e.sourceId, edgeId: e.id });
    }

    const prev = new Map<string, { from: string; edgeId: string }>();
    const visited = new Set<string>([sourceId]);
    const queue: Array<{ id: string; depth: number }> = [{ id: sourceId, depth: 0 }];

    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur.depth >= safeMaxDepth) continue;
      for (const link of adj.get(cur.id) ?? []) {
        if (visited.has(link.next)) continue;
        visited.add(link.next);
        prev.set(link.next, { from: cur.id, edgeId: link.edgeId });
        if (link.next === targetId) {
          const nodeIds = [targetId];
          const edgeIds: string[] = [];
          let walker = targetId;
          while (prev.has(walker)) {
            const step = prev.get(walker)!;
            edgeIds.unshift(step.edgeId);
            nodeIds.unshift(step.from);
            walker = step.from;
          }
          return { nodeIds, edgeIds };
        }
        queue.push({ id: link.next, depth: cur.depth + 1 });
      }
    }

    return { nodeIds: [], edgeIds: [] };
  }

  public getOverview(): MemoryOverview {
    const nodes = this.db
      .prepare('SELECT memory_kind, status, is_current, project_key, expires_at FROM memory_nodes')
      .all();
    const byKind: Record<GraphMemoryKind, number> = {
      episodic: 0,
      semantic: 0,
      procedural: 0,
      preference: 0,
      project: 0,
      working: 0,
    };
    const byStatus: Record<EpistemicStatus, number> = {
      confirmed: 0,
      inferred: 0,
      temporary: 0,
      uncertain: 0,
      outdated: 0,
      external_research: 0,
    };
    const projectSet = new Set<string>();
    let currentNodes = 0;
    let outdatedNodes = 0;
    let expiredNodes = 0;
    const nowMs = Date.now();

    for (const r of nodes) {
      const kind = String(r.memory_kind) as GraphMemoryKind;
      const status = String(r.status) as EpistemicStatus;
      if (kind in byKind) byKind[kind] += 1;
      if (status in byStatus) byStatus[status] += 1;
      if (r.is_current) currentNodes += 1;
      else outdatedNodes += 1;
      if (r.expires_at) {
        const expMs = Date.parse(String(r.expires_at));
        if (Number.isFinite(expMs) && expMs <= nowMs) expiredNodes += 1;
      }
      if (r.project_key) projectSet.add(String(r.project_key));
    }

    const totalEdges = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM memory_edges').get() as { cnt?: number } | undefined)?.cnt ?? 0
    );
    const openContradictions = Number(
      (
        this.db
          .prepare("SELECT COUNT(*) AS cnt FROM memory_contradictions WHERE status = 'open'")
          .get() as { cnt?: number } | undefined
      )?.cnt ?? 0
    );
    const externalSources = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM research_sources').get() as { cnt?: number } | undefined)?.cnt ?? 0
    );
    const embeddingsCount = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM memory_embeddings').get() as { cnt?: number } | undefined)?.cnt ?? 0
    );
    const auditEventsCount = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM memory_access_audit').get() as { cnt?: number } | undefined)?.cnt ?? 0
    );
    const integrity = this.memoryDb.checkIntegrity();

    return {
      engine: 'sqlite-fts5',
      schemaVersion: CURRENT_SCHEMA_VERSION,
      dbPath: this.memoryDb.dbPath,
      totalNodes: nodes.length,
      currentNodes,
      outdatedNodes,
      expiredNodes,
      totalEdges,
      openContradictions,
      externalSources,
      workingItems: byKind.working,
      embeddingsCount,
      auditEventsCount,
      byKind,
      byStatus,
      projects: [...projectSet].sort(),
      lastConsolidationAt: this.memoryDb.getMeta('last_consolidation_at'),
      lastIntegrityOk: integrity.ok,
    };
  }

  public listContradictions(): MemoryContradiction[] {
    return this.db
      .prepare('SELECT * FROM memory_contradictions ORDER BY detected_at DESC')
      .all()
      .map(rowToContradiction);
  }

  public exportBundle(): {
    version: number;
    exportedAt: string;
    nodes: GraphNode[];
    edges: GraphEdge[];
    contradictions: MemoryContradiction[];
  } {
    return {
      version: CURRENT_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      nodes: this.listNodes({ limit: 2000, includeOutdated: true }),
      edges: this.listAllEdges(),
      contradictions: this.listContradictions(),
    };
  }

  public importBundle(
    bundle: {
      nodes?: Partial<GraphNode>[];
      edges?: Partial<GraphEdge>[];
      contradictions?: Partial<MemoryContradiction>[];
    },
    actor = 'import'
  ): { nodesAdded: number; edgesAdded: number; contradictionsAdded: number; skipped: number } {
    let nodesAdded = 0;
    let edgesAdded = 0;
    let contradictionsAdded = 0;
    let skipped = 0;
    const MAX_NODES = 1000;
    const MAX_EDGES = 3000;
    const MAX_CONTRADICTIONS = 500;
    const rawNodes = Array.isArray(bundle.nodes) ? bundle.nodes.slice(0, MAX_NODES) : [];
    const rawEdges = Array.isArray(bundle.edges) ? bundle.edges.slice(0, MAX_EDGES) : [];
    const rawCtrs = Array.isArray(bundle.contradictions) ? bundle.contradictions.slice(0, MAX_CONTRADICTIONS) : [];

    this.memoryDb.transaction(() => {
      for (const n of rawNodes) {
        if (!n || typeof n !== 'object' || typeof n.name !== 'string' || !n.name.trim()) {
          skipped += 1;
          continue;
        }
        const entityType =
          n.entityType && VALID_ENTITY_TYPES.has(n.entityType) ? n.entityType : 'fact';
        const memoryKind =
          n.memoryKind && VALID_MEMORY_KINDS.has(n.memoryKind) ? n.memoryKind : 'semantic';
        const status =
          n.status && VALID_EPISTEMIC_STATUSES.has(n.status) ? n.status : 'inferred';
        const privacy =
          n.privacy && VALID_PRIVACY_CLASSES.has(n.privacy) ? n.privacy : 'personal';
        const safeId = typeof n.id === 'string' && n.id.trim() ? n.id.trim().slice(0, 120) : undefined;
        if (safeId && this.getNode(safeId)) {
          skipped += 1;
          continue;
        }
        this.createNode({
          id: safeId,
          entityType,
          memoryKind,
          name: n.name.trim().slice(0, 160),
          canonicalKey: typeof n.canonicalKey === 'string' ? n.canonicalKey.slice(0, 120) : undefined,
          aliases: Array.isArray(n.aliases)
            ? n.aliases.filter((a): a is string => typeof a === 'string').slice(0, 20)
            : [],
          description: typeof n.description === 'string' ? n.description.slice(0, 4000) : '',
          projectKey: typeof n.projectKey === 'string' ? n.projectKey.trim().slice(0, 80) || null : null,
          properties: isPlainSafeObject(n.properties) ? n.properties : {},
          status,
          privacy,
          confidence: clamp01(n.confidence, 0.75),
          sources: Array.isArray(n.sources)
            ? n.sources.filter((s): s is string => typeof s === 'string').slice(0, 20)
            : ['import'],
          tags: Array.isArray(n.tags)
            ? n.tags.filter((t): t is string => typeof t === 'string').slice(0, 25)
            : [],
          validFrom: typeof n.validFrom === 'string' ? n.validFrom : undefined,
          validTo: typeof n.validTo === 'string' ? n.validTo : null,
          learnedAt: typeof n.learnedAt === 'string' ? n.learnedAt : undefined,
          updatedAt: typeof n.updatedAt === 'string' ? n.updatedAt : undefined,
          isCurrent: typeof n.isCurrent === 'boolean' ? n.isCurrent : undefined,
          evidenceCount:
            typeof n.evidenceCount === 'number' && Number.isFinite(n.evidenceCount)
              ? Math.max(1, Math.min(1000, Math.floor(n.evidenceCount)))
              : undefined,
          supersedesId: typeof n.supersedesId === 'string' ? n.supersedesId : null,
          freshnessDays:
            typeof n.freshnessDays === 'number' && Number.isFinite(n.freshnessDays) && n.freshnessDays > 0
              ? Math.round(n.freshnessDays)
              : null,
          importance: clamp01(n.importance, 0.6),
          expiresAt: typeof n.expiresAt === 'string' ? n.expiresAt : null,
        });
        nodesAdded += 1;
      }
      for (const e of rawEdges) {
        if (!e || typeof e !== 'object' || typeof e.sourceId !== 'string' || typeof e.targetId !== 'string' || typeof e.type !== 'string') {
          skipped += 1;
          continue;
        }
        const relType = normalizeRelationshipType(e.type);
        if (!relType || e.sourceId === e.targetId) {
          skipped += 1;
          continue;
        }
        if (
          this.createEdge({
            id: typeof e.id === 'string' && e.id.trim() ? e.id.trim().slice(0, 120) : undefined,
            sourceId: e.sourceId,
            targetId: e.targetId,
            type: relType,
            confidence: clamp01(e.confidence, 0.8),
            sourceRef: typeof e.sourceRef === 'string' ? e.sourceRef.slice(0, 200) : 'import',
            validFrom: typeof e.validFrom === 'string' ? e.validFrom : undefined,
            validTo: typeof e.validTo === 'string' ? e.validTo : null,
            isCurrent: typeof e.isCurrent === 'boolean' ? e.isCurrent : undefined,
            createdAt: typeof e.createdAt === 'string' ? e.createdAt : undefined,
            updatedAt: typeof e.updatedAt === 'string' ? e.updatedAt : undefined,
          })
        ) {
          edgesAdded += 1;
        } else {
          skipped += 1;
        }
      }
      const insCtr = this.db.prepare(`
        INSERT OR IGNORE INTO memory_contradictions (
          id, existing_node_id, existing_value, proposed_node_id, proposed_value,
          subject_name, reason, status, detected_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const validCtrStatuses = new Set(['open', 'kept-existing', 'accepted-new', 'preserved-both']);
      for (const c of rawCtrs) {
        if (!c || typeof c !== 'object' || typeof c.existingNodeId !== 'string' || !this.getNode(c.existingNodeId)) {
          skipped += 1;
          continue;
        }
        const proposedOk = typeof c.proposedNodeId === 'string' && this.getNode(c.proposedNodeId) ? c.proposedNodeId : null;
        const now = new Date().toISOString();
        const ctrStatus = typeof c.status === 'string' && validCtrStatuses.has(c.status) ? c.status : 'open';
        const res = insCtr.run(
          typeof c.id === 'string' && c.id.trim() ? c.id.trim().slice(0, 120) : `ctr-${crypto.randomUUID().slice(0, 8)}`,
          c.existingNodeId,
          typeof c.existingValue === 'string' ? c.existingValue.slice(0, 2000) : '',
          proposedOk,
          typeof c.proposedValue === 'string' ? c.proposedValue.slice(0, 2000) : '',
          typeof c.subjectName === 'string' ? c.subjectName.slice(0, 160) : 'Unknown',
          typeof c.reason === 'string' ? c.reason.slice(0, 500) : 'Imported contradiction record.',
          ctrStatus,
          typeof c.detectedAt === 'string' ? c.detectedAt : now,
          typeof c.resolvedAt === 'string' ? c.resolvedAt : null
        );
        if (Number(res.changes) > 0) contradictionsAdded += 1;
      }
    });
    this.logAccessAudit({
      actor,
      action: 'graph_import',
      detail: `Imported ${nodesAdded} node(s), ${edgesAdded} edge(s), ${contradictionsAdded} contradiction(s); skipped ${skipped}.`,
    });
    return { nodesAdded, edgesAdded, contradictionsAdded, skipped };
  }

  public clearAll(options: { includeResearch?: boolean; actor?: string } = {}): void {
    this.memoryDb.transaction(() => {
      this.db.exec('UPDATE research_sources SET saved_to_memory_node_id = NULL;');
      this.db.exec('DELETE FROM memory_embeddings;');
      this.db.exec('DELETE FROM memory_aliases;');
      this.db.exec('DELETE FROM memory_edges;');
      this.db.exec('DELETE FROM memory_nodes_fts;');
      this.db.exec('DELETE FROM memory_nodes;');
      this.db.exec('DELETE FROM memory_contradictions;');
      if (options.includeResearch) {
        this.db.exec('DELETE FROM research_reports;');
        this.db.exec('DELETE FROM research_sources;');
        this.db.exec('DELETE FROM research_jobs;');
        this.db.exec('DELETE FROM search_cache;');
      }
      this.memoryDb.setMeta('graph_seeded_v1', '1');
    });
    this.logAccessAudit({
      actor: options.actor ?? 'user',
      action: 'memory_clear_all',
      detail: `Cleared graph memory (includeResearch=${Boolean(options.includeResearch)}).`,
    });
  }
}
