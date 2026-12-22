import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, STORAGE_LAYOUT } from '../store';
import type { MemoryBackupInfo, OpenJarvisState } from '../../src/shared/types';

export const CURRENT_SCHEMA_VERSION = 7;

export function normalizeAlias(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function deriveCanonicalKey(name: string, entityType?: string): string {
  const norm = normalizeAlias(name).replace(/\s+/g, '-').slice(0, 64);
  const prefix = entityType ? `${entityType.toLowerCase()}:` : '';
  return `${prefix}${norm || 'unnamed'}`;
}

export interface MemoryDatabaseOptions {
  dbPath?: string;
}

export class MemoryDatabase {
  public readonly dbPath: string;
  public readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(options: MemoryDatabaseOptions = {}) {
    const defaultDbPath = fs.existsSync(STORAGE_LAYOUT.legacyDbFile)
      ? STORAGE_LAYOUT.legacyDbFile
      : path.join(STORAGE_LAYOUT.databaseDir, 'jarvis-memory.sqlite');
    const resolvedDir = options.dbPath ? path.dirname(path.resolve(options.dbPath)) : path.dirname(defaultDbPath);
    if (options.dbPath !== ':memory:' && !fs.existsSync(resolvedDir)) {
      fs.mkdirSync(resolvedDir, { recursive: true });
    }
    this.dbPath = options.dbPath === ':memory:' ? ':memory:' : path.resolve(options.dbPath ?? defaultDbPath);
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

    if (current < 2) {
      this.applyMigrationV2();
    }

    if (current < 3) {
      this.applyMigrationV3();
    }

    if (current < 4) {
      this.applyMigrationV4();
    }

    if (current < 5) {
      this.applyMigrationV5();
    }

    if (current < 6) {
      this.applyMigrationV6();
    }

    if (current < 7) {
      this.applyMigrationV7();
    }
  }

  private hasColumn(table: string, column: string): boolean {
    const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
    return rows.some((r) => String(r.name) === column);
  }

  private addColumnIfMissing(table: string, column: string, definition: string): void {
    if (!this.hasColumn(table, column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
    }
  }

  private applyMigrationV2(): void {
    const now = new Date().toISOString();
    // Temporarily disable FK enforcement during contradiction table rebuild
    this.db.exec('PRAGMA foreign_keys = OFF;');
    try {
      this.transaction(() => {
        this.addColumnIfMissing('memory_nodes', 'canonical_key', 'TEXT');
        this.addColumnIfMissing('memory_nodes', 'aliases_json', "TEXT NOT NULL DEFAULT '[]'");
        this.db.exec('CREATE INDEX IF NOT EXISTS idx_nodes_canonical_key ON memory_nodes(canonical_key);');

        this.addColumnIfMissing('memory_edges', 'is_current', 'INTEGER NOT NULL DEFAULT 1');
        this.addColumnIfMissing('memory_edges', 'updated_at', 'TEXT');
        this.db.exec('UPDATE memory_edges SET updated_at = COALESCE(updated_at, created_at);');
        this.db.exec('CREATE INDEX IF NOT EXISTS idx_edges_current ON memory_edges(is_current);');

        this.addColumnIfMissing('research_sources', 'project_key', 'TEXT');
        this.addColumnIfMissing('research_sources', 'freshness_days', 'INTEGER');
        this.addColumnIfMissing('research_sources', 'expires_at', 'TEXT');

        this.addColumnIfMissing('search_providers', 'cooldown_until', 'TEXT');
        this.addColumnIfMissing('search_providers', 'last_rate_limit_at', 'TEXT');
        this.addColumnIfMissing('search_providers', 'retry_after_seconds', 'INTEGER');

        this.db.exec(`
          CREATE TABLE IF NOT EXISTS memory_aliases (
            alias_norm TEXT PRIMARY KEY,
            node_id TEXT NOT NULL,
            alias TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (node_id) REFERENCES memory_nodes(id) ON DELETE CASCADE
          );
          CREATE INDEX IF NOT EXISTS idx_aliases_node ON memory_aliases(node_id);
        `);

        // Rebuild memory_contradictions with real foreign keys while preserving valid v1 rows
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS memory_contradictions_v2 (
            id TEXT PRIMARY KEY,
            existing_node_id TEXT NOT NULL,
            existing_value TEXT NOT NULL,
            proposed_node_id TEXT,
            proposed_value TEXT NOT NULL,
            subject_name TEXT NOT NULL,
            reason TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'open',
            detected_at TEXT NOT NULL,
            resolved_at TEXT,
            FOREIGN KEY (existing_node_id) REFERENCES memory_nodes(id) ON DELETE CASCADE,
            FOREIGN KEY (proposed_node_id) REFERENCES memory_nodes(id) ON DELETE SET NULL
          );
          INSERT OR IGNORE INTO memory_contradictions_v2 (
            id, existing_node_id, existing_value, proposed_node_id, proposed_value,
            subject_name, reason, status, detected_at, resolved_at
          )
          SELECT
            c.id,
            c.existing_node_id,
            c.existing_value,
            CASE WHEN p.id IS NOT NULL THEN c.proposed_node_id ELSE NULL END,
            c.proposed_value,
            c.subject_name,
            c.reason,
            c.status,
            c.detected_at,
            c.resolved_at
          FROM memory_contradictions c
          INNER JOIN memory_nodes e ON e.id = c.existing_node_id
          LEFT JOIN memory_nodes p ON p.id = c.proposed_node_id;
          DROP TABLE memory_contradictions;
          ALTER TABLE memory_contradictions_v2 RENAME TO memory_contradictions;
          CREATE INDEX IF NOT EXISTS idx_contradictions_status ON memory_contradictions(status);
        `);

        // Backfill canonical keys for existing nodes
        const nodes = this.db
          .prepare('SELECT id, name, entity_type, canonical_key, aliases_json FROM memory_nodes')
          .all() as Array<{
            id: string;
            name: string;
            entity_type: string;
            canonical_key: string | null;
            aliases_json: string;
          }>;
        const updateKey = this.db.prepare('UPDATE memory_nodes SET canonical_key = ? WHERE id = ?');
        const insertAlias = this.db.prepare(
          'INSERT OR IGNORE INTO memory_aliases (alias_norm, node_id, alias, created_at) VALUES (?, ?, ?, ?)'
        );
        for (const n of nodes) {
          if (!n.canonical_key) {
            updateKey.run(deriveCanonicalKey(n.name, n.entity_type), n.id);
          }
          try {
            const parsed = JSON.parse(n.aliases_json || '[]') as unknown;
            if (Array.isArray(parsed)) {
              for (const rawAlias of parsed) {
                const a = String(rawAlias || '').trim();
                const norm = normalizeAlias(a);
                if (norm) insertAlias.run(norm, n.id, a, now);
              }
            }
          } catch {
            // Ignore malformed legacy alias json
          }
        }

        // Add default helpful aliases for well-known core nodes if present
        const defaultAliases: Array<[string, string[]]> = [
          ['node-gpu', ['RTX 3060', 'NVIDIA RTX 3060', '3060 12GB']],
          ['node-ollama', ['Ollama', 'Ollama LLM']],
          ['node-project-printer', ['Ender 3 V3 KE', 'Creality Ender', 'Ender KE']],
          ['node-project-android', ['Android Companion', 'Jarvis Android']],
          ['node-project-jarvis', ['Jarvis', 'Jarvis Core']],
        ];
        const selectNodeAliases = this.db.prepare('SELECT aliases_json FROM memory_nodes WHERE id = ?');
        const updateNodeAliases = this.db.prepare('UPDATE memory_nodes SET aliases_json = ? WHERE id = ?');
        for (const [nodeId, seedAliases] of defaultAliases) {
          const row = selectNodeAliases.get(nodeId) as { aliases_json?: string } | undefined;
          if (!row) continue;
          let existing: string[] = [];
          try {
            const parsed = JSON.parse(row.aliases_json || '[]') as unknown;
            if (Array.isArray(parsed)) existing = parsed.map(String);
          } catch {
            existing = [];
          }
          const merged = [...existing];
          for (const alias of seedAliases) {
            const norm = normalizeAlias(alias);
            if (!norm) continue;
            insertAlias.run(norm, nodeId, alias, now);
            if (!merged.some((e) => normalizeAlias(e) === norm)) merged.push(alias);
          }
          updateNodeAliases.run(JSON.stringify(merged), nodeId);
        }

        this.rebuildFtsIndex();
        this.db
          .prepare('INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
          .run(2, now);
      });
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  private applyMigrationV3(): void {
    const now = new Date().toISOString();
    this.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS orchestrator_tasks (
          id TEXT PRIMARY KEY,
          correlation_id TEXT NOT NULL,
          prompt TEXT NOT NULL,
          source TEXT NOT NULL,
          mode TEXT NOT NULL,
          status TEXT NOT NULL,
          coordinator_agent_id TEXT NOT NULL,
          initiator_principal_id TEXT NOT NULL,
          plan_reason TEXT NOT NULL DEFAULT '',
          summary TEXT,
          final_output TEXT,
          validation_passed INTEGER,
          validation_notes TEXT,
          delegation_depth INTEGER NOT NULL DEFAULT 0,
          max_delegation_depth INTEGER NOT NULL DEFAULT 3,
          max_steps INTEGER NOT NULL DEFAULT 8,
          approval_ids_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          started_at TEXT,
          finished_at TEXT,
          duration_ms INTEGER,
          cancelled_by TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_orch_tasks_created ON orchestrator_tasks(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_orch_tasks_status ON orchestrator_tasks(status);

        CREATE TABLE IF NOT EXISTS orchestrator_steps (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          correlation_id TEXT NOT NULL,
          order_index INTEGER NOT NULL,
          group_index INTEGER NOT NULL,
          agent_id TEXT NOT NULL,
          agent_name TEXT NOT NULL,
          title TEXT NOT NULL,
          objective TEXT NOT NULL,
          expected_output TEXT NOT NULL,
          depends_on_json TEXT NOT NULL DEFAULT '[]',
          requested_tools_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL,
          depth INTEGER NOT NULL DEFAULT 1,
          attempts INTEGER NOT NULL DEFAULT 0,
          max_retries INTEGER NOT NULL DEFAULT 1,
          assigned_model_id TEXT,
          executed_model TEXT,
          effective_max_permission_level INTEGER NOT NULL DEFAULT 1,
          tool_calls_json TEXT NOT NULL DEFAULT '[]',
          output TEXT,
          error TEXT,
          blocked_reason TEXT,
          approval_id TEXT,
          untrusted_warnings_json TEXT NOT NULL DEFAULT '[]',
          started_at TEXT,
          finished_at TEXT,
          duration_ms INTEGER,
          FOREIGN KEY (task_id) REFERENCES orchestrator_tasks(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_orch_steps_task ON orchestrator_steps(task_id, order_index);

        CREATE TABLE IF NOT EXISTS orchestrator_messages (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          correlation_id TEXT NOT NULL,
          step_id TEXT NOT NULL,
          sender_agent_id TEXT NOT NULL,
          recipient_agent_id TEXT NOT NULL,
          message_type TEXT NOT NULL,
          context TEXT NOT NULL,
          expected_output TEXT NOT NULL,
          constraints_json TEXT NOT NULL DEFAULT '[]',
          timestamp TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES orchestrator_tasks(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_orch_messages_task ON orchestrator_messages(task_id, timestamp);
      `);

      this.db
        .prepare('INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(3, now);
    });
  }

  private applyMigrationV4(): void {
    const now = new Date().toISOString();
    this.transaction(() => {
      this.addColumnIfMissing('orchestrator_tasks', 'planner_mode', 'TEXT');
      this.addColumnIfMissing('orchestrator_tasks', 'complexity', 'TEXT');
      this.addColumnIfMissing('orchestrator_tasks', 'project_key', 'TEXT');
      this.addColumnIfMissing('orchestrator_tasks', 'plan_validated', 'INTEGER');
      this.addColumnIfMissing(
        'orchestrator_tasks',
        'validation_warnings_json',
        "TEXT NOT NULL DEFAULT '[]'"
      );
      this.addColumnIfMissing('orchestrator_tasks', 'resumed_from_step_id', 'TEXT');
      this.addColumnIfMissing('orchestrator_tasks', 'resumed_at', 'TEXT');
      this.addColumnIfMissing(
        'orchestrator_tasks',
        'recovery_status',
        "TEXT NOT NULL DEFAULT 'none'"
      );

      this.addColumnIfMissing(
        'orchestrator_steps',
        'tool_requests_json',
        "TEXT NOT NULL DEFAULT '[]'"
      );
      this.addColumnIfMissing(
        'orchestrator_steps',
        'completed_tool_count',
        'INTEGER NOT NULL DEFAULT 0'
      );
      this.addColumnIfMissing('orchestrator_steps', 'paused_tool_index', 'INTEGER');
      this.addColumnIfMissing('orchestrator_steps', 'approval_digest', 'TEXT');
      this.addColumnIfMissing('orchestrator_steps', 'approval_action', 'TEXT');
      this.addColumnIfMissing('orchestrator_steps', 'approval_target', 'TEXT');
      this.addColumnIfMissing('orchestrator_steps', 'resumed_at', 'TEXT');
      this.addColumnIfMissing('orchestrator_steps', 'checkpoint_at', 'TEXT');
      this.addColumnIfMissing(
        'orchestrator_steps',
        'uncertain_outcome',
        'INTEGER NOT NULL DEFAULT 0'
      );
      this.addColumnIfMissing('orchestrator_steps', 'uncertainty_reason', 'TEXT');

      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_orch_steps_approval ON orchestrator_steps(approval_id);
      `);

      this.db
        .prepare('INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(4, now);
    });
  }

  private applyMigrationV5(): void {
    const now = new Date().toISOString();
    this.transaction(() => {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS tool_executions (
          execution_id TEXT PRIMARY KEY,
          idempotency_key TEXT NOT NULL,
          task_id TEXT,
          step_id TEXT,
          tool_id TEXT NOT NULL,
          agent_id TEXT,
          status TEXT NOT NULL,
          idempotent INTEGER NOT NULL DEFAULT 1,
          uncertain_outcome INTEGER NOT NULL DEFAULT 0,
          resolution TEXT,
          resolved_by TEXT,
          resolved_at TEXT,
          resolution_note TEXT,
          approval_id TEXT,
          started_at TEXT NOT NULL,
          completed_at TEXT NOT NULL,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          result_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tool_exec_idem ON tool_executions(idempotency_key, completed_at DESC);
        CREATE INDEX IF NOT EXISTS idx_tool_exec_uncertain ON tool_executions(uncertain_outcome, resolved_at);
        CREATE INDEX IF NOT EXISTS idx_tool_exec_task ON tool_executions(task_id, completed_at DESC);

        CREATE TABLE IF NOT EXISTS mcp_servers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          transport TEXT NOT NULL,
          endpoint TEXT,
          command TEXT,
          args_json TEXT NOT NULL DEFAULT '[]',
          env_keys_json TEXT NOT NULL DEFAULT '[]',
          enabled INTEGER NOT NULL DEFAULT 1,
          revoked INTEGER NOT NULL DEFAULT 0,
          health_status TEXT NOT NULL DEFAULT 'standby',
          last_checked_at TEXT,
          last_error TEXT,
          timeout_ms INTEGER NOT NULL DEFAULT 8000,
          allowed_tools_json TEXT NOT NULL DEFAULT '[]',
          discovered_tools_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      this.db
        .prepare('INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(5, now);
    });
  }

  private applyMigrationV6(): void {
    const now = new Date().toISOString();
    this.transaction(() => {
      // Memory lifecycle: importance weighting & explicit expiration
      this.addColumnIfMissing('memory_nodes', 'importance', 'REAL NOT NULL DEFAULT 0.6');
      this.addColumnIfMissing('memory_nodes', 'expires_at', 'TEXT');
      this.db.exec(`
        CREATE INDEX IF NOT EXISTS idx_nodes_expires ON memory_nodes(expires_at);

        CREATE TABLE IF NOT EXISTS memory_access_audit (
          id TEXT PRIMARY KEY,
          actor TEXT NOT NULL,
          agent_id TEXT,
          action TEXT NOT NULL,
          node_id TEXT,
          detail TEXT NOT NULL,
          timestamp TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_mem_audit_ts ON memory_access_audit(timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_mem_audit_node ON memory_access_audit(node_id);

        CREATE TABLE IF NOT EXISTS memory_embeddings (
          node_id TEXT PRIMARY KEY,
          provider TEXT NOT NULL,
          dims INTEGER NOT NULL,
          vector_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (node_id) REFERENCES memory_nodes(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS research_jobs (
          id TEXT PRIMARY KEY,
          query TEXT NOT NULL,
          project_key TEXT,
          status TEXT NOT NULL,
          stage TEXT NOT NULL,
          progress_pct INTEGER NOT NULL DEFAULT 0,
          error TEXT,
          report_id TEXT,
          started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_research_jobs_started ON research_jobs(started_at DESC);
      `);

      // Research source provenance, duplicate detection, snippet-only & structured claims
      this.addColumnIfMissing('research_sources', 'content_hash', 'TEXT');
      this.addColumnIfMissing('research_sources', 'duplicate_of_source_id', 'TEXT');
      this.addColumnIfMissing('research_sources', 'snippet_only', 'INTEGER NOT NULL DEFAULT 0');
      this.addColumnIfMissing('research_sources', 'extracted_claims_json', "TEXT NOT NULL DEFAULT '[]'");
      this.addColumnIfMissing('research_sources', 'reliability_notes_json', "TEXT NOT NULL DEFAULT '[]'");
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_research_sources_hash ON research_sources(content_hash);');

      // Normalize legacy project_key from ender-3-v3-ke -> 3d-printers if any rows exist
      this.db
        .prepare("UPDATE memory_nodes SET project_key = '3d-printers' WHERE project_key = 'ender-3-v3-ke'")
        .run();

      this.db
        .prepare('INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(6, now);
    });
  }

  private applyMigrationV7(): void {
    const now = new Date().toISOString();
    this.transaction(() => {
      this.addColumnIfMissing('search_providers', 'options_json', "TEXT NOT NULL DEFAULT '{}'");
      const defaultLangSearchOpts = JSON.stringify({
        transport: 'api',
        maxResults: 6,
        freshness: 'noLimit',
        includeDomains: [],
        excludeDomains: [],
        includeFullText: true,
        maxCharacters: 5000,
      });
      this.db
        .prepare(
          `INSERT OR IGNORE INTO search_providers
            (id, name, enabled, priority, endpoint, requires_api_key, paid_possible, env_var_name, options_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'langsearch',
          'LangSearch Web Intelligence',
          1,
          5,
          'https://api.langsearch.com/v1/web-search',
          1,
          1,
          'LANGSEARCH_API_KEY',
          defaultLangSearchOpts
        );
      this.db
        .prepare('INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(7, now);
    });
  }

  public rebuildFtsIndex(): number {
    let count = 0;
    this.transaction(() => {
      this.db.exec('DELETE FROM memory_nodes_fts;');
      const rows = this.db
        .prepare('SELECT id, name, description, tags_json, aliases_json, project_key FROM memory_nodes')
        .all() as Array<{
          id: string;
          name: string;
          description: string;
          tags_json: string;
          aliases_json: string;
          project_key: string | null;
        }>;
      const ins = this.db.prepare(
        'INSERT INTO memory_nodes_fts (id, name, description, tags, project_key) VALUES (?, ?, ?, ?, ?)'
      );
      for (const r of rows) {
        let tags: string[] = [];
        let aliases: string[] = [];
        try {
          const parsedTags = JSON.parse(r.tags_json || '[]');
          if (Array.isArray(parsedTags)) tags = parsedTags.map(String);
        } catch {
          tags = [];
        }
        try {
          const parsedAliases = JSON.parse(r.aliases_json || '[]');
          if (Array.isArray(parsedAliases)) aliases = parsedAliases.map(String);
        } catch {
          aliases = [];
        }
        ins.run(r.id, r.name, r.description, [...tags, ...aliases].join(' '), r.project_key ?? '');
        count += 1;
      }
    });
    return count;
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
    if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    // Flush WAL checkpoint before copying
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    fs.copyFileSync(this.dbPath, resolvedTarget);
    try {
      fs.chmodSync(resolvedTarget, 0o600);
    } catch {
      // chmod may be a no-op on Windows NTFS
    }
    return resolvedTarget;
  }

  public verifyBackupFile(filePath: string): { valid: boolean; detail: string } {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      return { valid: false, detail: 'Backup file does not exist.' };
    }
    let testDb: DatabaseSync | null = null;
    try {
      testDb = new DatabaseSync(resolved, { readOnly: true });
      const check = testDb.prepare('PRAGMA integrity_check;').get() as Record<string, unknown> | undefined;
      const status = check ? String(Object.values(check)[0] ?? '') : 'unknown';
      const tables = testDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_nodes'")
        .get() as { name?: string } | undefined;
      if (status !== 'ok') {
        return { valid: false, detail: `SQLite integrity check returned "${status}".` };
      }
      if (!tables?.name) {
        return { valid: false, detail: 'Missing required memory_nodes table.' };
      }
      const cnt = testDb.prepare('SELECT COUNT(*) AS cnt FROM memory_nodes').get() as { cnt?: number } | undefined;
      return { valid: true, detail: `Valid snapshot · ${Number(cnt?.cnt ?? 0)} node(s)` };
    } catch (err) {
      return {
        valid: false,
        detail: err instanceof Error ? err.message : 'Unable to read SQLite backup.',
      };
    } finally {
      try {
        testDb?.close();
      } catch {
        // Ignore close error
      }
    }
  }

  public listBackups(backupDir: string): MemoryBackupInfo[] {
    const resolvedDir = path.resolve(backupDir);
    if (!fs.existsSync(resolvedDir)) return [];
    const entries = fs
      .readdirSync(resolvedDir)
      .filter((name) => name.endsWith('-memory.sqlite'))
      .sort()
      .reverse();
    return entries.map((filename) => {
      const fullPath = path.join(resolvedDir, filename);
      const stat = fs.statSync(fullPath);
      const verify = this.verifyBackupFile(fullPath);
      return {
        filename,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
        valid: verify.valid,
        detail: verify.detail,
      };
    });
  }

  public pruneBackups(backupDir: string, keepCount = 10): string[] {
    const resolvedDir = path.resolve(backupDir);
    if (!fs.existsSync(resolvedDir)) return [];
    const safeKeep = Math.max(2, keepCount);
    const files = fs
      .readdirSync(resolvedDir)
      .filter((name) => name.endsWith('-memory.sqlite'))
      .sort()
      .reverse();
    const removed: string[] = [];
    for (const filename of files.slice(safeKeep)) {
      const fullPath = path.join(resolvedDir, filename);
      try {
        fs.unlinkSync(fullPath);
        removed.push(filename);
      } catch {
        // Skip locked/unremovable files gracefully
      }
    }
    return removed;
  }

  /**
   * Restores tables atomically into the live connection after verifying the backup file
   * and taking a pre-restore safety snapshot (when file-backed).
   */
  public restoreFromBackup(
    filename: string,
    backupDir: string
  ): { ok: boolean; safetyBackup: string | null; nodesRestored: number; edgesRestored: number } {
    if (!filename || path.basename(filename) !== filename || !filename.endsWith('-memory.sqlite')) {
      throw new Error('Invalid backup filename.');
    }
    const resolvedDir = path.resolve(backupDir);
    const sourcePath = path.resolve(resolvedDir, filename);
    if (!sourcePath.startsWith(resolvedDir + path.sep)) {
      throw new Error('Backup path escapes backup directory.');
    }
    if (!fs.existsSync(sourcePath)) {
      throw new Error('Backup verification failed: Backup file does not exist.');
    }
    const lstat = fs.lstatSync(sourcePath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      throw new Error('Backup symlinks and special files are not permitted.');
    }
    const realDir = fs.realpathSync(resolvedDir);
    const realSource = fs.realpathSync(sourcePath);
    if (!realSource.startsWith(realDir + path.sep)) {
      throw new Error('Backup real path escapes backup directory.');
    }
    const verify = this.verifyBackupFile(realSource);
    if (!verify.valid) {
      throw new Error(`Backup verification failed: ${verify.detail}`);
    }

    let safetyBackup: string | null = null;
    if (this.dbPath !== ':memory:') {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      safetyBackup = `pre-restore-${stamp}-memory.sqlite`;
      this.backupTo(path.join(resolvedDir, safetyBackup));
    }

    const srcDb = new DatabaseSync(realSource, { readOnly: true });
    let nodesRestored = 0;
    let edgesRestored = 0;
    try {
      const srcNodes = srcDb.prepare('SELECT * FROM memory_nodes').all() as Array<Record<string, unknown>>;
      const srcEdges = srcDb.prepare('SELECT * FROM memory_edges').all() as Array<Record<string, unknown>>;
      const hasAliases = Boolean(
        srcDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_aliases'").get()
      );
      const srcAliases = hasAliases
        ? (srcDb.prepare('SELECT * FROM memory_aliases').all() as Array<Record<string, unknown>>)
        : [];
      const hasCtr = Boolean(
        srcDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_contradictions'").get()
      );
      const srcCtr = hasCtr
        ? (srcDb.prepare('SELECT * FROM memory_contradictions').all() as Array<Record<string, unknown>>)
        : [];

      const now = new Date().toISOString();
      this.db.exec('PRAGMA foreign_keys = OFF;');
      try {
        this.transaction(() => {
          this.db.exec('DELETE FROM memory_embeddings;');
          this.db.exec('DELETE FROM memory_aliases;');
          this.db.exec('DELETE FROM memory_contradictions;');
          this.db.exec('DELETE FROM memory_edges;');
          this.db.exec('DELETE FROM memory_nodes_fts;');
          this.db.exec('DELETE FROM memory_nodes;');

          const insNode = this.db.prepare(`
            INSERT INTO memory_nodes (
              id, entity_type, memory_kind, name, canonical_key, aliases_json, description, project_key,
              properties_json, status, privacy, confidence, sources_json, tags_json,
              valid_from, valid_to, learned_at, updated_at, is_current, supersedes_id, evidence_count, freshness_days,
              importance, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          const validNodeIds = new Set<string>();
          for (const n of srcNodes) {
            const id = String(n.id);
            const name = String(n.name);
            const entityType = String(n.entity_type);
            insNode.run(
              id,
              entityType,
              String(n.memory_kind),
              name,
              n.canonical_key ? String(n.canonical_key) : deriveCanonicalKey(name, entityType),
              typeof n.aliases_json === 'string' ? n.aliases_json : '[]',
              String(n.description ?? ''),
              n.project_key ? String(n.project_key) : null,
              typeof n.properties_json === 'string' ? n.properties_json : '{}',
              String(n.status ?? 'confirmed'),
              String(n.privacy ?? 'personal'),
              Number(n.confidence ?? 0.85),
              typeof n.sources_json === 'string' ? n.sources_json : '[]',
              typeof n.tags_json === 'string' ? n.tags_json : '[]',
              String(n.valid_from ?? now),
              n.valid_to ? String(n.valid_to) : null,
              String(n.learned_at ?? now),
              String(n.updated_at ?? now),
              n.is_current ? 1 : 0,
              n.supersedes_id ? String(n.supersedes_id) : null,
              Number(n.evidence_count ?? 1),
              n.freshness_days === null || n.freshness_days === undefined ? null : Number(n.freshness_days),
              typeof n.importance === 'number' && Number.isFinite(n.importance)
                ? Math.max(0, Math.min(1, n.importance))
                : 0.6,
              n.expires_at ? String(n.expires_at) : null
            );
            validNodeIds.add(id);
            nodesRestored += 1;
          }

          const insEdge = this.db.prepare(`
            INSERT INTO memory_edges (
              id, source_id, target_id, rel_type, confidence, source_ref, valid_from, valid_to, is_current, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const e of srcEdges) {
            const sId = String(e.source_id);
            const tId = String(e.target_id);
            if (!validNodeIds.has(sId) || !validNodeIds.has(tId)) continue;
            insEdge.run(
              String(e.id),
              sId,
              tId,
              String(e.rel_type),
              Number(e.confidence ?? 0.85),
              e.source_ref ? String(e.source_ref) : null,
              String(e.valid_from ?? now),
              e.valid_to ? String(e.valid_to) : null,
              e.is_current === undefined ? (e.valid_to ? 0 : 1) : e.is_current ? 1 : 0,
              String(e.created_at ?? now),
              String(e.updated_at ?? e.created_at ?? now)
            );
            edgesRestored += 1;
          }

          const insAlias = this.db.prepare(
            'INSERT OR IGNORE INTO memory_aliases (alias_norm, node_id, alias, created_at) VALUES (?, ?, ?, ?)'
          );
          for (const a of srcAliases) {
            const nodeId = String(a.node_id);
            if (!validNodeIds.has(nodeId)) continue;
            insAlias.run(String(a.alias_norm), nodeId, String(a.alias), String(a.created_at ?? now));
          }

          const insCtr = this.db.prepare(`
            INSERT OR IGNORE INTO memory_contradictions (
              id, existing_node_id, existing_value, proposed_node_id, proposed_value,
              subject_name, reason, status, detected_at, resolved_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const c of srcCtr) {
            const existingId = String(c.existing_node_id);
            if (!validNodeIds.has(existingId)) continue;
            const proposedId = c.proposed_node_id ? String(c.proposed_node_id) : null;
            insCtr.run(
              String(c.id),
              existingId,
              String(c.existing_value ?? ''),
              proposedId && validNodeIds.has(proposedId) ? proposedId : null,
              String(c.proposed_value ?? ''),
              String(c.subject_name ?? ''),
              String(c.reason ?? ''),
              String(c.status ?? 'open'),
              String(c.detected_at ?? now),
              c.resolved_at ? String(c.resolved_at) : null
            );
          }

          this.rebuildFtsIndex();
        });
      } finally {
        this.db.exec('PRAGMA foreign_keys = ON;');
      }

      this.setMeta('last_restore_at', now);
      return { ok: true, safetyBackup, nodesRestored, edgesRestored };
    } finally {
      srcDb.close();
    }
  }

  public close(): void {
    this.db.close();
  }
}

export function deriveProjectKey(text: string): string | null {
  const lower = text.toLowerCase();
  if (/(ender|creality|klipper|moonraker|octoprint|3d print|impressora|orca|nebula|filament|gcode)/.test(lower)) {
    return '3d-printers';
  }
  if (/(android|companion|qr pair|tailscale|wireguard)/.test(lower)) {
    return 'jarvis-android';
  }
  if (/(jarvis|ollama|gpu|vram|whisper|piper|electron|desktop)/.test(lower)) {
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
      id, entity_type, memory_kind, name, canonical_key, aliases_json, description, project_key, properties_json,
      status, privacy, confidence, sources_json, tags_json,
      valid_from, valid_to, learned_at, updated_at, is_current, supersedes_id, evidence_count, freshness_days
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 1, NULL, 1, ?)
  `);
  const insertAlias = memoryDb.db.prepare(
    'INSERT OR IGNORE INTO memory_aliases (alias_norm, node_id, alias, created_at) VALUES (?, ?, ?, ?)'
  );
  const insertFts = memoryDb.db.prepare(
    'INSERT INTO memory_nodes_fts (id, name, description, tags, project_key) VALUES (?, ?, ?, ?, ?)'
  );
  const insertEdge = memoryDb.db.prepare(`
    INSERT OR IGNORE INTO memory_edges (
      id, source_id, target_id, rel_type, confidence, source_ref, valid_from, valid_to, is_current, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)
  `);

  const addSeedNode = (node: {
    id: string;
    entityType: string;
    memoryKind: string;
    name: string;
    aliases?: string[];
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
    const aliases = node.aliases ?? [];
    insertNode.run(
      node.id,
      node.entityType,
      node.memoryKind,
      node.name,
      deriveCanonicalKey(node.name, node.entityType),
      JSON.stringify(aliases),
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
    for (const alias of aliases) {
      const norm = normalizeAlias(alias);
      if (norm) insertAlias.run(norm, node.id, alias, now);
    }
    insertFts.run(node.id, node.name, node.description, [...tags, ...aliases].join(' '), node.projectKey ?? '');
  };

  const addSeedEdge = (id: string, source: string, target: string, relType: string, ref = 'jarvis-state-seed') => {
    insertEdge.run(id, source, target, relType, 0.95, ref, now, now, now);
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
      aliases: ['My PC', 'Main Workstation', 'Host Machine'],
      description: `${hw.os}, ${hw.cpu}, ${hw.ramGb} GB RAM, ${hw.gpu}${hw.vramGb > 0 ? ` (${hw.vramGb} GB VRAM)` : ''}.`,
      projectKey: 'jarvis-core',
      props: { os: hw.os, cpu: hw.cpu, ramGb: hw.ramGb, gpu: hw.gpu, vramGb: hw.vramGb },
      tags: ['workstation', 'pc', 'hardware'],
    });
    const dynamicGpuAliases = [hw.gpu]
      .filter((label) => Boolean(label) && !/auto-detect/i.test(label));
    addSeedNode({
      id: 'node-gpu',
      entityType: 'device',
      memoryKind: 'semantic',
      name: hw.gpu,
      aliases: dynamicGpuAliases,
      description:
        hw.vramGb > 0
          ? `Detected GPU accelerator (${hw.vramGb} GB VRAM) for local AI inference.`
          : 'CPU / integrated graphics compute fallback.',
      projectKey: 'jarvis-core',
      props: { vramGb: hw.vramGb },
      tags: ['gpu', 'vram', 'hardware'],
    });
    addSeedNode({
      id: 'node-ollama',
      entityType: 'technology',
      memoryKind: 'semantic',
      name: 'Ollama Local Inference',
      aliases: ['Ollama', 'Ollama LLM'],
      description: `Local-first LLM runtime at ${state.routingConfig.ollamaUrl}.${state.routingConfig.activeLocalModelId ? ` Active model: ${state.routingConfig.activeLocalModelId}.` : ''}`,
      projectKey: 'jarvis-core',
      props: { endpoint: state.routingConfig.ollamaUrl, activeModel: state.routingConfig.activeLocalModelId || null },
      tags: ['ollama', 'local-ai', 'llm'],
    });
    addSeedNode({
      id: 'node-project-jarvis',
      entityType: 'project',
      memoryKind: 'project',
      name: 'Jarvis Platform',
      aliases: ['Jarvis', 'Jarvis Core'],
      description: 'Local-first personal AI workspace with hybrid L0–L3 autonomy, multi-agent orchestration, networked memory, and intelligent web research.',
      projectKey: 'jarvis-core',
      tags: ['jarvis', 'local-first', 'desktop'],
    });
    addSeedNode({
      id: 'node-project-android',
      entityType: 'project',
      memoryKind: 'project',
      name: 'Jarvis Companion Devices',
      aliases: ['Android Companion', 'Companion Device'],
      description: 'Direct local Wi-Fi / WireGuard / Tailscale companion paired via QR code for remote approvals and alerts.',
      projectKey: 'jarvis-android',
      tags: ['android', 'qr', 'tailscale', 'lan'],
    });
    addSeedNode({
      id: 'node-project-printer',
      entityType: 'project',
      memoryKind: 'project',
      name: '3D Printer Integrations',
      aliases: ['3D Printer', 'Printer Hub'],
      description: 'Capability-based LAN 3D printer integration supporting Creality stock firmware, Klipper/Moonraker, and OctoPrint over private LAN.',
      projectKey: '3d-printers',
      tags: ['3d-printer', 'lan', 'creality', 'moonraker', 'octoprint'],
    });
    addSeedNode({
      id: 'node-pref-voice',
      entityType: 'preference',
      memoryKind: 'preference',
      name: `Language & Voice (${state.voiceSettings.language})`,
      description: `Prefers ${state.voiceSettings.language} responses with wake word "${state.voiceSettings.wakeWord}".`,
      projectKey: null,
      props: { language: state.voiceSettings.language, wakeWord: state.voiceSettings.wakeWord },
      tags: ['voice', state.voiceSettings.language.toLowerCase(), 'preference'],
    });
    addSeedNode({
      id: 'node-pref-local-first',
      entityType: 'preference',
      memoryKind: 'preference',
      name: 'Local-First Privacy Policy',
      description: 'Personal memory and inference stay on the user machine by default. Cloud providers require explicit consent for sensitive data.',
      projectKey: null,
      tags: ['privacy', 'local-first', 'security'],
    });
    addSeedNode({
      id: 'node-proc-startup',
      entityType: 'procedure',
      memoryKind: 'procedural',
      name: 'Verify Local Inference & Start Jarvis',
      description: 'Prerequisites: Optional Ollama runtime installed locally. Steps: 1) Run `ollama serve` if using local models. 2) Launch Jarvis desktop or server. 3) Verify hardware fit in Settings > AI & Hardware.',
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
        projectKey === '3d-printers' || projectKey === 'ender-3-v3-ke'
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
        projectKey: '3d-printers',
        props: { host: printer.host, wsPort: printer.wsPort, provider: printer.provider },
        tags: ['printer', 'lan', printer.provider],
      });
      addSeedEdge(`edge-prt-${printer.id}`, 'node-project-printer', pNodeId, 'INTEGRATES', `printer:${printer.id}`);
    }

    memoryDb.setMeta('graph_seeded_v1', '1');
  });

  return true;
}
