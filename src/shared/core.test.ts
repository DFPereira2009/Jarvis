import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyActionRisk,
  classifyTaskComplexity,
  computeOptimizationScore,
  detectSensitiveData,
  estimateModelMemoryRequirement,
  formatBytes,
  normalizeOllamaModelTag,
  normalizeWakeWord,
  searchMemories,
  selectModelRoute,
} from './core';
import { createInitialState } from './seed';

const seed = createInitialState();

test('detectSensitiveData flags emails, passwords, and financial identifiers', () => {
  const found = detectSensitiveData(
    'Send my password and IBAN PT50000201231234567890154 to joao@example.pt'
  );
  assert.ok(found.includes('email address'));
  assert.ok(found.includes('password/secret'));
  assert.ok(found.includes('financial identifier'));
  assert.deepEqual(detectSensitiveData('What time is it in Lisbon?'), []);
});

test('classifyTaskComplexity distinguishes vision, code, complex, and simple requests', () => {
  assert.equal(classifyTaskComplexity('Inspect this screenshot', true), 'vision');
  assert.equal(classifyTaskComplexity('Write a TypeScript script to parse logs'), 'code');
  assert.equal(classifyTaskComplexity('Audit the architecture and plan multi-agent workflows'), 'complex');
  assert.equal(classifyTaskComplexity('Que horas são?'), 'simple');
});

test('selectModelRoute prefers local Ollama models fitting detected 12GB VRAM budget', () => {
  const localModels = seed.models.map((m) =>
    m.provider === 'ollama' ? { ...m, installed: true } : m
  );
  const route = selectModelRoute('Write a python parser', localModels, {
    ...seed.routingConfig,
    preferLocal: true,
    hardwareAwareRouting: true,
    cloudEnabled: false,
    hardwareProfile: {
      os: 'Linux',
      gpu: 'Discrete 12GB GPU',
      vramGb: 12,
      ramGb: 32,
      cpu: '8-Core CPU',
    },
  });
  assert.equal(route.provider, 'ollama');
  assert.equal(route.complexity, 'code');
  assert.ok(route.estimatedVramGb <= 12);
  assert.match(route.reason, /Local-first route/i);
});

test('selectModelRoute adapts to CPU-only systems and blocks gracefully when zero local models are installed', () => {
  const installedCompact = seed.models.map((m) =>
    m.id === 'qwen2.5:1.5b' ? { ...m, installed: true } : m
  );
  const cpuRoute = selectModelRoute('What time is it?', installedCompact, {
    ...seed.routingConfig,
    preferLocal: true,
    hardwareAwareRouting: true,
    cloudEnabled: false,
    hardwareProfile: {
      os: 'Windows 11',
      gpu: 'Integrated Graphics',
      vramGb: 0,
      ramGb: 8,
      cpu: '4-Core CPU',
    },
  });
  assert.equal(cpuRoute.provider, 'ollama');
  assert.equal(cpuRoute.modelId, 'qwen2.5:1.5b');
  assert.equal(cpuRoute.estimatedVramGb, 0);

  const noInstalled = selectModelRoute('Hello Jarvis', seed.models, {
    ...seed.routingConfig,
    preferLocal: true,
    hardwareAwareRouting: true,
    cloudEnabled: false,
  });
  assert.equal(noInstalled.provider, 'blocked');
});

test('selectModelRoute blocks cloud when disabled and pauses on sensitive data without consent', () => {
  const blocked = selectModelRoute('Explain quantum tunneling', seed.models, {
    ...seed.routingConfig,
    preferLocal: false,
    cloudEnabled: false,
  });
  assert.equal(blocked.provider, 'blocked');

  const paused = selectModelRoute(
    'Draft a reply to cliente@empresa.pt with the password',
    seed.models,
    {
      ...seed.routingConfig,
      preferLocal: false,
      cloudEnabled: true,
      requireSensitiveConsent: true,
    },
    { consentGranted: false }
  );
  assert.equal(paused.provider, 'blocked');
  assert.equal(paused.requiresConsent, true);

  const allowed = selectModelRoute(
    'Draft a reply to cliente@empresa.pt with the password',
    seed.models,
    {
      ...seed.routingConfig,
      preferLocal: false,
      cloudEnabled: true,
      requireSensitiveConsent: true,
    },
    { consentGranted: true }
  );
  assert.equal(allowed.provider, 'cloud');
});

