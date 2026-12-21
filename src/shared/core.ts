import type {
  AiRoutingConfig,
  MemoryItem,
  ModelInfo,
  PermissionLevel,
  PermissionRule,
  RoutingDecision,
  TaskComplexity,
} from './types';

export interface ClassificationResult {
  action: string;
  level: PermissionLevel;
  reason: string;
  preview: string;
  target: string;
  requiresApproval: boolean;
}

const SENSITIVE_DATA_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'email address', regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i },
  { label: 'password/secret', regex: /\b(password|passphrase|senha|palavra-passe|api[ _-]?key|token|secret)\b/i },
  { label: 'financial identifier', regex: /\b(iban|mbway|cartao|cartão|credit card|cvv|nib|transferencia|transferência)\b/i },
  { label: 'personal ID', regex: /\b(nif|cartao de cidadao|cartão de cidadão|passaporte|ssn)\b/i },
];

export function detectSensitiveData(text: string): string[] {
  const found: string[] = [];
  for (const pattern of SENSITIVE_DATA_PATTERNS) {
    if (pattern.regex.test(text)) {
      found.push(pattern.label);
    }
  }
  return found;
}

export function classifyTaskComplexity(text: string, hasImage = false): TaskComplexity {
  if (hasImage) return 'vision';
  const lower = text.toLowerCase();
  if (
    /\b(code|codigo|código|typescript|python|kotlin|script|debug|refactor|function|api|sql|regex|bug|compilar)\b/.test(
      lower
    )
  ) {
    return 'code';
  }
  if (
    /\b(architect|arquitetura|plan|plano|compare|comparar|analyze|analisar|audit|auditoria|strategy|multi-agent|workflow|automação|automacao|research|pesquisar)\b/.test(
      lower
    ) || text.length > 260
  ) {
    return 'complex';
  }
  if (
    /\b(horas?|tempo|abrir|open|status|estado|pausa|pause|play|volume|olá|ola|bom dia|boa noite|timer|lembrar|lembrete)\b/.test(
      lower
    ) && text.length < 80
  ) {
    return 'simple';
  }
  return 'standard';
}

