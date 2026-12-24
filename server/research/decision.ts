import type { ResearchDecision } from '../../src/shared/types';

const CURRENT_TIME_MARKERS =
  /(?<![\p{L}\p{N}_])(latest|newest|current|recent|recently|today|now|right now|this week|this month|this quarter|this year|breaking|headlines?|release|version|price|preco|preço|ultimo|último|ultimos|últimos|ultima|última|ultimas|últimas|atual|atuais|atualmente|mais recente|mais recentes|novidade|novidades|atualidades|acontecimentos|manchete|manchetes|hoje|agora|esta semana|este m[eê]s|neste m[eê]s|este ano|neste ano|news|noticia|notícia|noticias|notícias|2025|2026|2027)(?![\p{L}\p{N}_])/iu;
const NEWS_QUERY_OVERRIDE =
  /(?<![\p{L}\p{N}_])(news|noticia|notícia|noticias|notícias|headlines?|manchetes?|breaking|novidades?|acontecimentos?|atualidades?|happened yesterday|aconteceu ontem)(?![\p{L}\p{N}_])/iu;
const MEMORY_PERSONAL_MARKERS =
  /\b(what did i|which model did i|what model did i|my project|my pc|my computer|my preference|what do you remember|o que lembras|qual modelo escolhi|meu projeto|meu pc|minha preferência|preferencia|o que decidimos|que decidimos)\b/i;
const CONTINUE_PROJECT_MARKERS =
  /\b(continue the|continuar o|continuar a|retomar o|retomar a|yesterday|ontem|last session|sessão anterior|onde ficámos|onde ficamos|printer integration|integração da impressora)\b/i;
const LOCAL_FILES_MARKERS =
  /\b(local file|ficheiro local|in my docs|no meu disco|backup|jarvis-store|jarvis-memory\.sqlite|config file|log file|logs locais)\b/i;
const COMPARE_MARKERS =
  /\b(alternative|alternativas?|compare|comparar|vs\.?|versus|difference between|diferença entre|pros and cons|melhor que|better than)\b/i;
const OFFICIAL_DOCS_MARKERS =
  /\b(docs|documentation|documentação|official|oficial|api reference|spec|rfc|error code|erro|exception|stack trace|troubleshoot|how to fix|como resolver)\b/i;
const COMPLEX_RESEARCH_MARKERS =
  /\b(deep research|comprehensive|detailed report|investigar|pesquisa profunda|relatório|estudo|multiple sources|várias fontes|verify|verificar)\b/i;
const HARDWARE_NOUNS =
  /\b(cpu|processor|processador|ram|memory|memória|memoria|gpu|vram|graphics|gráfica|grafica|placa gráfica|placa grafica|hardware|system metrics|métricas do sistema|metricas do sistema|temperatura|temperature|clock|frequency|frequência|frequencia|uptime|disk|disco|nvme)\b/i;
const HOST_STATE_MARKERS =
  /\b(estado|status|summary|summarize|resumo|resumir|resuma|uso|usage|utilization|utilização|utilizacao|load|carga|free|livre|disponível|disponivel|used|usado|usada|allocated|alocado|alocada|health|saúde|saude|specs|especificações|especificacoes|current|atual|atualmente|agora|now|right now|neste momento|my pc|meu pc|this pc|este pc|desta máquina|desta maquina|this machine|local|temperatura|temperature|temp|frequency|clock|frequência|frequencia|how much|quanto)\b/i;
const HARDWARE_EXTERNAL_EXCLUSION =
  /\b(vs\.?|versus|compare|comparar|benchmark|buy|comprar|price|preço|preco|release|lançamento|lancamento|architecture|arquitetura|what is ram|o que é ram|o que e ram|recommend.*buy|best gpu to buy)\b/i;
const BASIC_DEFINITION_MARKERS =
  /\b(what is|what are|define|definition of|explain simply|how does|o que é|o que e|o que são|o que sao|definição de|definicao de|explica|como funciona)\b/i;

const EXPLICIT_WEB_SEARCH_MARKERS =
  /\b(search the (?:internet|web)|search online|web search|look up online|look up on the (?:internet|web)|find online|google for|bing for|browse the web|pesquis(?:a|ar|e) na (?:internet|web)|procur(?:a|ar|e) na (?:internet|web)|busc(?:a|ar|e) na (?:internet|web)|pesquisa online)\b/i;

const COUNT_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  'três': 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
};

