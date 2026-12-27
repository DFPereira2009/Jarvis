import { estimateModelMemoryRequirement, normalizeOllamaModelTag } from './core';
import type {
  ModelCompatibilityStatus,
  ModelExecutionTier,
  ModelInfo,
} from './types';

export { normalizeOllamaModelTag };

export type LocalCatalogCategory = 'general' | 'coding' | 'reasoning' | 'vision' | 'embedding';

export interface CuratedOllamaCatalogEntry {
  id: string;
  name: string;
  family: string;
  parameterSize: string;
  quantization: string;
  sizeGb: number;
  vramRequiredGb: number;
  ramRequiredGb: number;
  contextLength: number;
  category: LocalCatalogCategory;
  strengths: string[];
  summary: string;
  supportsVision?: boolean;
  supportsTools?: boolean;
  supportsThinking?: boolean;
}

export interface AssessedLocalCatalogItem {
  id: string;
  name: string;
  family: string;
  parameterSize: string | null;
  quantization: string;
  sizeGb: number;
  contextLength: number;
  category: LocalCatalogCategory;
  strengths: string[];
  summary: string;
  installed: boolean;
  runtimeLoaded: boolean;
  runtimeVramGb: number | null;
  supportsVision: boolean;
  supportsTools: boolean;
  supportsThinking: boolean;
  estimatedRamGb: number;
  estimatedVramGb: number;
  compatibility: ModelCompatibilityStatus;
  executionTier: ModelExecutionTier;
  compatibilityReason: string;
  compatibilityWarning?: string;
  inCuratedCatalog: boolean;
  lastError?: string | null;
}

export interface OllamaPullJob {
  id: string;
  modelId: string;
  status: 'queued' | 'pulling' | 'verifying' | 'completed' | 'cancelled' | 'failed';
  progressPct: number;
  completedBytes: number;
  totalBytes: number;
  stage: string;
  error?: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string | null;
}

