import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from '../store';
import type { OpenJarvisState } from '../../src/shared/types';

export const CURRENT_SCHEMA_VERSION = 1;

export interface MemoryDatabaseOptions {
  dbPath?: string;
}

export class MemoryDatabase {
  public readonly dbPath: string;
  public readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(options: MemoryDatabaseOptions = {}) {
    const resolvedDir = options.dbPath ? path.dirname(path.resolve(options.dbPath)) : DATA_DIR;
    if (options.dbPath !== ':memory:' && !fs.existsSync(resolvedDir)) {
      fs.mkdirSync(resolvedDir, { recursive: true });
    }
    this.dbPath = options.dbPath === ':memory:' ? ':memory:' : path.resolve(options.dbPath ?? path.join(DATA_DIR, 'jarvis-memory.sqlite'));
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    if (this.dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
    }
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const row = this.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as
      | { v?: number | null }
      | undefined;
    const current = Number(row?.v ?? 0);

    if (current < 1) {
      this.transaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS memory_nodes (
            id TEXT PRIMARY KEY,
            entity_type TEXT NOT NULL,
            memory_kind TEXT NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            project_key TEXT,
            properties_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'confirmed',
            privacy TEXT NOT NULL DEFAULT 'personal',
            confidence REAL NOT NULL DEFAULT 0.85,
            sources_json TEXT NOT NULL DEFAULT '[]',
            tags_json TEXT NOT NULL DEFAULT '[]',
            valid_from TEXT NOT NULL,
            valid_to TEXT,
            learned_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            is_current INTEGER NOT NULL DEFAULT 1,
            supersedes_id TEXT,
            evidence_count INTEGER NOT NULL DEFAULT 1,
            freshness_days INTEGER
          );

          CREATE INDEX IF NOT EXISTS idx_nodes_type ON memory_nodes(entity_type);
          CREATE INDEX IF NOT EXISTS idx_nodes_kind ON memory_nodes(memory_kind);
          CREATE INDEX IF NOT EXISTS idx_nodes_project ON memory_nodes(project_key);
          CREATE INDEX IF NOT EXISTS idx_nodes_current ON memory_nodes(is_current);
          CREATE INDEX IF NOT EXISTS idx_nodes_name_lower ON memory_nodes(LOWER(name));

          CREATE TABLE IF NOT EXISTS memory_edges (
            id TEXT PRIMARY KEY,
            source_id TEXT NOT NULL,
            target_id TEXT NOT NULL,
            rel_type TEXT NOT NULL,
            confidence REAL NOT NULL DEFAULT 0.85,
            source_ref TEXT,
            valid_from TEXT NOT NULL,
            valid_to TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (source_id) REFERENCES memory_nodes(id) ON DELETE CASCADE,
            FOREIGN KEY (target_id) REFERENCES memory_nodes(id) ON DELETE CASCADE
          );

          CREATE INDEX IF NOT EXISTS idx_edges_source ON memory_edges(source_id);
          CREATE INDEX IF NOT EXISTS idx_edges_target ON memory_edges(target_id);
          CREATE INDEX IF NOT EXISTS idx_edges_type ON memory_edges(rel_type);

          CREATE TABLE IF NOT EXISTS memory_contradictions (
            id TEXT PRIMARY KEY,
            existing_node_id TEXT NOT NULL,
            existing_value TEXT NOT NULL,
            proposed_node_id TEXT,
            proposed_value TEXT NOT NULL,
            subject_name TEXT NOT NULL,
            reason TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'open',
            detected_at TEXT NOT NULL,
            resolved_at TEXT
          );

          CREATE VIRTUAL TABLE IF NOT EXISTS memory_nodes_fts USING fts5(
            id UNINDEXED,
            name,
            description,
            tags,
            project_key
          );

          CREATE TABLE IF NOT EXISTS memory_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS search_providers (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            priority INTEGER NOT NULL,
            endpoint TEXT NOT NULL DEFAULT '',
            requires_api_key INTEGER NOT NULL DEFAULT 0,
            paid_possible INTEGER NOT NULL DEFAULT 0,
            env_var_name TEXT,
            last_status TEXT NOT NULL DEFAULT 'unknown',
            last_check_at TEXT,
            last_error TEXT
          );

          CREATE TABLE IF NOT EXISTS search_cache (
            cache_key TEXT PRIMARY KEY,
            provider_id TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS research_sources (
            id TEXT PRIMARY KEY,
            url TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            domain TEXT NOT NULL,
            publisher TEXT NOT NULL,
            published_at TEXT,
            updated_at TEXT,
            retrieved_at TEXT NOT NULL,
            provider TEXT NOT NULL,
            quality_tier TEXT NOT NULL,
            confidence REAL NOT NULL,
            excerpt TEXT NOT NULL,
            content_text TEXT NOT NULL,
            tables_json TEXT NOT NULL DEFAULT '[]',
            injection_flags_json TEXT NOT NULL DEFAULT '[]',
            inaccessible_reason TEXT,
            saved_to_memory_node_id TEXT
          );

          CREATE TABLE IF NOT EXISTS research_reports (
            id TEXT PRIMARY KEY,
            query TEXT NOT NULL,
            report_json TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
        `);

        this.db
          .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
          .run(1, new Date().toISOString());

        // Default modular search providers (never stores raw API keys in SQLite)
        const insertProvider = this.db.prepare(`
          INSERT OR IGNORE INTO search_providers
            (id, name, enabled, priority, endpoint, requires_api_key, paid_possible, env_var_name)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        insertProvider.run(
          'searxng',
          'SearXNG (Self-Hosted)',
          1,
          1,
          (process.env.SEARXNG_URL || '').trim(),
          0,
          0,
          'SEARXNG_URL'
        );
        insertProvider.run(
          'wikipedia',
          'Wikipedia Open API',
          1,
          2,
          'https://en.wikipedia.org',
          0,
          0,
          null
        );
        insertProvider.run(
          'brave',
          'Brave Search API',
          1,
          3,
          'https://api.search.brave.com/res/v1/web/search',
          1,
          1,
          'BRAVE_SEARCH_API_KEY'
        );
        insertProvider.run(
          'tavily',
          'Tavily Research API',
          1,
          4,
          'https://api.tavily.com/search',
          1,
          1,
          'TAVILY_API_KEY'
        );
      });
    }
  }

