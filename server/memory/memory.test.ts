import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CURRENT_SCHEMA_VERSION, MemoryDatabase } from './db';
import { KnowledgeGraphStore } from './graph';
import {
  extractAndStoreMemory,
  forgetMatchingMemory,
  resolveContradiction,
  runMemoryConsolidation,
} from './intelligence';
import { retrieveHybridMemories } from './retrieval';

function createTestGraph() {
  const memoryDb = new MemoryDatabase({ dbPath: ':memory:' });
  const graph = new KnowledgeGraphStore(memoryDb);
  graph.createNode({
    id: 'node-user',
    entityType: 'user',
    memoryKind: 'semantic',
    name: 'User',
    description: 'Local Jarvis operator',
    status: 'confirmed',
    privacy: 'personal',
  });
  graph.createNode({
    id: 'node-project-jarvis',
    entityType: 'project',
    memoryKind: 'project',
    name: 'Jarvis Core',
    description: 'Windows-first AI platform',
    projectKey: 'jarvis-core',
    status: 'confirmed',
    privacy: 'project',
  });
  graph.createNode({
    id: 'node-gpu',
    entityType: 'device',
    memoryKind: 'semantic',
    name: 'RTX 3060 12GB',
    description: 'Primary workstation GPU: NVIDIA GeForce RTX 3060 12GB VRAM',
    projectKey: 'jarvis-core',
    status: 'confirmed',
    privacy: 'personal',
  });
  graph.createEdge({
    sourceId: 'node-user',
    targetId: 'node-gpu',
    type: 'OWNS',
  });
  return { memoryDb, graph };
}

test('SQLite schema migrations, node/edge CRUD, and integrity check work in-memory', () => {
  const { memoryDb, graph } = createTestGraph();
  try {
    const integrity = memoryDb.checkIntegrity();
    assert.equal(integrity.ok, true);

    const n = graph.createNode({
      entityType: 'technology',
      memoryKind: 'semantic',
      name: 'Ollama',
      description: 'Local LLM runtime on port 11434',
      projectKey: 'jarvis-core',
      status: 'confirmed',
      privacy: 'project',
    });
    const edge = graph.createEdge({
      sourceId: 'node-project-jarvis',
      targetId: n.id,
      type: 'USES',
    });
    assert.ok(edge);

    const view = graph.getGraphView({ limit: 50 });
    assert.equal(view.totalNodes, 4);
    assert.equal(view.totalEdges, 2);

    const updated = graph.updateNode(n.id, { description: 'Local LLM inference server' });
    assert.equal(updated?.description, 'Local LLM inference server');

    assert.equal(graph.deleteNode(n.id), true);
    assert.equal(graph.getNode(n.id), null);
  } finally {
    memoryDb.close();
  }
});

test('hybrid retrieval combines FTS5, cosine similarity, BFS traversal, and agent privacy scoping', () => {
  const { memoryDb, graph } = createTestGraph();
  try {
    const secretNode = graph.createNode({
      entityType: 'fact',
      memoryKind: 'semantic',
      name: 'Personal Budget Note',
      description: 'Monthly personal budget allocation for RTX 3060 upgrades',
      status: 'confirmed',
      privacy: 'sensitive',
    });
    const projNode = graph.createNode({
      entityType: 'technology',
      memoryKind: 'project',
      name: 'OrcaSlicer Bridge',
      description: 'Creality Ender 3 V3 KE slicing profile integration',
      projectKey: 'ender-3-v3-ke',
      status: 'confirmed',
      privacy: 'project',
    });
    graph.createEdge({
      sourceId: 'node-gpu',
      targetId: projNode.id,
      type: 'RELATED_TO',
    });

    const mainHits = retrieveHybridMemories(graph, {
      query: 'RTX 3060',
      agentId: 'agent-main',
      limit: 10,
      maxHops: 2,
    });
    assert.ok(mainHits.some((h) => h.node.id === 'node-gpu'));
    assert.equal(mainHits.some((h) => h.node.id === secretNode.id), false);
    assert.ok(mainHits.some((h) => h.node.id === projNode.id && h.hopDistance >= 1));

    const securityHits = retrieveHybridMemories(graph, {
      query: 'RTX 3060',
      agentId: 'agent-security',
      limit: 10,
      maxHops: 2,
    });
    assert.ok(securityHits.some((h) => h.node.id === secretNode.id));

    // Research agent must never receive personal or sensitive nodes
    const researchHits = retrieveHybridMemories(graph, {
      query: 'RTX 3060',
      agentId: 'agent-research',
      limit: 10,
      maxHops: 2,
    });
    assert.equal(researchHits.some((h) => h.node.privacy === 'personal'), false);
    assert.equal(researchHits.some((h) => h.node.privacy === 'sensitive'), false);
  } finally {
    memoryDb.close();
  }
});

