import type {
  AiProviderId,
  AiRoutingConfig,
  MemoryItem,
  ModelExecutionTier,
  ModelInfo,
  PermissionLevel,
  PermissionRule,
  RoutingDecision,
  TaskComplexity,
} from './types';

export function resolveModelProviderId(
  model?: Pick<ModelInfo, 'id' | 'provider' | 'providerId'> | null,
  fallback: AiProviderId = 'openrouter'
): AiProviderId {
  if (!model) return fallback;
  if (
    model.providerId === 'ollama' ||
    model.providerId === 'openrouter' ||
    model.providerId === 'nvidia' ||
    model.providerId === 'gemini'
  ) {
    return model.providerId;
  }
  if (model.provider === 'ollama') return 'ollama';
  if (model.id.startsWith('nvidia:')) return 'nvidia';
  if (model.id.startsWith('openrouter:')) return 'openrouter';
  if (model.id.startsWith('gemini-')) return 'gemini';
  return fallback;
}

/**
 * Canonicalizes an Ollama model tag so implicit `:latest` matches explicit `:latest`
 * (e.g. `llama3.2` and `llama3.2:latest` normalize to `llama3.2:latest`).
 */
export function normalizeOllamaModelTag(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed.includes(':') ? trimmed : `${trimmed}:latest`;
}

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

export interface ModelMemoryEstimate {
  estimatedRamGb: number;
  estimatedVramGb: number;
  kvCacheGb: number;
  vramVerified: boolean;
  compatibility: 'recommended' | 'compatible' | 'tight' | 'incompatible' | 'unknown';
  executionTier?: ModelExecutionTier;
  warning?: string;
  reason: string;
}