  public transaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      const sp = `sp_${this.txDepth}`;
      this.txDepth += 1;
      this.db.exec(`SAVEPOINT ${sp};`);
      try {
        const result = fn();
        this.db.exec(`RELEASE SAVEPOINT ${sp};`);
        return result;
      } catch (err) {
        try {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${sp};`);
          this.db.exec(`RELEASE SAVEPOINT ${sp};`);
        } catch {
          // Ignore savepoint rollback errors
        }
        throw err;
      } finally {
        this.txDepth -= 1;
      }
    }

    this.txDepth = 1;
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors if transaction already ended
      }
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  public getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM memory_meta WHERE key = ?').get(key) as
      | { value?: string }
      | undefined;
    return row?.value ?? null;
  }

  public setMeta(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO memory_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run(key, value);
  }

  public checkIntegrity(): { ok: boolean; detail: string } {
    try {
      const check = this.db.prepare('PRAGMA integrity_check;').get() as
        | Record<string, unknown>
        | undefined;
      const value = check ? String(Object.values(check)[0] ?? '') : 'unknown';
      const orphanEdges = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM memory_edges e
           LEFT JOIN memory_nodes s ON s.id = e.source_id
           LEFT JOIN memory_nodes t ON t.id = e.target_id
           WHERE s.id IS NULL OR t.id IS NULL`
        )
        .get() as { cnt?: number } | undefined;
      const orphans = Number(orphanEdges?.cnt ?? 0);
      const ok = value === 'ok' && orphans === 0;
      return {
        ok,
        detail: ok
          ? 'SQLite integrity OK · 0 orphan relationships'
          : `integrity=${value}, orphan_edges=${orphans}`,
      };
    } catch (err) {
      return {
        ok: false,
        detail: err instanceof Error ? err.message : 'Integrity check failed.',
      };
    }
  }

  public backupTo(targetPath: string): string {
    if (this.dbPath === ':memory:') {
      throw new Error('Cannot file-backup an in-memory database.');
    }
    const resolvedTarget = path.resolve(targetPath);
    const parent = path.dirname(resolvedTarget);
    if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
    // Flush WAL checkpoint before copying
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    fs.copyFileSync(this.dbPath, resolvedTarget);
    return resolvedTarget;
  }

  public close(): void {
    this.db.close();
  }
}