export const CURATED_OLLAMA_CATALOG: CuratedOllamaCatalogEntry[] = [
  {
    id: 'qwen2.5:1.5b',
    name: 'Qwen 2.5 1.5B (Compact)',
    family: 'Qwen 2.5',
    parameterSize: '1.5B',
    quantization: 'Q4_K_M',
    sizeGb: 1.0,
    vramRequiredGb: 1.6,
    ramRequiredGb: 2.5,
    contextLength: 32768,
    category: 'general',
    strengths: ['general', 'lightweight', 'fast'],
    summary: 'Ultra-compact model for laptops, 8 GB RAM systems, or instant local responses.',
    supportsTools: true,
  },
  {
    id: 'llama3.2:3b',
    name: 'Llama 3.2 3B',
    family: 'Llama 3.2',
    parameterSize: '3B',
    quantization: 'Q4_K_M',
    sizeGb: 2.0,
    vramRequiredGb: 2.6,
    ramRequiredGb: 5.0,
    contextLength: 32768,
    category: 'general',
    strengths: ['general', 'tools', 'fast'],
    summary: 'Balanced compact general assistant for 4 GB+ VRAM GPUs or 8–16 GB RAM PCs.',
    supportsTools: true,
  },
  {
    id: 'gemma3:4b',
    name: 'Gemma 3 4B',
    family: 'Gemma 3',
    parameterSize: '4B',
    quantization: 'Q4_K_M',
    sizeGb: 3.3,
    vramRequiredGb: 4.2,
    ramRequiredGb: 6.5,
    contextLength: 32768,
    category: 'vision',
    strengths: ['general', 'vision', 'compact'],
    summary: 'Multimodal compact model supporting text and image understanding in ~4 GB VRAM.',
    supportsVision: true,
  },
  {
    id: 'qwen2.5:7b-instruct-q4_K_M',
    name: 'Qwen 2.5 7B Instruct',
    family: 'Qwen 2.5',
    parameterSize: '7B',
    quantization: 'Q4_K_M',
    sizeGb: 4.7,
    vramRequiredGb: 5.4,
    ramRequiredGb: 8.0,
    contextLength: 32768,
    category: 'general',
    strengths: ['general', 'portuguese', 'tools'],
    summary: 'Strong Portuguese/English everyday assistant fitting cleanly inside 8–12 GB GPUs.',
    supportsTools: true,
  },
  {
    id: 'qwen2.5-coder:7b',
    name: 'Qwen 2.5 Coder 7B',
    family: 'Qwen 2.5',
    parameterSize: '7B',
    quantization: 'Q4_K_M',
    sizeGb: 4.7,
    vramRequiredGb: 5.8,
    ramRequiredGb: 8.5,
    contextLength: 32768,
    category: 'coding',
    strengths: ['coding', 'debugging', 'tools'],
    summary: 'Specialized local coding and TypeScript/Python refactoring model.',
    supportsTools: true,
  },
  {
    id: 'mistral:7b',
    name: 'Mistral 7B',
    family: 'Mistral',
    parameterSize: '7B',
    quantization: 'Q4_K_M',
    sizeGb: 4.1,
    vramRequiredGb: 5.0,
    ramRequiredGb: 8.0,
    contextLength: 32768,
    category: 'general',
    strengths: ['general', 'writing', 'fast'],
    summary: 'Fast European language writing and concise instruction following.',
  },
  {
    id: 'qwen2.5vl:7b',
    name: 'Qwen 2.5 VL 7B Vision',
    family: 'Qwen 2.5 VL',
    parameterSize: '7B',
    quantization: 'Q4_K_M',
    sizeGb: 6.0,
    vramRequiredGb: 7.4,
    ramRequiredGb: 10.5,
    contextLength: 32768,
    category: 'vision',
    strengths: ['vision', 'ocr', 'documents'],
    summary: 'High-accuracy local screenshot, UI inspection, and document OCR model.',
    supportsVision: true,
  },
  {
    id: 'llava:7b',
    name: 'LLaVA 7B Vision',
    family: 'LLaVA',
    parameterSize: '7B',
    quantization: 'Q4_K_M',
    sizeGb: 4.5,
    vramRequiredGb: 6.2,
    ramRequiredGb: 10.0,
    contextLength: 8192,
    category: 'vision',
    strengths: ['vision', 'ocr'],
    summary: 'Lightweight local image description and OCR fallback.',
    supportsVision: true,
  },
  {
    id: 'qwen3:8b',
    name: 'Qwen 3 8B',
    family: 'Qwen 3',
    parameterSize: '8B',
    quantization: 'Q4_K_M',
    sizeGb: 5.2,
    vramRequiredGb: 6.6,
    ramRequiredGb: 10.0,
    contextLength: 32768,
    category: 'reasoning',
    strengths: ['reasoning', 'coding', 'tools'],
    summary: 'Modern hybrid reasoning/chat 8B model with optional thinking mode.',
    supportsTools: true,
    supportsThinking: true,
  },
  {
    id: 'deepseek-r1:8b',
    name: 'DeepSeek R1 8B',
    family: 'DeepSeek R1',
    parameterSize: '8B',
    quantization: 'Q4_K_M',
    sizeGb: 4.9,
    vramRequiredGb: 6.4,
    ramRequiredGb: 10.0,
    contextLength: 32768,
    category: 'reasoning',
    strengths: ['reasoning', 'analysis'],
    summary: 'Step-by-step analytical reasoning model suited for 8–12 GB VRAM.',
    supportsThinking: true,
  },
  {
    id: 'llama3.1:8b-instruct-q4_K_M',
    name: 'Llama 3.1 8B Instruct',
    family: 'Llama 3.1',
    parameterSize: '8B',
    quantization: 'Q4_K_M',
    sizeGb: 4.9,
    vramRequiredGb: 6.1,
    ramRequiredGb: 10.0,
    contextLength: 65536,
    category: 'general',
    strengths: ['general', 'tools', 'long-context'],
    summary: 'Long-context general instruction and tool-use model.',
    supportsTools: true,
  },
  {
    id: 'phi4:14b-q4_K_M',
    name: 'Phi-4 14B',
    family: 'Phi-4',
    parameterSize: '14B',
    quantization: 'Q4_K_M',
    sizeGb: 8.9,
    vramRequiredGb: 10.6,
    ramRequiredGb: 16.0,
    contextLength: 16384,
    category: 'reasoning',
    strengths: ['reasoning', 'coding', 'math'],
    summary: 'High-precision 14B STEM/reasoning model for 12 GB+ VRAM or 24+ GB RAM.',
  },
  {
    id: 'qwen3:14b',
    name: 'Qwen 3 14B',
    family: 'Qwen 3',
    parameterSize: '14B',
    quantization: 'Q4_K_M',
    sizeGb: 9.3,
    vramRequiredGb: 11.2,
    ramRequiredGb: 17.5,
    contextLength: 32768,
    category: 'reasoning',
    strengths: ['reasoning', 'coding', 'portuguese'],
    summary: 'Strong multilingual 14B model; fits tightly on 12 GB VRAM or offloads smoothly to 32 GB RAM.',
    supportsTools: true,
    supportsThinking: true,
  },
  {
    id: 'gemma2:27b-q4_K_M',
    name: 'Gemma 2 27B (Offload)',
    family: 'Gemma 2',
    parameterSize: '27B',
    quantization: 'Q4_K_M',
    sizeGb: 16.0,
    vramRequiredGb: 18.5,
    ramRequiredGb: 26.0,
    contextLength: 8192,
    category: 'reasoning',
    strengths: ['reasoning', 'writing'],
    summary: 'Heavy 27B model requiring 24 GB VRAM or 32 GB+ system RAM offload.',
  },
  {
    id: 'nomic-embed-text:latest',
    name: 'Nomic Embed Text',
    family: 'Nomic BERT',
    parameterSize: '137M',
    quantization: 'F16',
    sizeGb: 0.3,
    vramRequiredGb: 0.5,
    ramRequiredGb: 0.8,
    contextLength: 8192,
    category: 'embedding',
    strengths: ['embeddings', 'rag', 'lightweight'],
    summary: 'Fast local vector embeddings model (~275 MB) for semantic document search.',
  },
];