test('extraction blocks sensitive data, separates inferred vs confirmed, and reinforces duplicates', () => {
  const { memoryDb, graph } = createTestGraph();
  try {
    const blocked = extractAndStoreMemory(graph, {
      text: 'Remember my password is SuperSecretPassword123! and api_key=sk-1234567890abcdef',
      sourceRef: 'test',
      explicitUserRequest: true,
    });
    assert.equal(blocked.savedNodes.length, 0);
    assert.ok(blocked.skippedReason?.includes('sensitive'));

    const inferred = extractAndStoreMemory(graph, {
      text: 'I prefer concise responses in Portuguese for coding tasks',
      sourceRef: 'chat:1',
      explicitUserRequest: false,
    });
    assert.equal(inferred.savedNodes.length, 1);
    assert.equal(inferred.savedNodes[0].status, 'inferred');

    const reinforced = extractAndStoreMemory(graph, {
      text: 'I prefer concise responses in Portuguese for coding tasks',
      sourceRef: 'chat:2',
      explicitUserRequest: false,
    });
    assert.ok(reinforced.savedNodes[0].evidenceCount >= 2);
  } finally {
    memoryDb.close();
  }
});

test('GPU hardware contradiction detection and resolution preserve history', () => {
  const { memoryDb, graph } = createTestGraph();
  try {
    const result = extractAndStoreMemory(graph, {
      text: 'I upgraded my workstation GPU to RTX 4070 12GB',
      sourceRef: 'chat:gpu-upgrade',
      explicitUserRequest: true,
    });
    assert.equal(result.contradictions.length, 1);
    const ctr = result.contradictions[0];
    assert.equal(ctr.status, 'open');

    const resolved = resolveContradiction(graph, ctr.id, 'accepted-new');
    assert.equal(resolved?.status, 'accepted-new');

    const oldGpu = graph.getNode('node-gpu');
    assert.equal(oldGpu?.status, 'outdated');
    assert.equal(oldGpu?.isCurrent, false);
  } finally {
    memoryDb.close();
  }
});

test('consolidation promotes preferences after 3 evidence hits and merges duplicates', () => {
  const { memoryDb, graph } = createTestGraph();
  try {
    const pref = graph.createNode({
      entityType: 'preference',
      memoryKind: 'preference',
      name: 'Short answers',
      description: 'Keep answers concise',
      status: 'inferred',
      privacy: 'personal',
    });
    memoryDb.db
      .prepare('UPDATE memory_nodes SET evidence_count = 3 WHERE id = ?')
      .run(pref.id);

    graph.createNode({
      entityType: 'fact',
      memoryKind: 'semantic',
      name: 'OrcaSlicer Config',
      description: 'First entry',
      projectKey: 'ender-3-v3-ke',
    });
    graph.createNode({
      entityType: 'fact',
      memoryKind: 'semantic',
      name: 'OrcaSlicer Config',
      description: 'Duplicate entry with extra detail',
      projectKey: 'ender-3-v3-ke',
    });

    const report = runMemoryConsolidation(graph);
    assert.ok(report.preferencesPromoted >= 1);
    assert.ok(report.duplicatesMerged >= 1);
    assert.equal(graph.getNode(pref.id)?.status, 'confirmed');
  } finally {
    memoryDb.close();
  }
});