export function selectModelRoute(
  text: string,
  models: ModelInfo[],
  config: AiRoutingConfig,
  options: {
    hasImage?: boolean;
    hasAttachment?: boolean;
    extraContext?: string;
    consentGranted?: boolean;
    preferredModelId?: string;
  } = {}
): RoutingDecision {
  const complexity = classifyTaskComplexity(text, Boolean(options.hasImage));
  const sensitiveSet = new Set(detectSensitiveData(text));
  if (options.extraContext) {
    for (const label of detectSensitiveData(options.extraContext)) {
      sensitiveSet.add(label);
    }
  }
  if (options.hasImage) {
    sensitiveSet.add('image attachment');
  }
  if (options.hasAttachment) {
    sensitiveSet.add('file attachment');
  }
  const sensitiveDetected = [...sensitiveSet];
  const vramBudget = config.hardwareProfile.vramGb;
  const ramBudget = config.hardwareProfile.ramGb;

  const localCandidates = models
    .filter((m) => m.provider === 'ollama' && m.installed)
    .filter((m) =>
      config.hardwareAwareRouting
        ? m.vramRequiredGb <= vramBudget && m.ramRequiredGb <= ramBudget
        : true
    )
    .filter((m) => (options.hasImage ? Boolean(m.supportsVision) : true));

  const preferred = options.preferredModelId
    ? models.find((m) => m.id === options.preferredModelId)
    : undefined;

  if (preferred) {
    if (preferred.provider === 'ollama' && preferred.installed) {
      return {
        provider: 'ollama',
        modelId: preferred.id,
        modelName: preferred.name,
        complexity,
        reason: `Explicitly assigned local model (${preferred.vramRequiredGb} GB VRAM within ${vramBudget > 0 ? `${vramBudget} GB VRAM` : `${ramBudget} GB system RAM`} budget).`,
        requiresConsent: false,
        sensitiveDetected,
        estimatedVramGb: preferred.vramRequiredGb,
      };
    }
    if (preferred.provider === 'cloud' && !config.cloudEnabled) {
      return {
        provider: 'blocked',
        modelId: preferred.id,
        modelName: preferred.name,
        complexity,
        reason: 'Cloud provider is disabled by local-first policy. Enable cloud fallback in AI Control Center.',
        requiresConsent: false,
        sensitiveDetected,
        estimatedVramGb: 0,
      };
    }
  }

  // Pick best local model based on task complexity
  let chosenLocal: ModelInfo | undefined;
  if (config.preferLocal && localCandidates.length > 0) {
    if (complexity === 'vision') {
      chosenLocal = localCandidates.find((m) => m.supportsVision);
    } else if (complexity === 'code') {
      chosenLocal =
        localCandidates.find((m) => m.strengths.includes('coding')) ??
        localCandidates.find((m) => m.id === config.activeLocalModelId) ??
        localCandidates[0];
    } else if (complexity === 'complex') {
      chosenLocal =
        localCandidates.find((m) => m.strengths.includes('reasoning')) ??
        [...localCandidates].sort((a, b) => b.vramRequiredGb - a.vramRequiredGb)[0];
    } else {
      chosenLocal =
        localCandidates.find((m) => m.id === config.activeLocalModelId) ??
        [...localCandidates].sort((a, b) => a.vramRequiredGb - b.vramRequiredGb)[0];
    }
  }

  if (chosenLocal) {
    return {
      provider: 'ollama',
      modelId: chosenLocal.id,
      modelName: chosenLocal.name,
      complexity,
      reason: `Local-first route: ${chosenLocal.name} handles ${complexity} tasks locally using ~${chosenLocal.vramRequiredGb} GB / ${vramBudget} GB VRAM.`,
      requiresConsent: false,
      sensitiveDetected,
      estimatedVramGb: chosenLocal.vramRequiredGb,
    };
  }

  // Cloud path only if explicitly enabled
  const cloudModel =
    models.find((m) => m.provider === 'cloud' && m.id === config.activeCloudModelId) ??
    models.find((m) => m.provider === 'cloud');

  if (!config.cloudEnabled || !cloudModel) {
    return {
      provider: 'blocked',
      modelId: 'none',
      modelName: 'No eligible model',
      complexity,
      reason: options.hasImage
        ? 'No local vision model fits current filters and cloud fallback is disabled.'
        : 'Local-first policy blocked cloud execution because cloud providers are disabled.',
      requiresConsent: false,
      sensitiveDetected,
      estimatedVramGb: 0,
    };
  }

  if (config.requireSensitiveConsent && sensitiveDetected.length > 0 && !options.consentGranted) {
    return {
      provider: 'blocked',
      modelId: cloudModel.id,
      modelName: cloudModel.name,
      complexity,
      reason: `Paused before cloud transmission: detected ${sensitiveDetected.join(', ')}. Explicit user authorization is required.`,
      requiresConsent: true,
      sensitiveDetected,
      estimatedVramGb: 0,
    };
  }

  return {
    provider: 'cloud',
    modelId: cloudModel.id,
    modelName: cloudModel.name,
    complexity,
    reason:
      sensitiveDetected.length > 0
        ? `Cloud provider authorized by user for ${complexity} task via ${cloudModel.name}.`
        : `Cloud adapter (${cloudModel.name}) selected because cloud fallback is enabled for ${complexity} execution.`,
    requiresConsent: false,
    sensitiveDetected,
    estimatedVramGb: 0,
  };
}

export function classifyActionRisk(
  commandText: string,
  rules: PermissionRule[],
  emergencyStop: boolean
): ClassificationResult {
  const lower = commandText.toLowerCase();

  if (emergencyStop) {
    return {
      action: 'emergency_blocked',
      level: 3,
      reason: 'Emergency Stop is active. No tool executions or automations may run.',
      preview: commandText,
      target: 'Global Execution Guard',
      requiresApproval: true,
    };
  }

  const ruleMap = new Map(rules.map((r) => [r.action, r]));

  const evaluateRule = (
    actionKey: string,
    fallbackLevel: PermissionLevel,
    target: string,
    reason: string
  ): ClassificationResult => {
    const rule = ruleMap.get(actionKey);
    const level = rule ? (Math.max(fallbackLevel, rule.level) as PermissionLevel) : fallbackLevel;
    const auto = rule ? rule.autoExecute && fallbackLevel < 2 : level <= 1;
    return {
      action: actionKey,
      level,
      reason,
      preview: commandText.trim(),
      target,
      requiresApproval: fallbackLevel >= 2 || level >= 2 || !auto,
    };
  };

  if (
    /\b(transferir|pagamento|pagar|comprar|purchase|bank|banco|mbway|iban|financial|fatura|invoice|crypto|checkout)\b/.test(
      lower
    )
  ) {
    return evaluateRule(
      'financial_transaction',
      3,
      'Financial / Payments',
      'Financial operations are Level 3 critical and never execute without explicit authorization.'
    );
  }

  if (
    /\b(apagar tudo|delete all|eliminar pasta|formatar|rm -rf|remove-item|wipe|destruir|uninstall|desinstalar|limpar disco|bulk delete)\b/.test(
      lower
    )
  ) {
    return evaluateRule(
      'bulk_delete',
      3,
      'Local Filesystem',
      'Destructive bulk deletion requires Level 3 authorization with execution preview.'
    );
  }

  if (/\b(instalar|install|winget|choco|apt install|npm install -g)\b/.test(lower)) {
    return evaluateRule(
      'install_software',
      2,
      'System Package Manager',
      'Installing software modifies system state and requires Level 2 confirmation.'
    );
  }

  if (/\b(email|e-mail|mail|gmail|enviar correio)\b/.test(lower)) {
    return evaluateRule(
      'send_email',
      2,
      'Gmail / Outbound Mail',
      'Sending external emails requires Level 2 user confirmation.'
    );
  }

  if (/\b(whatsapp|telegram|sms|enviar mensagem|send message|mandar mensagem)\b/.test(lower)) {
    return evaluateRule(
      'send_message',
      2,
      'Messaging Integration',
      'Sending external messages requires Level 2 user confirmation.'
    );
  }

  if (/\b(criar documento|create document|nova nota|create note|guardar memoria|guardar memória|criar tarefa|create task)\b/.test(lower)) {
    return evaluateRule(
      'create_document',
      1,
      'Local Workspace',
      'Creating ordinary local documents or tasks is a reversible Level 1 action.'
    );
  }

  if (/\b(abrir|open|lançar|launch|iniciar|start app)\b/.test(lower)) {
    return evaluateRule(
      'open_app',
      1,
      'Application Launcher',
      'Launching applications is a reversible Level 1 action.'
    );
  }

  return evaluateRule(
    'read_system',
    0,
    'Local Read-Only Telemetry',
    'Read-only information retrieval executes automatically at Level 0.'
  );
}