export function deriveProjectKey(text: string): string | null {
  const lower = text.toLowerCase();
  if (/(ender|creality|3d print|impressora|orca|nebula|filament|gcode)/.test(lower)) {
    return 'ender-3-v3-ke';
  }
  if (/(android|companion|qr pair|tailscale|wireguard)/.test(lower)) {
    return 'jarvis-android';
  }
  if (/(jarvis|ollama|rtx 3060|whisper|piper|electron|windows\.exe)/.test(lower)) {
    return 'jarvis-core';
  }
  return null;
}

export function hydrateInitialGraphFromState(
  memoryDb: MemoryDatabase,
  state: OpenJarvisState
): boolean {
  const alreadySeeded = memoryDb.getMeta('graph_seeded_v1');
  if (alreadySeeded === '1') return false;

  const existingCountRow = memoryDb.db
    .prepare('SELECT COUNT(*) AS cnt FROM memory_nodes')
    .get() as { cnt?: number } | undefined;
  if (Number(existingCountRow?.cnt ?? 0) > 0) {
    memoryDb.setMeta('graph_seeded_v1', '1');
    return false;
  }

  const now = new Date().toISOString();
  const hw = state.routingConfig.hardwareProfile;

  const insertNode = memoryDb.db.prepare(`
    INSERT OR IGNORE INTO memory_nodes (
      id, entity_type, memory_kind, name, description, project_key, properties_json,
      status, privacy, confidence, sources_json, tags_json,
      valid_from, valid_to, learned_at, updated_at, is_current, supersedes_id, evidence_count, freshness_days
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 1, NULL, 1, ?)
  `);
  const insertFts = memoryDb.db.prepare(
    'INSERT INTO memory_nodes_fts (id, name, description, tags, project_key) VALUES (?, ?, ?, ?, ?)'
  );
  const insertEdge = memoryDb.db.prepare(`
    INSERT OR IGNORE INTO memory_edges (
      id, source_id, target_id, rel_type, confidence, source_ref, valid_from, valid_to, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `);

  const addSeedNode = (node: {
    id: string;
    entityType: string;
    memoryKind: string;
    name: string;
    description: string;
    projectKey: string | null;
    props?: Record<string, string | number | boolean | null>;
    status?: string;
    privacy?: string;
    confidence?: number;
    sources?: string[];
    tags?: string[];
    freshnessDays?: number | null;
  }) => {
    const tags = node.tags ?? [];
    insertNode.run(
      node.id,
      node.entityType,
      node.memoryKind,
      node.name,
      node.description,
      node.projectKey,
      JSON.stringify(node.props ?? {}),
      node.status ?? 'confirmed',
      node.privacy ?? 'personal',
      node.confidence ?? 0.95,
      JSON.stringify(node.sources ?? ['jarvis-state-seed']),
      JSON.stringify(tags),
      now,
      now,
      now,
      node.freshnessDays ?? null
    );
    insertFts.run(node.id, node.name, node.description, tags.join(' '), node.projectKey ?? '');
  };

  const addSeedEdge = (id: string, source: string, target: string, relType: string, ref = 'jarvis-state-seed') => {
    insertEdge.run(id, source, target, relType, 0.95, ref, now, now);
  };

  memoryDb.transaction(() => {
    addSeedNode({
      id: 'node-user',
      entityType: 'user',
      memoryKind: 'semantic',
      name: 'User',
      description: 'Primary owner of this local-first Jarvis workstation.',
      projectKey: null,
      tags: ['owner', 'user'],
    });
    addSeedNode({
      id: 'node-pc',
      entityType: 'device',
      memoryKind: 'semantic',
      name: `${hw.os} Workstation`,
      description: `${hw.os}, ${hw.cpu}, ${hw.ramGb} GB RAM, ${hw.gpu} (${hw.vramGb} GB VRAM).`,
      projectKey: 'jarvis-core',
      props: { os: hw.os, cpu: hw.cpu, ramGb: hw.ramGb, gpu: hw.gpu, vramGb: hw.vramGb },
      tags: ['windows', 'pc', 'hardware'],
    });
    addSeedNode({
      id: 'node-gpu',
      entityType: 'device',
      memoryKind: 'semantic',
      name: hw.gpu,
      description: `Primary GPU with ${hw.vramGb} GB VRAM budget for local Q4 LLM inference.`,
      projectKey: 'jarvis-core',
      props: { vramGb: hw.vramGb },
      tags: ['gpu', 'vram', 'rtx-3060'],
    });
    addSeedNode({
      id: 'node-ollama',
      entityType: 'technology',
      memoryKind: 'semantic',
      name: 'Ollama Local Inference',
      description: `Local-first LLM engine at ${state.routingConfig.ollamaUrl}. Active model: ${state.routingConfig.activeLocalModelId}.`,
      projectKey: 'jarvis-core',
      props: { endpoint: state.routingConfig.ollamaUrl, activeModel: state.routingConfig.activeLocalModelId },
      tags: ['ollama', 'local-ai', 'llm'],
    });
    addSeedNode({
      id: 'node-project-jarvis',
      entityType: 'project',
      memoryKind: 'project',
      name: 'Jarvis Platform',
      description: 'Local-first Windows personal AI OS with hybrid L0–L3 autonomy, multi-agent workspace, networked memory, and intelligent web research.',
      projectKey: 'jarvis-core',
      tags: ['jarvis', 'local-first', 'windows'],
    });
    addSeedNode({
      id: 'node-project-android',
      entityType: 'project',
      memoryKind: 'project',
      name: 'Jarvis Android Companion',
      description: 'Direct local Wi-Fi / WireGuard / Tailscale companion paired via QR code for remote approvals and alerts.',
      projectKey: 'jarvis-android',
      tags: ['android', 'qr', 'tailscale', 'lan'],
    });
    addSeedNode({
      id: 'node-project-printer',
      entityType: 'project',
      memoryKind: 'project',
      name: 'Creality Ender 3 V3 KE Integration',
      description: 'Stock-firmware, no-root LAN adapter (HTTP :80, WS :9999, optional Nebula camera :8080). Phase 1 read-only telemetry live; Phase 2 print controls queued behind L2 confirmation.',
      projectKey: 'ender-3-v3-ke',
      tags: ['creality', 'ender-3-v3-ke', '3d-printer', 'orcaslicer'],
    });
    addSeedNode({
      id: 'node-pref-voice',
      entityType: 'preference',
      memoryKind: 'preference',
      name: `Language & Voice (${state.voiceSettings.language})`,
      description: `Prefers ${state.voiceSettings.language} responses with wake word "${state.voiceSettings.wakeWord}".`,
      projectKey: null,
      props: { language: state.voiceSettings.language, wakeWord: state.voiceSettings.wakeWord },
      tags: ['voice', 'pt-pt', 'preference'],
    });
    addSeedNode({
      id: 'node-pref-local-first',
      entityType: 'preference',
      memoryKind: 'preference',
      name: 'Local-First Privacy Policy',
      description: 'Personal memory and inference stay on the user PC by default. Cloud providers require explicit consent for sensitive data.',
      projectKey: null,
      tags: ['privacy', 'local-first', 'security'],
    });
    addSeedNode({
      id: 'node-proc-startup',
      entityType: 'procedure',
      memoryKind: 'procedural',
      name: 'Verify Local Inference & Start Jarvis',
      description: 'Prerequisites: Ollama installed on Windows. Steps: 1) Run `ollama serve`. 2) Launch Jarvis desktop or server on port 3000. 3) Verify status shows Online and local model fits 12 GB VRAM. Risk: low.',
      projectKey: 'jarvis-core',
      tags: ['procedure', 'startup', 'ollama'],
    });
    addSeedNode({
      id: 'node-agent-research',
      entityType: 'agent',
      memoryKind: 'semantic',
      name: 'J.O.C.A.S.T.A. (Research Agent)',
      description: 'Breaks down complex questions, queries configured search providers, extracts cited facts, detects contradictions, and selectively saves verified findings.',
      projectKey: 'jarvis-core',
      tags: ['agent', 'research', 'citations'],
    });

    addSeedEdge('edge-u-pc', 'node-user', 'node-pc', 'OWNS');
    addSeedEdge('edge-pc-gpu', 'node-pc', 'node-gpu', 'CONTAINS');
    addSeedEdge('edge-pc-ollama', 'node-pc', 'node-ollama', 'USES');
    addSeedEdge('edge-pc-jarvis', 'node-pc', 'node-project-jarvis', 'RUNS');
    addSeedEdge('edge-u-jarvis', 'node-user', 'node-project-jarvis', 'DEVELOPS');
    addSeedEdge('edge-jarvis-android', 'node-project-jarvis', 'node-project-android', 'INTEGRATES');
    addSeedEdge('edge-jarvis-printer', 'node-project-jarvis', 'node-project-printer', 'INTEGRATES');
    addSeedEdge('edge-jarvis-ollama', 'node-project-jarvis', 'node-ollama', 'USES');
    addSeedEdge('edge-jarvis-research', 'node-project-jarvis', 'node-agent-research', 'CONTAINS');
    addSeedEdge('edge-u-voice', 'node-user', 'node-pref-voice', 'PREFERS');
    addSeedEdge('edge-u-local', 'node-user', 'node-pref-local-first', 'PREFERS');
    addSeedEdge('edge-proc-jarvis', 'node-proc-startup', 'node-project-jarvis', 'DESCRIBES');

    // Sync any existing flat memories from state.memories into graph nodes without losing history
    for (const mem of state.memories) {
      const nodeId = `node-mem-${mem.id}`;
      const projectKey = deriveProjectKey(`${mem.title} ${mem.content} ${mem.tags.join(' ')}`);
      const kind =
        mem.category === 'preference'
          ? 'preference'
          : mem.category === 'project'
            ? 'project'
            : mem.category === 'short-term'
              ? 'working'
              : 'semantic';
      addSeedNode({
        id: nodeId,
        entityType: kind === 'preference' ? 'preference' : kind === 'project' ? 'project' : 'fact',
        memoryKind: kind,
        name: mem.title,
        description: mem.content,
        projectKey,
        status: 'confirmed',
        privacy: mem.localOnly ? 'personal' : 'project',
        confidence: 0.9,
        sources: [`legacy-memory:${mem.id}`],
        tags: mem.tags,
      });
      const parentId =
        projectKey === 'ender-3-v3-ke'
          ? 'node-project-printer'
          : projectKey === 'jarvis-android'
            ? 'node-project-android'
            : projectKey === 'jarvis-core'
              ? 'node-project-jarvis'
              : 'node-user';
      addSeedEdge(`edge-mem-${mem.id}`, nodeId, parentId, kind === 'preference' ? 'PREFERS' : 'BELONGS_TO', `legacy-memory:${mem.id}`);
    }

    // Also include configured printers if any already exist
    for (const printer of state.printers ?? []) {
      const pNodeId = `node-printer-${printer.id}`;
      addSeedNode({
        id: pNodeId,
        entityType: 'device',
        memoryKind: 'project',
        name: printer.name,
        description: `Configured ${printer.provider} printer at ${printer.host}:${printer.wsPort} (HTTP :${printer.httpPort}). Camera ${printer.cameraEnabled ? 'enabled' : 'disabled'}.`,
        projectKey: 'ender-3-v3-ke',
        props: { host: printer.host, wsPort: printer.wsPort, provider: printer.provider },
        tags: ['printer', 'lan', printer.provider],
      });
      addSeedEdge(`edge-prt-${printer.id}`, 'node-project-printer', pNodeId, 'INTEGRATES', `printer:${printer.id}`);
    }

    memoryDb.setMeta('graph_seeded_v1', '1');
  });

  return true;
}