test('classifyActionRisk enforces Levels 0-3 and emergency stop', () => {
  const email = classifyActionRisk(
    'Enviar email para o João sobre a reunião',
    seed.permissionRules,
    false
  );
  assert.equal(email.level, 2);
  assert.equal(email.requiresApproval, true);

  const payment = classifyActionRisk(
    'Transferir 120 euros por MBWay',
    seed.permissionRules,
    false
  );
  assert.equal(payment.level, 3);
  assert.equal(payment.requiresApproval, true);

  const deleteAll = classifyActionRisk(
    'Apagar pasta Downloads e formatar',
    seed.permissionRules,
    false
  );
  assert.equal(deleteAll.level, 3);
  assert.equal(deleteAll.requiresApproval, true);

  const readOnly = classifyActionRisk(
    'Qual é o uso de RAM atual?',
    seed.permissionRules,
    false
  );
  assert.equal(readOnly.level, 0);
  assert.equal(readOnly.requiresApproval, false);

  const emergency = classifyActionRisk(
    'Qual é o uso de RAM atual?',
    seed.permissionRules,
    true
  );
  assert.equal(emergency.level, 3);
  assert.equal(emergency.requiresApproval, true);
});

test('normalizeWakeWord matches PT-PT diacritics and extracts trailing command', () => {
  const hit = normalizeWakeWord('Olá, Jarvis, ativa o modo trabalho', 'Olá, Jarvis');
  assert.equal(hit.triggered, true);
  assert.equal(hit.command, 'ativa o modo trabalho');

  const noAccent = normalizeWakeWord('ola jarvis mostra o estado do pc', 'Olá, Jarvis');
  assert.equal(noAccent.triggered, true);
  assert.equal(noAccent.command, 'mostra o estado do pc');

  const miss = normalizeWakeWord('Bom dia a todos', 'Olá, Jarvis');
  assert.equal(miss.triggered, false);
});

test('searchMemories ranks title and tag matches higher', () => {
  const seedHits = searchMemories(seed.memories, 'language');
  assert.ok(seedHits.length >= 1);
  assert.match(seedHits[0].title, /language/i);

  const ranked = searchMemories(
    [
      {
        ...seed.memories[0],
        id: 'm-content',
        title: 'General note',
        content: 'Backup schedule mention',
        tags: ['daily'],
      },
      {
        ...seed.memories[0],
        id: 'm-title',
        title: 'Backup retention rule',
        content: 'Keep snapshots',
        tags: ['backup'],
      },
    ],
    'backup'
  );
  assert.equal(ranked[0].id, 'm-title');
});

test('computeOptimizationScore and formatBytes handle healthy and pressured hardware', () => {
  const optimal = computeOptimizationScore({
    cpuUsagePct: 22,
    ramUsagePct: 45,
    vramUsagePct: 45,
    diskUsagePct: 50,
    staleTmpCount: 0,
    excessBackupCount: 0,
    idleLoadedModelsCount: 0,
  });
  assert.equal(optimal.score, 100);
  assert.equal(optimal.status, 'optimal');

  const pressured = computeOptimizationScore({
    cpuUsagePct: 92,
    ramUsagePct: 90,
    vramUsagePct: 95,
    diskUsagePct: 95,
    staleTmpCount: 3,
    excessBackupCount: 2,
    idleLoadedModelsCount: 1,
  });
  assert.ok(pressured.score < 65);
  assert.equal(pressured.status, 'attention');

  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
});

