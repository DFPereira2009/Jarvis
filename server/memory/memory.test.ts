import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryDatabase } from './db';
import { KnowledgeGraphStore } from './graph';
import {
  extractAndStoreMemory,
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
