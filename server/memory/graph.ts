import crypto from 'node:crypto';
import type {
  EpistemicStatus,
  GraphEdge,
  GraphEntityType,
  GraphMemoryKind,
  GraphNode,
  GraphViewPayload,
  MemoryContradiction,
  MemoryOverview,
  PrivacyClass,
  RelationshipType,
} from '../../src/shared/types';
import { MemoryDatabase } from './db';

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
  };
}

export function rowToEdge(row: Record<string, unknown>): GraphEdge {
  return {
    id: String(row.id),
    sourceId: String(row.source_id),
    targetId: String(row.target_id),
    type: String(row.rel_type) as RelationshipType,
    confidence: Number(row.confidence ?? 0.8),
    sourceRef: row.source_ref ? String(row.source_ref) : null,
    validFrom: String(row.valid_from),
    validTo: row.valid_to ? String(row.valid_to) : null,
    createdAt: String(row.created_at),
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
  description?: string;
  projectKey?: string | null;
  properties?: Record<string, string | number | boolean | null>;
  status?: EpistemicStatus;
  privacy?: PrivacyClass;
  confidence?: number;
  sources?: string[];
  tags?: string[];
  validFrom?: string;
  supersedesId?: string | null;
  freshnessDays?: number | null;
}

export interface UpdateNodeInput {
  name?: string;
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
      .run(node.id, node.name, node.description, node.tags.join(' '), node.projectKey ?? '');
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
    const norm = name.trim().toLowerCase();
    if (!norm) return null;
    if (projectKey) {
      const scoped = this.db
        .prepare('SELECT * FROM memory_nodes WHERE LOWER(name) = ? AND project_key = ? AND is_current = 1 LIMIT 1')
        .get(norm, projectKey);
      if (scoped) return rowToNode(scoped);
    }
    const row = this.db
      .prepare('SELECT * FROM memory_nodes WHERE LOWER(name) = ? AND is_current = 1 LIMIT 1')
      .get(norm);
    return row ? rowToNode(row) : null;
  }

  public createNode(input: CreateNodeInput): GraphNode {
    const now = new Date().toISOString();
    const node: GraphNode = {
      id: input.id || `node-${crypto.randomUUID().slice(0, 8)}`,
      entityType: input.entityType,
      memoryKind: input.memoryKind,
      name: input.name.trim(),
      description: (input.description ?? '').trim(),
      projectKey: input.projectKey?.trim() || null,
      properties: input.properties ?? {},
      status: input.status ?? 'confirmed',
      privacy: input.privacy ?? 'personal',
      confidence: Math.max(0, Math.min(1, Number(input.confidence ?? 0.85))),
      sources: input.sources ?? ['user'],
      tags: [...new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))],
      validFrom: input.validFrom ?? now,
      validTo: null,
      learnedAt: now,
      updatedAt: now,
      isCurrent: input.status !== 'outdated',
      supersedesId: input.supersedesId ?? null,
      evidenceCount: 1,
      freshnessDays: input.freshnessDays ?? null,
    };

    this.memoryDb.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO memory_nodes (
            id, entity_type, memory_kind, name, description, project_key, properties_json,
            status, privacy, confidence, sources_json, tags_json,
            valid_from, valid_to, learned_at, updated_at, is_current, supersedes_id, evidence_count, freshness_days
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          node.id,
          node.entityType,
          node.memoryKind,
          node.name,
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
          node.freshnessDays
        );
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

    const updated: GraphNode = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      description: patch.description !== undefined ? patch.description.trim() : existing.description,
      entityType: patch.entityType ?? existing.entityType,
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
      updatedAt: now,
    };

    this.memoryDb.transaction(() => {
      this.db
        .prepare(
          `UPDATE memory_nodes SET
            entity_type = ?, memory_kind = ?, name = ?, description = ?, project_key = ?,
            properties_json = ?, status = ?, privacy = ?, confidence = ?, tags_json = ?,
            is_current = ?, valid_to = ?, freshness_days = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          updated.entityType,
          updated.memoryKind,
          updated.name,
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
          updated.updatedAt,
          id
        );
      this.syncNodeFts(updated);
    });

    return updated;
  }

  public deleteNode(id: string): boolean {
    let deleted = false;
    this.memoryDb.transaction(() => {
      this.db.prepare('DELETE FROM memory_nodes_fts WHERE id = ?').run(id);
      const res = this.db.prepare('DELETE FROM memory_nodes WHERE id = ?').run(id);
      deleted = Number(res.changes) > 0;
    });
    return deleted;
  }

  public deleteProject(projectKey: string): number {
    const key = projectKey.trim();
    if (!key) return 0;
    let removed = 0;
    this.memoryDb.transaction(() => {
      const rows = this.db.prepare('SELECT id FROM memory_nodes WHERE project_key = ?').all(key);
      for (const row of rows) {
        const id = String(row.id);
        this.db.prepare('DELETE FROM memory_nodes_fts WHERE id = ?').run(id);
      }
      const res = this.db.prepare('DELETE FROM memory_nodes WHERE project_key = ?').run(key);
      removed = Number(res.changes);
    });
    return removed;
  }

  public createEdge(input: {
    sourceId: string;
    targetId: string;
    type: RelationshipType;
    confidence?: number;
    sourceRef?: string | null;
  }): GraphEdge | null {
    if (input.sourceId === input.targetId) return null;
    if (!this.getNode(input.sourceId) || !this.getNode(input.targetId)) return null;

    const existing = this.db
      .prepare(
        'SELECT * FROM memory_edges WHERE source_id = ? AND target_id = ? AND rel_type = ? LIMIT 1'
      )
      .get(input.sourceId, input.targetId, input.type);
    if (existing) return rowToEdge(existing);

    const now = new Date().toISOString();
    const edge: GraphEdge = {
      id: `edge-${crypto.randomUUID().slice(0, 8)}`,
      sourceId: input.sourceId,
      targetId: input.targetId,
      type: input.type,
      confidence: Math.max(0, Math.min(1, Number(input.confidence ?? 0.85))),
      sourceRef: input.sourceRef ?? null,
      validFrom: now,
      validTo: null,
      createdAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO memory_edges (
          id, source_id, target_id, rel_type, confidence, source_ref, valid_from, valid_to, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(
        edge.id,
        edge.sourceId,
        edge.targetId,
        edge.type,
        edge.confidence,
        edge.sourceRef,
        edge.validFrom,
        edge.createdAt
      );
    return edge;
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
          });
        }
      }
      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE memory_nodes SET
            description = ?, tags_json = ?, sources_json = ?,
            evidence_count = ?, confidence = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          mergedDesc,
          JSON.stringify(mergedTags),
          JSON.stringify(mergedSources),
          keep.evidenceCount + victim.evidenceCount,
          Math.min(1, Math.max(keep.confidence, victim.confidence) + 0.04),
          now,
          keepId
        );
      this.db.prepare('DELETE FROM memory_nodes_fts WHERE id = ?').run(mergeId);
      this.db.prepare('DELETE FROM memory_nodes WHERE id = ?').run(mergeId);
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

  public traverseNeighborhood(
    startNodeId: string,
    maxHops = 2,
    maxNodes = 40
  ): Array<{ node: GraphNode; hopDistance: number; viaEdge?: RelationshipType }> {
    const start = this.getNode(startNodeId);
    if (!start) return [];

    const allEdges = this.listAllEdges();
    const adjacency = new Map<string, Array<{ neighbor: string; type: RelationshipType }>>();
    for (const edge of allEdges) {
      if (!adjacency.has(edge.sourceId)) adjacency.set(edge.sourceId, []);
      if (!adjacency.has(edge.targetId)) adjacency.set(edge.targetId, []);
      adjacency.get(edge.sourceId)!.push({ neighbor: edge.targetId, type: edge.type });
      adjacency.get(edge.targetId)!.push({ neighbor: edge.sourceId, type: edge.type });
    }

    const visited = new Map<string, { hop: number; via?: RelationshipType }>();
    const queue: Array<{ id: string; hop: number }> = [{ id: startNodeId, hop: 0 }];
    visited.set(startNodeId, { hop: 0 });

    while (queue.length > 0 && visited.size < maxNodes) {
      const current = queue.shift()!;
      if (current.hop >= maxHops) continue;
      for (const next of adjacency.get(current.id) ?? []) {
        if (!visited.has(next.neighbor)) {
          visited.set(next.neighbor, { hop: current.hop + 1, via: next.type });
          queue.push({ id: next.neighbor, hop: current.hop + 1 });
          if (visited.size >= maxNodes) break;
        }
      }
    }

    const results: Array<{ node: GraphNode; hopDistance: number; viaEdge?: RelationshipType }> = [];
    for (const [id, info] of visited.entries()) {
      const node = this.getNode(id);
      if (node) {
        results.push({ node, hopDistance: info.hop, viaEdge: info.via });
      }
    }
    return results.sort((a, b) => a.hopDistance - b.hopDistance);
  }

  public findShortestPath(
    sourceId: string,
    targetId: string,
    maxDepth = 6
  ): { nodeIds: string[]; edgeIds: string[] } {
    if (sourceId === targetId) return { nodeIds: [sourceId], edgeIds: [] };
    const edges = this.listAllEdges();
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
      if (cur.depth >= maxDepth) continue;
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
    const nodes = this.db.prepare('SELECT memory_kind, status, is_current, project_key FROM memory_nodes').all();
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

    for (const r of nodes) {
      const kind = String(r.memory_kind) as GraphMemoryKind;
      const status = String(r.status) as EpistemicStatus;
      if (kind in byKind) byKind[kind] += 1;
      if (status in byStatus) byStatus[status] += 1;
      if (r.is_current) currentNodes += 1;
      else outdatedNodes += 1;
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
    const integrity = this.memoryDb.checkIntegrity();

    return {
      engine: 'sqlite-fts5',
      schemaVersion: 1,
      dbPath: this.memoryDb.dbPath,
      totalNodes: nodes.length,
      currentNodes,
      outdatedNodes,
      totalEdges,
      openContradictions,
      externalSources,
      workingItems: byKind.working,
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
      version: 1,
      exportedAt: new Date().toISOString(),
      nodes: this.listNodes({ limit: 2000, includeOutdated: true }),
      edges: this.listAllEdges(),
      contradictions: this.listContradictions(),
    };
  }

  public importBundle(bundle: {
    nodes?: Partial<GraphNode>[];
    edges?: Partial<GraphEdge>[];
  }): { nodesAdded: number; edgesAdded: number } {
    let nodesAdded = 0;
    let edgesAdded = 0;
    this.memoryDb.transaction(() => {
      for (const n of bundle.nodes ?? []) {
        if (!n || !n.name) continue;
        if (n.id && this.getNode(n.id)) continue;
        this.createNode({
          id: n.id,
          entityType: n.entityType ?? 'fact',
          memoryKind: n.memoryKind ?? 'semantic',
          name: n.name,
          description: n.description ?? '',
          projectKey: n.projectKey ?? null,
          properties: n.properties ?? {},
          status: n.status ?? 'confirmed',
          privacy: n.privacy ?? 'personal',
          confidence: n.confidence ?? 0.8,
          sources: n.sources ?? ['import'],
          tags: n.tags ?? [],
          freshnessDays: n.freshnessDays ?? null,
        });
        nodesAdded += 1;
      }
      for (const e of bundle.edges ?? []) {
        if (!e || !e.sourceId || !e.targetId || !e.type) continue;
        if (this.createEdge({
          sourceId: e.sourceId,
          targetId: e.targetId,
          type: e.type,
          confidence: e.confidence ?? 0.8,
          sourceRef: e.sourceRef ?? 'import',
        })) {
          edgesAdded += 1;
        }
      }
    });
    return { nodesAdded, edgesAdded };
  }

  public clearAll(): void {
    this.memoryDb.transaction(() => {
      this.db.exec('DELETE FROM memory_edges;');
      this.db.exec('DELETE FROM memory_nodes_fts;');
      this.db.exec('DELETE FROM memory_nodes;');
      this.db.exec('DELETE FROM memory_contradictions;');
      this.memoryDb.setMeta('graph_seeded_v1', '1');
    });
  }
}