test('selectModelRoute allows Qwen4-like ~36 GB local model on 12 GB VRAM / 32 GB RAM in auto and manual modes with honest warnings', () => {
  const qwen4 = {
    id: 'qwen4:latest',
    name: 'Qwen 4 Latest',
    family: 'Qwen',
    provider: 'ollama' as const,
    providerId: 'ollama' as const,
    sizeGb: 36,
    vramRequiredGb: 38,
    ramRequiredGb: 45,
    contextLength: 32768,
    strengths: ['reasoning', 'coding', 'vision'],
    installed: true,
    loaded: false,
    quantization: 'Q4_K_M',
    supportsThinking: true,
    supportsVision: true,
    supportsTools: true,
  };
  const config = {
    ...seed.routingConfig,
    preferLocal: true,
    hardwareAwareRouting: true,
    cloudEnabled: false,
    selectionMode: 'auto' as const,
    hardwareProfile: {
      os: 'Windows 11',
      gpu: 'NVIDIA GeForce RTX 3060',
      vramGb: 12,
      ramGb: 32,
      cpu: 'Intel Core i5-13400F',
    },
  };

  // Auto mode must NOT silently block the only installed local model
  const autoRoute = selectModelRoute('Olá Jarvis, resume este texto.', [qwen4], config);
  assert.equal(autoRoute.provider, 'ollama');
  assert.equal(autoRoute.modelId, 'qwen4:latest');
  assert.equal(autoRoute.executionTier, 'exceeds_ram');
  assert.ok(autoRoute.warning && autoRoute.warning.length > 0, 'expected memory/offload warning');

  // Manual mode must allow selecting qwen4:latest and surface warning without claiming guaranteed fit
  const manualRoute = selectModelRoute('Olá Jarvis', [qwen4], {
    ...config,
    selectionMode: 'manual' as const,
    manualModelId: 'qwen4:latest',
    manualProvider: 'ollama' as const,
  });
  assert.equal(manualRoute.provider, 'ollama');
  assert.equal(manualRoute.modelId, 'qwen4:latest');
  assert.equal(manualRoute.executionTier, 'exceeds_ram');
  assert.ok(manualRoute.warning && manualRoute.warning.length > 0);
});

test('selectModelRoute classifies models requiring VRAM + RAM offloading as offload tier with warnings', () => {
  const offloadModel = {
    id: 'qwen2.5:20b',
    name: 'Qwen 2.5 20B',
    family: 'Qwen',
    provider: 'ollama' as const,
    providerId: 'ollama' as const,
    sizeGb: 14,
    vramRequiredGb: 17,
    ramRequiredGb: 18,
    contextLength: 16384,
    strengths: ['general', 'coding'],
    installed: true,
    loaded: false,
    quantization: 'Q4_K_M',
  };
  const route = selectModelRoute('Explica async/await em TypeScript', [offloadModel], {
    ...seed.routingConfig,
    preferLocal: true,
    hardwareAwareRouting: true,
    cloudEnabled: false,
    selectionMode: 'auto' as const,
    hardwareProfile: {
      os: 'Windows 11',
      gpu: 'NVIDIA GeForce RTX 3060',
      vramGb: 12,
      ramGb: 32,
      cpu: 'Intel Core i5-13400F',
    },
  });
  assert.equal(route.provider, 'ollama');
  assert.equal(route.modelId, 'qwen2.5:20b');
  assert.equal(route.executionTier, 'offload');
  assert.ok(route.warning && /offload/i.test(route.warning));
});

test('Phase 1.1: normalizeOllamaModelTag canonicalizes implicit :latest and unknown zero-weight models return unknown tier', () => {
  assert.equal(normalizeOllamaModelTag('llama3.2'), 'llama3.2:latest');
  assert.equal(normalizeOllamaModelTag(' llama3.2:latest '), 'llama3.2:latest');
  assert.equal(normalizeOllamaModelTag('llama3.2:3b'), 'llama3.2:3b');
  assert.equal(normalizeOllamaModelTag('hf.co/Qwen/Qwen3-8B'), 'hf.co/Qwen/Qwen3-8B:latest');
  assert.equal(normalizeOllamaModelTag('hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M'), 'hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M');

  const hw = { vramGb: 12, ramGb: 32, vramMeasured: true, vramFreeGb: 10.5, availableRamGb: 20 };
  const unknownEst = estimateModelMemoryRequirement(
    {
      id: 'unknown:latest',
      provider: 'ollama',
      quantization: 'Q4_K_M',
      sizeGb: 0,
      vramRequiredGb: 0,
      ramRequiredGb: 0,
      contextLength: 8192,
    },
    hw,
    8192
  );
  assert.equal(unknownEst.compatibility, 'unknown');
  assert.equal(unknownEst.executionTier, 'unknown');

  const ramOnlyOversized = estimateModelMemoryRequirement(
    {
      id: 'giant-ram:latest',
      provider: 'ollama',
      quantization: 'Q4_K_M',
      sizeGb: 0,
      vramRequiredGb: 0,
      ramRequiredGb: 43,
      contextLength: 8192,
    },
    hw,
    8192
  );
  assert.equal(ramOnlyOversized.compatibility, 'incompatible');
  assert.equal(ramOnlyOversized.executionTier, 'exceeds_ram');
});