const OLLAMA_MODEL_TAG_RE =
  /^[a-z0-9][a-z0-9._/-]{0,95}(?::[a-z0-9][a-z0-9._-]{0,47})?$/i;

export function validateOllamaModelTag(raw: unknown):
  | { ok: true; modelId: string }
  | { ok: false; error: string } {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) {
    return { ok: false, error: 'Model ID is required (for example: qwen2.5:3b or llama3.2:3b).' };
  }
  if (value.length > 140) {
    return { ok: false, error: 'Model ID is too long (maximum 140 characters).' };
  }
  if (/[\s"'`\\;$|&<>()]|\.\./.test(value) || value.includes('://') || value.startsWith('/')) {
    return {
      ok: false,
      error: 'Invalid model ID format. Use standard Ollama registry tags such as owner/model:tag or model:tag.',
    };
  }
  if (!OLLAMA_MODEL_TAG_RE.test(value)) {
    return {
      ok: false,
      error: 'Invalid Ollama model tag. Allowed characters: letters, digits, ".", "_", "-", "/", and optional ":tag".',
    };
  }
  return { ok: true, modelId: value };
}

function inferCategoryFromModel(model: Pick<ModelInfo, 'id' | 'strengths' | 'supportsVision' | 'supportsThinking'>): LocalCatalogCategory {
  const idLower = model.id.toLowerCase();
  if (/embed|bge|e5/i.test(idLower)) return 'embedding';
  if (model.supportsVision || /vision|vl\b|llava/i.test(idLower) || model.strengths.includes('vision')) {
    return 'vision';
  }
  if (/coder|codellama|starcoder|devstral/i.test(idLower) || model.strengths.includes('coding')) {
    return 'coding';
  }
  if (model.supportsThinking || /r1|qwq|reason|phi4/i.test(idLower) || model.strengths.includes('reasoning')) {
    return 'reasoning';
  }
  return 'general';
}