export function extractRequestedResultCount(query: string): number | undefined {
  const q = query.trim();
  if (!q) return undefined;
  const rx =
    /\b(?:top\s+|summarize\s+(?:the\s+)?|list\s+(?:the\s+)?|give\s+me\s+(?:the\s+)?|find\s+(?:the\s+)?|show\s+(?:the\s+)?|resum(?:a|ir|e)\s+(?:os|as)?\s*)(\d+|one|two|three|four|five|six|seven|eight|um|uma|dois|duas|tres|três|quatro|cinco|seis|sete|oito)\b(?:\s+(?:most\s+)?(?:relevant|recent|latest|top|best|main|key|principais|relevantes|recentes))?\s*(?:results?|sources?|articles?|items?|links?|news|stories|resultados?|fontes?|artigos?|not[ií]cias?|itens?)?/i;
  const match = q.match(rx);
  const raw = match?.[1]?.toLowerCase();
  if (!raw) {
    const fallbackRx =
      /\b(\d+|one|two|three|four|five|six|seven|eight|um|uma|dois|duas|tres|três|quatro|cinco|seis|sete|oito)\s+(?:most\s+)?(?:relevant|recent|latest|top|best|main|key|principais|relevantes|recentes)?\s*(?:results?|sources?|articles?|links?|news\s+items?|stories|resultados?|fontes?|artigos?)\b/i;
    const fb = q.match(fallbackRx)?.[1]?.toLowerCase();
    if (!fb) return undefined;
    const val = /^\d+$/.test(fb) ? Number(fb) : COUNT_WORDS[fb];
    return typeof val === 'number' && Number.isFinite(val) && val >= 1 ? Math.min(8, Math.floor(val)) : undefined;
  }
  const val = /^\d+$/.test(raw) ? Number(raw) : COUNT_WORDS[raw];
  return typeof val === 'number' && Number.isFinite(val) && val >= 1 ? Math.min(8, Math.floor(val)) : undefined;
}

export function extractSearchQuery(query: string): string {
  const original = query.replace(/[?!.]+$/g, '').trim();
  if (!original) return '';
  let cleaned = original
    // Leading conversational web-search instructions
    .replace(
      /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:search|look\s+up|find|browse|check|google|pesquis(?:a|ar|e)|procur(?:a|ar|e)|busc(?:a|ar|e))\s+(?:the\s+|on\s+the\s+|na\s+|no\s+)?(?:internet|web|online)\s+(?:for|about|on|sobre|por|para)?\s*/i,
      ''
    )
    .replace(
      /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:search\s+online\s+for|web\s+search\s+for|look\s+up\s+(?:the\s+)?|find\s+me\s+(?:the\s+)?)/i,
      ''
    )
    // Trailing summarization / citation formatting clauses
    .replace(
      /\s*(?:,|;)?\s+(?:and|e)\s+(?:then\s+)?(?:summarize|summarise|list|explain|compare|give\s+me|show\s+me|provide|return|include|resum(?:a|ir|e)|list(?:a|ar|e)|expliq(?:ue|ar)|mostr(?:a|ar|e))\b[\s\S]*$/i,
      ''
    )
    .replace(/\s+\b(?:with|including|citing|com)\s+(?:real\s+|clickable\s+)?(?:sources?|citations?|links?|urls?|references?|fontes?|links?|refer[eê]ncias?)\b[\s\S]*$/i, '')
    .replace(/^(?:the\s+|o\s+|a\s+|os\s+|as\s+)/i, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim();

  if (cleaned.length < 3) {
    return original;
  }
  return cleaned;
}

export function isHostHardwareTelemetryQuery(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  if (NEWS_QUERY_OVERRIDE.test(q) || EXPLICIT_WEB_SEARCH_MARKERS.test(q)) return false;
  if (HARDWARE_EXTERNAL_EXCLUSION.test(q)) return false;
  const matchedSubsystems = [
    /\b(cpu|processador|processor)\b/i,
    /\b(ram|mem[oó]ria|memory)\b/i,
    /\b(gpu|vram|gr[aá]fica|graphics)\b/i,
  ].filter((rx) => rx.test(q)).length;
  if (matchedSubsystems >= 2) {
    return true;
  }
  return HARDWARE_NOUNS.test(q) && HOST_STATE_MARKERS.test(q);
}

export function isCurrentNewsQuery(query: string): boolean {
  const q = query.trim();
  if (!q || isHostHardwareTelemetryQuery(q)) return false;
  return (
    NEWS_QUERY_OVERRIDE.test(q) ||
    /(?<![\p{L}\p{N}_])(today|hoje|yesterday|ontem|this week|esta semana|right now|agora)(?![\p{L}\p{N}_])/iu.test(
      q
    )
  );
}

export function inferSearchFreshness(
  query: string
): 'oneDay' | 'oneWeek' | 'oneMonth' | undefined {
  const q = query.trim();
  if (!q || isHostHardwareTelemetryQuery(q)) return undefined;
  if (
    /(?<![\p{L}\p{N}_])(today|hoje|right now|agora|yesterday|ontem|breaking|headlines?|manchetes?|happened yesterday|aconteceu ontem|noticias de hoje|notícias de hoje|latest news|ultimas noticias|últimas notícias)(?![\p{L}\p{N}_])/iu.test(
      q
    )
  ) {
    return 'oneDay';
  }
  if (
    /(?<![\p{L}\p{N}_])(this week|esta semana|recent|recently|novidades|atualidades|acontecimentos|news|noticia|notícia|noticias|notícias)(?![\p{L}\p{N}_])/iu.test(
      q
    )
  ) {
    return 'oneWeek';
  }
  if (CURRENT_TIME_MARKERS.test(q)) {
    return 'oneMonth';
  }
  return undefined;
}