test('findShortestPath, exportBundle, and importBundle preserve connected graph', () => {
  const { memoryDb, graph } = createTestGraph();
  const { memoryDb: db2, graph: graph2 } = createTestGraph();
  try {
    const tech = graph.createNode({
      entityType: 'technology',
      memoryKind: 'semantic',
      name: 'SQLite FTS5',
      description: 'Full-text indexing engine',
      projectKey: 'jarvis-core',
    });
    graph.createEdge({
      sourceId: 'node-gpu',
      targetId: tech.id,
      type: 'RELATED_TO',
    });

    const path = graph.findShortestPath('node-user', tech.id);
    assert.deepEqual(path.nodeIds, ['node-user', 'node-gpu', tech.id]);
    assert.equal(path.edgeIds.length, 2);

    const bundle = graph.exportBundle();
    const imported = graph2.importBundle(bundle);
    assert.ok(imported.nodesAdded >= 1);
    assert.ok(graph2.getNode(tech.id));
  } finally {
    memoryDb.close();
    db2.close();
  }
});

test('Phase 2: entity alias resolution, merge alias preservation, and edge updates', () => {
  const { memoryDb, graph } = createTestGraph();
  try {
    assert.equal(graph.getOverview().schemaVersion, CURRENT_SCHEMA_VERSION);
    graph.addAlias('node-gpu', 'NVIDIA RTX 3060');
    assert.equal(graph.findNodeByName('nvidia rtx 3060')?.id, 'node-gpu');

    const dup = graph.createNode({
      entityType: 'device',
      memoryKind: 'semantic',
      name: '3060 12GB Card',
      description: 'Extra note about cooling',
      projectKey: 'jarvis-core',
      aliases: ['Ampere GPU'],
    });
    const merged = graph.mergeNodes('node-gpu', dup.id);
    assert.ok(merged);
    assert.equal(graph.findNodeByName('3060 12GB Card')?.id, 'node-gpu');
    assert.equal(graph.findNodeByName('Ampere GPU')?.id, 'node-gpu');

    const edge = graph.createEdge({
      sourceId: 'node-project-jarvis',
      targetId: 'node-gpu',
      type: 'USES',
      confidence: 0.7,
    });
    assert.ok(edge);
    const updatedEdge = graph.updateEdge(edge.id, { type: 'CONFIGURED_WITH', confidence: 0.94, isCurrent: false });
    assert.equal(updatedEdge?.type, 'CONFIGURED_WITH');
    assert.equal(updatedEdge?.confidence, 0.94);
    assert.equal(updatedEdge?.isCurrent, false);
    assert.ok(updatedEdge?.validTo);
  } finally {
    memoryDb.close();
  }
});