export function assessCatalogForHardware(
  catalog: CuratedOllamaCatalogEntry[],
  stateModels: ModelInfo[],
  hardware: {
    vramGb: number;
    ramGb: number;
    vramMeasured?: boolean;
    vramFreeGb?: number | null;
    availableRamGb?: number | null;
  },
  contextWindow?: number
): AssessedLocalCatalogItem[] {
  const stateById = new Map<string, ModelInfo>();
  for (const m of stateModels) {
    if (m.provider === 'ollama') {
      stateById.set(normalizeOllamaModelTag(m.id), m);
    }
  }

  const seenIds = new Set<string>();
  const items: AssessedLocalCatalogItem[] = [];

  for (const entry of catalog) {
    const canonicalId = normalizeOllamaModelTag(entry.id);
    seenIds.add(canonicalId);
    const live = stateById.get(canonicalId);
    const sizeGb = live && live.sizeGb > 0 ? live.sizeGb : entry.sizeGb;
    const estimate = estimateModelMemoryRequirement(
      {
        id: entry.id,
        provider: 'ollama',
        sizeGb,
        quantization: live?.quantization && live.quantization !== 'unknown' ? live.quantization : entry.quantization,
        ramRequiredGb: entry.ramRequiredGb,
        vramRequiredGb: entry.vramRequiredGb,
        contextLength: live?.contextLength ?? entry.contextLength,
      },
      hardware,
      contextWindow
    );

    items.push({
      id: entry.id,
      name: live?.name || entry.name,
      family: live?.family || entry.family,
      parameterSize: live?.parameterSize || entry.parameterSize,
      quantization: live?.quantization && live.quantization !== 'unknown' ? live.quantization : entry.quantization,
      sizeGb,
      contextLength: live?.contextLength ?? entry.contextLength,
      category: entry.category,
      strengths: live?.strengths?.length ? live.strengths : entry.strengths,
      summary: entry.summary,
      installed: Boolean(live?.installed),
      runtimeLoaded: Boolean(live?.runtimeLoaded || live?.loaded),
      runtimeVramGb: live?.runtimeVramGb ?? null,
      supportsVision: Boolean(live?.supportsVision ?? entry.supportsVision),
      supportsTools: Boolean(live?.supportsTools ?? entry.supportsTools),
      supportsThinking: Boolean(live?.supportsThinking ?? entry.supportsThinking),
      estimatedRamGb: estimate.estimatedRamGb,
      estimatedVramGb: estimate.estimatedVramGb,
      compatibility: estimate.compatibility,
      executionTier: estimate.executionTier ?? 'unknown',
      compatibilityReason: estimate.reason,
      ...(estimate.warning ? { compatibilityWarning: estimate.warning } : {}),
      inCuratedCatalog: true,
      lastError: live?.lastError ?? null,
    });
  }

  // Merge user-discovered / custom installed Ollama models that are outside the curated list
  for (const [canonicalId, live] of stateById.entries()) {
    if (seenIds.has(canonicalId)) continue;
    const estimate = estimateModelMemoryRequirement(live, hardware, contextWindow);
    items.push({
      id: live.id,
      name: live.name,
      family: live.family,
      parameterSize: live.parameterSize ?? null,
      quantization: live.quantization,
      sizeGb: live.sizeGb,
      contextLength: live.contextLength,
      category: inferCategoryFromModel(live),
      strengths: live.strengths,
      summary: live.installed
        ? 'Locally installed in Ollama.'
        : 'Configured local model reference.',
      installed: live.installed,
      runtimeLoaded: Boolean(live.runtimeLoaded || live.loaded),
      runtimeVramGb: live.runtimeVramGb ?? null,
      supportsVision: Boolean(live.supportsVision),
      supportsTools: Boolean(live.supportsTools),
      supportsThinking: Boolean(live.supportsThinking),
      estimatedRamGb: estimate.estimatedRamGb,
      estimatedVramGb: estimate.estimatedVramGb,
      compatibility: estimate.compatibility,
      executionTier: estimate.executionTier ?? 'unknown',
      compatibilityReason: estimate.reason,
      ...(estimate.warning ? { compatibilityWarning: estimate.warning } : {}),
      inCuratedCatalog: false,
      lastError: live.lastError ?? null,
    });
  }

  const tierRank: Record<ModelExecutionTier, number> = {
    vram: 0,
    offload: 1,
    unknown: 2,
    exceeds_ram: 3,
    unavailable: 4,
  };

  items.sort((a, b) => {
    if (a.installed !== b.installed) return a.installed ? -1 : 1;
    const tierDiff = tierRank[a.executionTier] - tierRank[b.executionTier];
    if (tierDiff !== 0) return tierDiff;
    return a.estimatedRamGb - b.estimatedRamGb;
  });

  return items;
}