export function searchMemories(memories: MemoryItem[], query: string): MemoryItem[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return memories;
  const terms = trimmed.split(/\s+/).filter(Boolean);

  return memories
    .map((m) => {
      const hayTitle = m.title.toLowerCase();
      const hayContent = m.content.toLowerCase();
      const hayTags = m.tags.join(' ').toLowerCase();
      const hayCat = m.category.toLowerCase();
      let score = 0;

      for (const term of terms) {
        if (hayTitle.includes(term)) score += 5;
        if (hayTags.includes(term)) score += 4;
        if (hayCat.includes(term)) score += 3;
        if (hayContent.includes(term)) score += 2;
      }
      if (hayTitle.includes(trimmed) || hayContent.includes(trimmed)) {
        score += 4;
      }
      return { item: m, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}

export function normalizeWakeWord(transcript: string, wakeWord: string): {
  triggered: boolean;
  command: string;
} {
  const cleanTranscript = transcript
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.,!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const cleanWake = wakeWord
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.,!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const idx = cleanTranscript.indexOf(cleanWake);
  if (idx === -1) {
    return { triggered: false, command: transcript.trim() };
  }

  const after = cleanTranscript.slice(idx + cleanWake.length).trim();
  return { triggered: true, command: after };
}

export function formatPermissionLabel(level: PermissionLevel): string {
  switch (level) {
    case 0:
      return 'Level 0 · Read-only';
    case 1:
      return 'Level 1 · Reversible';
    case 2:
      return 'Level 2 · Confirmation';
    case 3:
      return 'Level 3 · Critical';
  }
}

export function formatDuration(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export interface OptimizationScoreInput {
  cpuUsagePct: number;
  ramUsagePct: number;
  vramUsagePct: number;
  diskUsagePct: number;
  staleTmpCount: number;
  excessBackupCount: number;
  idleLoadedModelsCount: number;
}

export function computeOptimizationScore(input: OptimizationScoreInput): {
  score: number;
  status: 'optimal' | 'good' | 'attention';
} {
  const clampPct = (v: number) => Math.max(0, Math.min(100, Number.isFinite(v) ? v : 0));
  const cpu = clampPct(input.cpuUsagePct);
  const ram = clampPct(input.ramUsagePct);
  const vram = clampPct(input.vramUsagePct);
  const disk = clampPct(input.diskUsagePct);

  let penalty = 0;
  if (cpu > 55) penalty += (cpu - 55) * 0.45;
  if (ram > 60) penalty += (ram - 60) * 0.5;
  if (vram > 70) penalty += (vram - 70) * 0.35;
  if (disk > 80) penalty += (disk - 80) * 0.65;
  penalty += Math.min(10, Math.max(0, input.staleTmpCount) * 2);
  penalty += Math.min(8, Math.max(0, input.excessBackupCount) * 2);
  penalty += Math.min(12, Math.max(0, input.idleLoadedModelsCount) * 6);

  const score = Math.max(10, Math.min(100, Math.round(100 - penalty)));
  const status: 'optimal' | 'good' | 'attention' =
    score >= 85 ? 'optimal' : score >= 65 ? 'good' : 'attention';

  return { score, status };
}