function buildSubQueries(query: string, mode: ResearchDecision['mode']): string[] {
  const cleaned = extractSearchQuery(query);
  if (!cleaned) return [];
  const base = [cleaned];
  if (mode === 'comparative_research') {
    base.push(`${cleaned} comparison pros cons`);
    base.push(`${cleaned} open source local alternative`);
  } else if (mode === 'official_docs') {
    base.push(`${cleaned} official documentation`);
  } else if (mode === 'complex_delegation') {
    base.push(`${cleaned} official documentation`);
    base.push(`${cleaned} benchmark OR comparison`);
  }
  return [...new Set(base)].slice(0, 3);
}

/**
 * Classifies whether a request should be answered directly, served from networked memory,
 * or routed to external Internet research (never performs unnecessary web searches).
 */
export function classifyResearchNeed(query: string): ResearchDecision {
  const q = query.trim();
  if (!q) {
    return {
      mode: 'direct',
      needsWeb: false,
      needsMemory: false,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Empty query — respond directly.',
      suggestedQueries: [],
    };
  }

  if (isHostHardwareTelemetryQuery(q)) {
    return {
      mode: 'direct',
      needsWeb: false,
      needsMemory: false,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Host hardware telemetry query — answer directly using verified local CPU, RAM, and GPU metrics.',
      suggestedQueries: [],
    };
  }

  if (CONTINUE_PROJECT_MARKERS.test(q) && !NEWS_QUERY_OVERRIDE.test(q)) {
    return {
      mode: 'continue_project',
      needsWeb: false,
      needsMemory: true,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Continuing prior project context — retrieve interconnected project memory first.',
      suggestedQueries: [],
    };
  }

  if (MEMORY_PERSONAL_MARKERS.test(q)) {
    return {
      mode: 'local_memory',
      needsWeb: false,
      needsMemory: true,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'User-specific or prior-decision question — query local knowledge graph.',
      suggestedQueries: [],
    };
  }

  if (LOCAL_FILES_MARKERS.test(q)) {
    return {
      mode: 'local_knowledge',
      needsWeb: false,
      needsMemory: true,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'References local files/config — search local knowledge base and workspace memory.',
      suggestedQueries: [],
    };
  }

  if (COMPLEX_RESEARCH_MARKERS.test(q) || q.length > 220) {
    return {
      mode: 'complex_delegation',
      needsWeb: true,
      needsMemory: true,
      delegateToResearchAgent: true,
      compareMultipleSources: true,
      reason: 'Multi-part research question — delegate to J.O.C.A.S.T.A. (Research Agent) with multi-source verification.',
      suggestedQueries: buildSubQueries(q, 'complex_delegation'),
    };
  }

  if (COMPARE_MARKERS.test(q)) {
    return {
      mode: 'comparative_research',
      needsWeb: true,
      needsMemory: true,
      delegateToResearchAgent: true,
      compareMultipleSources: true,
      reason: 'Comparative evaluation requested — compare multiple independent sources.',
      suggestedQueries: buildSubQueries(q, 'comparative_research'),
    };
  }

  if (CURRENT_TIME_MARKERS.test(q) || EXPLICIT_WEB_SEARCH_MARKERS.test(q)) {
    return {
      mode: 'web_search',
      needsWeb: true,
      needsMemory: false,
      delegateToResearchAgent: false,
      compareMultipleSources: true,
      reason: EXPLICIT_WEB_SEARCH_MARKERS.test(q)
        ? 'Explicit web search requested — search external web sources via Jarvis backend.'
        : 'Time-sensitive or changing information — search external web sources.',
      suggestedQueries: buildSubQueries(q, 'web_search'),
    };
  }

  if (OFFICIAL_DOCS_MARKERS.test(q)) {
    return {
      mode: 'official_docs',
      needsWeb: true,
      needsMemory: true,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Technical issue or specification lookup — consult official documentation and reliable sources.',
      suggestedQueries: buildSubQueries(q, 'official_docs'),
    };
  }

  if (BASIC_DEFINITION_MARKERS.test(q)) {
    return {
      mode: 'direct',
      needsWeb: false,
      needsMemory: false,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Foundational concept — answer directly without unnecessary web search.',
      suggestedQueries: [],
    };
  }

  return {
    mode: 'direct',
    needsWeb: false,
    needsMemory: true,
    delegateToResearchAgent: false,
    compareMultipleSources: false,
    reason: 'General request — check local memory quietly and answer directly unless external facts are needed.',
    suggestedQueries: [],
  };
}