test('Phase 2: generalized RAM/LLM/language contradictions, forget helper, and lossless export/import', () => {
  const { memoryDb, graph } = createTestGraph();
  const { memoryDb: db2, graph: graph2 } = createTestGraph();
  try {
    graph.createNode({
      id: 'node-pc',
      entityType: 'device',
      memoryKind: 'semantic',
      name: 'Windows 11 Workstation',
      description: '32 GB RAM workstation',
      projectKey: 'jarvis-core',
      properties: { ramGb: 32 },
    });
    graph.createNode({
      id: 'node-ollama',
      entityType: 'technology',
      memoryKind: 'semantic',
      name: 'Ollama Local Inference',
      aliases: ['Ollama'],
      description: 'Local LLM runtime',
      projectKey: 'jarvis-core',
      properties: { activeModel: 'qwen2.5:7b-instruct-q4_K_M' },
    });
    graph.createNode({
      id: 'node-pref-voice',
      entityType: 'preference',
      memoryKind: 'preference',
      name: 'Language & Voice (pt-PT)',
      description: 'Prefers pt-PT',
      properties: { language: 'pt-PT' },
    });

    const ramCtr = extractAndStoreMemory(graph, {
      text: 'Remember I upgraded my PC to 64 GB RAM today',
      sourceRef: 'chat:ram',
      explicitUserRequest: true,
    });
    assert.equal(ramCtr.contradictions.length, 1);

    const llmCtr = extractAndStoreMemory(graph, {
      text: 'I chose deepseek-r1:8b as my Ollama model for this project',
      sourceRef: 'chat:llm',
      explicitUserRequest: true,
    });
    assert.equal(llmCtr.contradictions.length, 1);
    const preserved = resolveContradiction(graph, llmCtr.contradictions[0].id, 'preserved-both');
    assert.equal(preserved?.status, 'preserved-both');

    const langCtr = extractAndStoreMemory(graph, {
      text: 'Remember I prefer responses in en-GB now',
      sourceRef: 'chat:lang',
      explicitUserRequest: true,
    });
    assert.equal(langCtr.contradictions.length, 1);

    const tempNote = graph.createNode({
      entityType: 'fact',
      memoryKind: 'working',
      name: 'Temporary Wi-Fi Note',
      description: 'Guest password changed for weekend',
      aliases: ['wifi note'],
    });
    const forgot = forgetMatchingMemory(graph, 'forget wifi note');
    assert.equal(forgot.forgottenNodes.length, 1);
    assert.equal(graph.getNode(tempNote.id)?.isCurrent, false);

    // Core project anchor must be protected from natural-language forget
    const protectedForgot = forgetMatchingMemory(graph, 'forget Jarvis Core');
    assert.equal(protectedForgot.forgottenNodes.some((n) => n.id === 'node-project-jarvis'), false);

    const bundle = graph.exportBundle();
    assert.equal(bundle.version, CURRENT_SCHEMA_VERSION);
    const imported = graph2.importBundle(bundle);
    assert.ok(imported.contradictionsAdded >= 1);
    const importedTemp = graph2.getNode(tempNote.id);
    assert.equal(importedTemp?.isCurrent, false);
    assert.ok(importedTemp?.aliases.includes('wifi note'));
  } finally {
    memoryDb.close();
    db2.close();
  }
});