export function estimateModelMemoryRequirement(
  model: Pick<
    ModelInfo,
    'id' | 'provider' | 'sizeGb' | 'vramRequiredGb' | 'ramRequiredGb' | 'contextLength' | 'quantization'
  >,
  hardware: {
    vramGb: number;
    ramGb: number;
    vramMeasured?: boolean;
    vramFreeGb?: number | null;
    availableRamGb?: number | null;
  },
  contextWindow?: number
): ModelMemoryEstimate {
  if (model.provider === 'cloud') {
    return {
      estimatedRamGb: 0,
      estimatedVramGb: 0,
      kvCacheGb: 0,
      vramVerified: false,
      compatibility: 'compatible',
      reason: 'Runs remotely on cloud infrastructure; no local GPU/RAM weights required.',
    };
  }

  const weightGb =
    model.sizeGb > 0
      ? model.sizeGb
      : model.vramRequiredGb > 0
        ? Number((model.vramRequiredGb * 0.85).toFixed(1))
        : model.ramRequiredGb > 0
          ? Number((model.ramRequiredGb * 0.65).toFixed(1))
          : 0;

  if (weightGb <= 0) {
    return {
      estimatedRamGb: model.ramRequiredGb > 0 ? model.ramRequiredGb : 0,
      estimatedVramGb: 0,
      kvCacheGb: 0,
      vramVerified: false,
      compatibility: 'unknown',
      executionTier: 'unknown',
      warning: 'Model size metadata is unavailable; performance and memory fit cannot be confirmed.',
      reason: 'Model size metadata is unavailable; refresh Ollama to inspect real memory requirements.',
    };
  }

  const effectiveCtx = Math.max(
    512,
    Math.min(131072, contextWindow ?? (model.contextLength > 0 ? Math.min(model.contextLength, 8192) : 4096))
  );
  // Rough KV-cache + runtime overhead estimate scaled by model weight & context length
  const kvCacheGb = Number(Math.max(0.3, (effectiveCtx / 8192) * Math.max(0.6, weightGb * 0.16)).toFixed(1));
  const estimatedRamGb = Number(Math.max(model.ramRequiredGb || 0, weightGb + kvCacheGb + 0.8).toFixed(1));
  const estimatedVramGb = hardware.vramGb > 0 ? Number((weightGb + kvCacheGb).toFixed(1)) : 0;

  const vramMeasured = Boolean(hardware.vramMeasured && hardware.vramGb > 0);
  const effectiveVramBudget =
    vramMeasured && typeof hardware.vramFreeGb === 'number' && hardware.vramFreeGb > 0
      ? hardware.vramFreeGb
      : hardware.vramGb;
  const effectiveRamBudget =
    typeof hardware.availableRamGb === 'number' && hardware.availableRamGb > 0
      ? Math.max(hardware.availableRamGb, hardware.ramGb * 0.55)
      : hardware.ramGb;

  if (vramMeasured && effectiveVramBudget >= estimatedVramGb + 1.2) {
    return {
      estimatedRamGb,
      estimatedVramGb,
      kvCacheGb,
      vramVerified: true,
      compatibility: 'recommended',
      executionTier: 'vram',
      reason: `Fits in VRAM (~${estimatedVramGb} GB est. incl. ${effectiveCtx} ctx vs ${effectiveVramBudget.toFixed(1)} GB VRAM).`,
    };
  }

  if (vramMeasured && effectiveVramBudget >= estimatedVramGb) {
    return {
      estimatedRamGb,
      estimatedVramGb,
      kvCacheGb,
      vramVerified: true,
      compatibility: 'tight',
      executionTier: 'vram',
      warning: `Tight VRAM fit (~${estimatedVramGb} GB est. vs ${effectiveVramBudget.toFixed(1)} GB free VRAM).`,
      reason: `Tight VRAM fit (~${estimatedVramGb} GB est. vs ${effectiveVramBudget.toFixed(1)} GB measured VRAM); consider lower context or closing GPU apps.`,
    };
  }

  if (hardware.ramGb > 0 && estimatedRamGb > hardware.ramGb * 0.92) {
    const warning = `Likely exceeds available system memory (~${estimatedRamGb} GB est. vs ${hardware.ramGb.toFixed(1)} GB RAM). Loading may be slow, swap heavily, or fail — execution is not guaranteed.`;
    return {
      estimatedRamGb,
      estimatedVramGb,
      kvCacheGb,
      vramVerified: vramMeasured,
      compatibility: 'incompatible',
      executionTier: 'exceeds_ram',
      warning,
      reason: `Likely exceeds system RAM (~${estimatedRamGb} GB est. — weights ${weightGb.toFixed(1)} GB + KV ${kvCacheGb} GB vs ${hardware.ramGb.toFixed(1)} GB RAM). VRAM + RAM offload or heavy swapping expected; execution is not guaranteed.`,
    };
  }

  if (hardware.vramGb > 0 && !vramMeasured) {
    const fitsRam = effectiveRamBudget >= estimatedRamGb;
    const needsOffload = estimatedVramGb > hardware.vramGb;
    const warning = needsOffload
      ? `Requires VRAM + RAM offloading (~${estimatedVramGb} GB est. vs ${hardware.vramGb.toFixed(1)} GB VRAM); responses and cold loading may be slower.`
      : undefined;
    return {
      estimatedRamGb,
      estimatedVramGb,
      kvCacheGb,
      vramVerified: false,
      compatibility: fitsRam ? 'compatible' : 'tight',
      executionTier: needsOffload ? 'offload' : 'vram',
      ...(warning ? { warning } : {}),
      reason: needsOffload
        ? `Requires VRAM + RAM offloading (~${estimatedVramGb} GB est. vs ${hardware.vramGb.toFixed(1)} GB VRAM, ~${estimatedRamGb} GB system RAM incl. ${effectiveCtx} ctx).`
        : `VRAM availability is unverified; estimated ~${estimatedVramGb} GB VRAM or ~${estimatedRamGb} GB system RAM (incl. ${effectiveCtx} ctx).`,
    };
  }

  if (effectiveRamBudget >= estimatedRamGb + 2) {
    const warning =
      hardware.vramGb > 0
        ? `Requires VRAM + RAM offloading (~${estimatedRamGb} GB est. vs ${hardware.vramGb.toFixed(1)} GB VRAM); cold loading and generation may be slower.`
        : undefined;
    return {
      estimatedRamGb,
      estimatedVramGb: hardware.vramGb > 0 ? estimatedVramGb : 0,
      kvCacheGb,
      vramVerified: vramMeasured,
      compatibility: hardware.vramGb > 0 ? 'compatible' : 'recommended',
      executionTier: hardware.vramGb > 0 ? 'offload' : 'vram',
      ...(warning ? { warning } : {}),
      reason:
        hardware.vramGb > 0
          ? `Requires VRAM + RAM offloading (~${estimatedRamGb} GB est. vs ${hardware.vramGb.toFixed(1)} GB VRAM and ${hardware.ramGb.toFixed(1)} GB RAM).`
          : `Fits system RAM for CPU inference (~${estimatedRamGb} GB est. vs ${hardware.ramGb.toFixed(1)} GB RAM).`,
    };
  }

  const warning = `Requires VRAM + RAM offloading with tight memory headroom (~${estimatedRamGb} GB est. vs ${effectiveRamBudget.toFixed(1)} GB available RAM).`;
  return {
    estimatedRamGb,
    estimatedVramGb,
    kvCacheGb,
    vramVerified: vramMeasured,
    compatibility: 'tight',
    executionTier: 'offload',
    warning,
    reason: `Memory headroom is tight (~${estimatedRamGb} GB est. vs ${effectiveRamBudget.toFixed(1)} GB available RAM); offloading may slow responses.`,
  };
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
  const vramFreeBudget = config.hardwareProfile.vramFreeGb;
  const availableRamBudget = config.hardwareProfile.availableRamGb;
  const selectionMode: 'auto' | 'manual' = config.selectionMode === 'manual' ? 'manual' : 'auto';

  // Strict MANUAL selection mode: NEVER silently substitute another model.
  if (selectionMode === 'manual') {
    const manualId =
      options.preferredModelId ||
      config.manualModelId ||
      (config.manualProvider && config.manualProvider !== 'ollama'
        ? config.activeCloudModelId
        : config.activeLocalModelId);

    if (!manualId) {
      const configuredProviderId: AiProviderId | undefined =
        config.manualProvider === 'ollama' ||
        config.manualProvider === 'openrouter' ||
        config.manualProvider === 'nvidia' ||
        config.manualProvider === 'gemini'
          ? config.manualProvider
          : undefined;
      return {
        provider: 'blocked',
        ...(configuredProviderId ? { providerId: configuredProviderId } : {}),
        modelId: 'none',
        modelName: 'No manual model selected',
        complexity,
        selectionMode: 'manual',
        errorCode: 'invalid_config',
        fallbackApplied: false,
        reason: 'Manual mode is active, but no model is selected. Pick a model in AI Control Center or switch to Automatic.',
        requiresConsent: false,
        sensitiveDetected,
        estimatedVramGb: 0,
      };
    }

    const normalizedManualId = normalizeOllamaModelTag(manualId);
    const manualModel =
      models.find((m) => m.id === manualId) ??
      models.find((m) => m.provider === 'ollama' && normalizeOllamaModelTag(m.id) === normalizedManualId);
    if (!manualModel) {
      const inferredProviderId: AiProviderId =
        config.manualProvider === 'ollama' ||
        config.manualProvider === 'openrouter' ||
        config.manualProvider === 'nvidia' ||
        config.manualProvider === 'gemini'
          ? config.manualProvider
          : resolveModelProviderId(
              {
                id: manualId,
                provider:
                  manualId.startsWith('nvidia:') ||
                  manualId.startsWith('openrouter:') ||
                  manualId.startsWith('gemini-')
                    ? 'cloud'
                    : 'ollama',
              },
              'ollama'
            );
      return {
        provider: 'blocked',
        providerId: inferredProviderId,
        modelId: manualId,
        modelName: manualId,
        complexity,
        selectionMode: 'manual',
        errorCode: 'model_not_found',
        fallbackApplied: false,
        reason: `Manually selected model "${manualId}" is not available. Refresh Ollama or choose another model — Jarvis will not silently replace it.`,
        requiresConsent: false,
        sensitiveDetected,
        estimatedVramGb: 0,
      };
    }

    if (manualModel.provider === 'ollama') {
      if (config.lastOllamaStatus === 'offline' || manualModel.availabilityStatus === 'offline') {
        return {
          provider: 'blocked',
          providerId: 'ollama',
          modelId: manualModel.id,
          modelName: manualModel.name,
          complexity,
          selectionMode: 'manual',
          errorCode: 'connection_failed',
          executionTier: 'unavailable',
          fallbackApplied: false,
          reason: `Manually selected local model "${manualModel.name}" cannot run because Ollama is offline at ${config.ollamaUrl}.`,
          requiresConsent: false,
          sensitiveDetected,
          estimatedVramGb: manualModel.vramRequiredGb,
        };
      }
      if (!manualModel.installed) {
        return {
          provider: 'blocked',
          providerId: 'ollama',
          modelId: manualModel.id,
          modelName: manualModel.name,
          complexity,
          selectionMode: 'manual',
          errorCode: 'not_installed',
          executionTier: 'unavailable',
          fallbackApplied: false,
          reason: `Manually selected model "${manualModel.id}" is not installed in Ollama. Run \`ollama pull ${manualModel.id}\` and refresh.`,
          requiresConsent: false,
          sensitiveDetected,
          estimatedVramGb: manualModel.vramRequiredGb,
        };
      }
      if (options.hasImage && !manualModel.supportsVision) {
        return {
          provider: 'blocked',
          providerId: 'ollama',
          modelId: manualModel.id,
          modelName: manualModel.name,
          complexity: 'vision',
          selectionMode: 'manual',
          errorCode: 'policy_blocked',
          executionTier: 'unavailable',
          fallbackApplied: false,
          reason: `Manually selected local model "${manualModel.name}" is text-only and cannot process screenshots/images.`,
          requiresConsent: false,
          sensitiveDetected,
          estimatedVramGb: 0,
        };
      }
      const estimate = estimateModelMemoryRequirement(
        manualModel,
        {
          vramGb: vramBudget,
          ramGb: ramBudget,
          vramFreeGb: vramFreeBudget,
          availableRamGb: availableRamBudget,
          vramMeasured: manualModel.vramVerified ?? config.hardwareProfile.vramMeasured,
        },
        config.defaultContextWindow
      );
      return {
        provider: 'ollama',
        providerId: 'ollama',
        modelId: manualModel.id,
        modelName: manualModel.name,
        complexity,
        selectionMode: 'manual',
        fallbackApplied: false,
        compatibility: estimate.compatibility,
        executionTier: estimate.executionTier,
        ...(estimate.warning ? { warning: estimate.warning } : {}),
        memoryEstimateGb: estimate.estimatedRamGb,
        reason: `Manual selection: using ${manualModel.name} (${estimate.reason})`,
        requiresConsent: false,
        sensitiveDetected,
        estimatedVramGb: estimate.estimatedVramGb,
      };
    }

    // Manual cloud model
    const manualCloudProviderId = resolveModelProviderId(manualModel, 'openrouter');
    if (!config.cloudEnabled) {
      return {
        provider: 'blocked',
        providerId: manualCloudProviderId,
        modelId: manualModel.id,
        modelName: manualModel.name,
        complexity,
        selectionMode: 'manual',
        errorCode: 'policy_blocked',
        fallbackApplied: false,
        reason: `Manual cloud model "${manualModel.name}" is blocked because Cloud Fallback is disabled in AI Control Center.`,
        requiresConsent: false,
        sensitiveDetected,
        estimatedVramGb: 0,
      };
    }

    if (config.requireSensitiveConsent && sensitiveDetected.length > 0 && !options.consentGranted) {
      return {
        provider: 'blocked',
        providerId: manualCloudProviderId,
        modelId: manualModel.id,
        modelName: manualModel.name,
        complexity,
        selectionMode: 'manual',
        errorCode: 'policy_blocked',
        fallbackApplied: false,
        reason: `Paused before cloud transmission to ${manualModel.name}: detected ${sensitiveDetected.join(', ')}. Explicit user authorization is required.`,
        requiresConsent: true,
        sensitiveDetected,
        estimatedVramGb: 0,
      };
    }
    return {
      provider: 'cloud',
      providerId: manualCloudProviderId,
      modelId: manualModel.id,
      modelName: manualModel.name,
      complexity,
      selectionMode: 'manual',
      fallbackApplied: false,
      compatibility: 'compatible',
      memoryEstimateGb: 0,
      reason: `Manual selection: using ${manualCloudProviderId} model ${manualModel.name}.`,
      requiresConsent: false,
      sensitiveDetected,
      estimatedVramGb: 0,
    };
  }

  const installedLocal = models
    .filter((m) => m.provider === 'ollama' && m.installed)
    .filter((m) => (options.hasImage ? Boolean(m.supportsVision) : true));

  const localCandidates = installedLocal.filter((m) =>
    config.hardwareAwareRouting
      ? m.vramRequiredGb <= vramBudget && m.ramRequiredGb <= ramBudget
      : true
  );

  const preferred = options.preferredModelId
    ? (models.find((m) => m.id === options.preferredModelId) ??
      models.find(
        (m) =>
          m.provider === 'ollama' &&
          normalizeOllamaModelTag(m.id) === normalizeOllamaModelTag(options.preferredModelId!)
      ))
    : undefined;

  if (preferred) {
    if (preferred.provider === 'ollama' && preferred.installed) {
      if (options.hasImage && !preferred.supportsVision) {
        return {
          provider: 'blocked',
          providerId: 'ollama',
          modelId: preferred.id,
          modelName: preferred.name,
          complexity: 'vision',
          selectionMode: 'auto',
          errorCode: 'policy_blocked',
          executionTier: 'unavailable',
          fallbackApplied: false,
          reason: `Local model "${preferred.name}" is text-only and cannot process screenshot/image inputs. Select a vision-capable model (e.g. qwen2.5-vl:7b, qwen3-vl:8b, llava:7b).`,
          requiresConsent: false,
          sensitiveDetected,
          estimatedVramGb: 0,
        };
      }
      const estimate = estimateModelMemoryRequirement(
        preferred,
        {
          vramGb: vramBudget,
          ramGb: ramBudget,
          vramFreeGb: vramFreeBudget,
          availableRamGb: availableRamBudget,
          vramMeasured: preferred.vramVerified ?? config.hardwareProfile.vramMeasured,
        },
        config.defaultContextWindow
      );
      return {
        provider: 'ollama',
        providerId: 'ollama',
        modelId: preferred.id,
        modelName: preferred.name,
        complexity,
        selectionMode: 'auto',
        fallbackApplied: false,
        compatibility: estimate.compatibility,
        executionTier: estimate.executionTier,
        ...(estimate.warning ? { warning: estimate.warning } : {}),
        memoryEstimateGb: estimate.estimatedRamGb,
        reason: `Explicitly assigned local model (${estimate.reason})`,
        requiresConsent: false,
        sensitiveDetected,
        estimatedVramGb: estimate.estimatedVramGb,
      };
    }
    if (preferred.provider === 'cloud' && !config.cloudEnabled) {
      return {
        provider: 'blocked',
        providerId: resolveModelProviderId(preferred, 'openrouter'),
        modelId: preferred.id,
        modelName: preferred.name,
        complexity,
        selectionMode: 'auto',
        errorCode: 'policy_blocked',
        executionTier: 'unavailable',
        fallbackApplied: false,
        reason: 'Cloud provider is disabled by local-first policy. Enable cloud fallback in AI Control Center.',
        requiresConsent: false,
        sensitiveDetected,
        estimatedVramGb: 0,
      };
    }
  }

  // Pick best local model based on task complexity
  let chosenLocal: ModelInfo | undefined;
  let usedOffloadFallback = false;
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
  } else if (
    config.preferLocal &&
    installedLocal.length > 0 &&
    complexity !== 'vision' &&
    !options.hasImage
  ) {
    // Hardware-aware routing should not silently exclude installed local models that can offload to RAM
    // or are the only installed local option; prefer offload-viable models over exceeds_ram, then smallest RAM footprint.
    const tierRank: Record<ModelExecutionTier, number> = {
      vram: 0,
      offload: 1,
      unknown: 2,
      exceeds_ram: 3,
      unavailable: 4,
    };
    const ranked = installedLocal
      .map((model) => ({
        model,
        estimate: estimateModelMemoryRequirement(
          model,
          {
            vramGb: vramBudget,
            ramGb: ramBudget,
            vramFreeGb: vramFreeBudget,
            availableRamGb: availableRamBudget,
            vramMeasured: model.vramVerified ?? config.hardwareProfile.vramMeasured,
          },
          config.defaultContextWindow
        ),
      }))
      .sort((a, b) => {
        const rankDiff =
          tierRank[a.estimate.executionTier ?? 'unknown'] -
          tierRank[b.estimate.executionTier ?? 'unknown'];
        if (rankDiff !== 0) return rankDiff;
        if (a.model.id === config.activeLocalModelId) return -1;
        if (b.model.id === config.activeLocalModelId) return 1;
        return a.estimate.estimatedRamGb - b.estimate.estimatedRamGb;
      });
    if (ranked[0]) {
      chosenLocal = ranked[0].model;
      usedOffloadFallback = true;
    }
  }

  if (chosenLocal) {
    const estimate = estimateModelMemoryRequirement(
      chosenLocal,
      {
        vramGb: vramBudget,
        ramGb: ramBudget,
        vramFreeGb: vramFreeBudget,
        availableRamGb: availableRamBudget,
        vramMeasured: chosenLocal.vramVerified ?? config.hardwareProfile.vramMeasured,
      },
      config.defaultContextWindow
    );
    const reasonPrefix = usedOffloadFallback
      ? `Local-first route (${
          estimate.executionTier === 'exceeds_ram'
            ? 'exceeds estimated RAM'
            : estimate.executionTier === 'unknown'
              ? 'unknown memory fit'
              : 'VRAM + RAM offload'
        }): `
      : 'Local-first route: ';
    const defaultWarning = usedOffloadFallback
      ? estimate.warning ??
        `Model "${chosenLocal.name}" exceeds the ${vramBudget} GB VRAM budget; offloading to RAM may be slow and is not guaranteed.`
      : estimate.warning;
    return {
      provider: 'ollama',
      providerId: 'ollama',
      modelId: chosenLocal.id,
      modelName: chosenLocal.name,
      complexity,
      selectionMode: 'auto',
      fallbackApplied: false,
      compatibility: estimate.compatibility,
      executionTier: estimate.executionTier,
      ...(defaultWarning ? { warning: defaultWarning } : {}),
      memoryEstimateGb: estimate.estimatedRamGb,
      reason: `${reasonPrefix}${chosenLocal.name} (${estimate.reason})`,
      requiresConsent: false,
      sensitiveDetected,
      estimatedVramGb: estimate.estimatedVramGb,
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
      selectionMode: 'auto',
      errorCode: config.lastOllamaStatus === 'offline' ? 'connection_failed' : 'not_installed',
      fallbackApplied: false,
      reason: options.hasImage
        ? 'No local vision model fits current filters and cloud fallback is disabled.'
        : 'Local-first policy blocked cloud execution because cloud providers are disabled.',
      requiresConsent: false,
      sensitiveDetected,
      estimatedVramGb: 0,
    };
  }

  const cloudProviderId = resolveModelProviderId(cloudModel, 'openrouter');
  if (config.requireSensitiveConsent && sensitiveDetected.length > 0 && !options.consentGranted) {
    return {
      provider: 'blocked',
      providerId: cloudProviderId,
      modelId: cloudModel.id,
      modelName: cloudModel.name,
      complexity,
      selectionMode: 'auto',
      errorCode: 'policy_blocked',
      fallbackApplied: false,
      reason: `Paused before cloud transmission: detected ${sensitiveDetected.join(', ')}. Explicit user authorization is required.`,
      requiresConsent: true,
      sensitiveDetected,
      estimatedVramGb: 0,
    };
  }

  return {
    provider: 'cloud',
    providerId: cloudProviderId,
    modelId: cloudModel.id,
    modelName: cloudModel.name,
    complexity,
    selectionMode: 'auto',
    fallbackApplied: config.preferLocal,
    compatibility: 'compatible',
    memoryEstimateGb: 0,
    reason:
      sensitiveDetected.length > 0
        ? `Cloud provider (${cloudProviderId}) authorized by user for ${complexity} task via ${cloudModel.name}.`
        : `Cloud adapter (${cloudProviderId}: ${cloudModel.name}) selected because cloud fallback is enabled for ${complexity} execution.`,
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
