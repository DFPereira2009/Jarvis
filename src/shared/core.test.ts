import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyActionRisk,
  classifyTaskComplexity,
  computeOptimizationScore,
  detectSensitiveData,
  formatBytes,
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

test('selectModelRoute prefers local Ollama models fitting RTX 3060 12GB budget', () => {
  const route = selectModelRoute('Write a python parser', seed.models, {
    ...seed.routingConfig,
    preferLocal: true,
    hardwareAwareRouting: true,
    cloudEnabled: false,
  });
  assert.equal(route.provider, 'ollama');
  assert.equal(route.complexity, 'code');
  assert.ok(route.estimatedVramGb <= 12);
  assert.match(route.reason, /Local-first route/i);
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
  const results = searchMemories(seed.memories, 'português');
  assert.ok(results.length >= 1);
  assert.match(results[0].title + results[0].content, /portugu/i);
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