test('Phase 2: SQLite persistence across restart, backup verification, restore, and path-traversal guard', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-test-'));
  const dbFile = path.join(tmpDir, 'jarvis-memory.sqlite');
  const backupDir = path.join(tmpDir, 'backups');
  const backupName = 'snap-1-memory.sqlite';
  const backupPath = path.join(backupDir, backupName);

  try {
    const db1 = new MemoryDatabase({ dbPath: dbFile });
    const g1 = new KnowledgeGraphStore(db1);
    const persisted = g1.createNode({
      entityType: 'project',
      memoryKind: 'project',
      name: 'Nebula Camera Adapter',
      aliases: ['Nebula Cam'],
      description: 'Streams MJPEG over LAN port 8080',
      projectKey: 'ender-3-v3-ke',
    });
    db1.backupTo(backupPath);
    db1.close();

    // Reopen fresh instance to prove real disk persistence
    const db2 = new MemoryDatabase({ dbPath: dbFile });
    const g2 = new KnowledgeGraphStore(db2);
    assert.equal(g2.findNodeByName('Nebula Cam')?.id, persisted.id);
    assert.equal(db2.listBackups(backupDir).length, 1);
    assert.equal(db2.listBackups(backupDir)[0].valid, true);

    // Reject path traversal filenames
    assert.throws(() => db2.restoreFromBackup('../evil-memory.sqlite', backupDir));

    // Delete node and restore from verified backup
    g2.deleteNode(persisted.id);
    assert.equal(g2.getNode(persisted.id), null);

    const restored = db2.restoreFromBackup(backupName, backupDir);
    assert.equal(restored.ok, true);
    assert.ok(restored.safetyBackup);
    assert.equal(g2.findNodeByName('Nebula Cam')?.id, persisted.id);
    assert.equal(db2.checkIntegrity().ok, true);
    assert.equal(db2.rebuildFtsIndex(), 1);
    db2.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 3: BFS blocks restricted intermediate bridges, bm25 + alias matching work, and asOf/strictProjectScope filter accurately', () => {
  const { memoryDb, graph } = createTestGraph();
  try {
    const seed = graph.createNode({
      entityType: 'project',
      memoryKind: 'project',
      name: 'Printer Bridge Seed',
      description: 'Creality Klipper telemetry integration',
      projectKey: 'ender-3-v3-ke',
      privacy: 'project',
    });
    const restrictedBridge = graph.createNode({
      entityType: 'fact',
      memoryKind: 'semantic',
      name: 'Private Credential Vault',
      description: 'Restricted bridge node',
      privacy: 'sensitive',
    });
    const hiddenLeaf = graph.createNode({
      entityType: 'technology',
      memoryKind: 'project',
      name: 'Orca Output Artifact',
      description: 'Should not be reachable across a restricted hop',
      projectKey: 'ender-3-v3-ke',
      privacy: 'project',
    });
    graph.createEdge({ sourceId: seed.id, targetId: restrictedBridge.id, type: 'RELATED_TO' });
    graph.createEdge({ sourceId: restrictedBridge.id, targetId: hiddenLeaf.id, type: 'RELATED_TO' });

    const researchHits = retrieveHybridMemories(graph, {
      query: 'Printer Bridge Seed',
      agentId: 'agent-research',
      maxHops: 2,
      limit: 10,
    });
    assert.ok(researchHits.some((h) => h.node.id === seed.id && h.reasons.includes('fts-bm25')));
    assert.equal(researchHits.some((h) => h.node.id === restrictedBridge.id), false);
    assert.equal(researchHits.some((h) => h.node.id === hiddenLeaf.id), false);

    // Alias hit boosts retrieval
    graph.addAlias('node-gpu', 'Ampere Compute Card');
    const aliasHits = retrieveHybridMemories(graph, {
      query: 'Ampere Compute Card',
      agentId: 'agent-main',
      limit: 5,
    });
    assert.ok(aliasHits.some((h) => h.node.id === 'node-gpu' && h.reasons.includes('alias-match')));

    // strictProjectScope excludes null-project node-user
    const strictHits = retrieveHybridMemories(graph, {
      query: '',
      agentId: 'agent-main',
      projectKey: 'ender-3-v3-ke',
      strictProjectScope: true,
      limit: 20,
    });
    assert.equal(strictHits.some((h) => h.node.id === 'node-user'), false);
    assert.ok(strictHits.some((h) => h.node.id === seed.id));

    // Temporal asOf retrieves a node that was active yesterday even after being marked outdated today
    const past = '2025-01-01T00:00:00.000Z';
    const closed = '2025-06-01T00:00:00.000Z';
    const oldNode = graph.createNode({
      entityType: 'technology',
      memoryKind: 'project',
      name: 'Legacy Firmware v1',
      description: 'Historic firmware snapshot',
      projectKey: 'ender-3-v3-ke',
      privacy: 'project',
      validFrom: past,
      validTo: closed,
      isCurrent: false,
      status: 'outdated',
    });
    const asOfHits = retrieveHybridMemories(graph, {
      query: 'Legacy Firmware',
      agentId: 'agent-main',
      asOf: '2025-03-01T00:00:00.000Z',
      limit: 10,
    });
    assert.ok(asOfHits.some((h) => h.node.id === oldNode.id));
    const currentHits = retrieveHybridMemories(graph, {
      query: 'Legacy Firmware',
      agentId: 'agent-main',
      limit: 10,
    });
    assert.equal(currentHits.some((h) => h.node.id === oldNode.id), false);
  } finally {
    memoryDb.close();
  }
});
