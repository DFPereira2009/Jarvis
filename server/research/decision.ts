import type {
  LangSearchFreshness,
  ResearchDecision,
  ResearchIntentCategory,
} from '../../src/shared/types';

export interface ResearchHistoryMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface ResearchResolutionContext {
  now?: Date;
  timezone?: string;
  locale?: string;
  language?: string;
  country?: string;
  hasBrowserContext?: boolean;
}

/**
 * Lowercase + NFD diacritic stripping for reliable PT/EN matching with or without accents.
 */
export function normalizeForMatch(text: string): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const CURRENT_TIME_MARKERS =
  /(?<![a-z0-9_])(latest|newest|current|recent|recently|today|tomorrow|now|right now|this week|this month|this quarter|this year|breaking|headlines?|release|version|price|preco|ultimo|ultimos|ultima|ultimas|atual|atuais|atualmente|mais recente|mais recentes|novidade|novidades|atualidades|acontecimentos|manchete|manchetes|hoje|amanha|agora|esta semana|este mes|neste mes|este ano|neste ano|news|noticia|noticias|eleicao|eleicoes|election|elections|ganhou|won|winner|2025|2026|2027|2028)(?![a-z0-9_])/i;

const NEWS_QUERY_OVERRIDE =
  /(?<![a-z0-9_])(news|noticia|noticias|headlines?|manchetes?|breaking|novidades?|acontecimentos?|atualidades?|happened yesterday|aconteceu ontem|eleicao|eleicoes|election|elections|tecnologicas|technology news)(?![a-z0-9_])/i;

const WEATHER_MARKERS =
  /(?<![a-z0-9_])(weather|rain|raining|rainy|forecast|climate|sunny|cloudy|storm|thunderstorm|snow|snowing|humidity|wind|tempo|chuva|chover|chove|chovera|meteorologia|previsao|previsao do tempo|clima|nublado|trovoada|neve|humidade|vento|graus|celsius)(?![a-z0-9_])/i;

const TEMPERATURE_WORD = /(?<![a-z0-9_])(temperatura|temperature|temp)(?![a-z0-9_])/i;

const LOCATION_PREPOSITION_HINT =
  /(?<![a-z0-9_])(?:em|na|no|para|in|at|for)\s+(?!meu\b|minha\b|este\b|esta\b|my\b|this\b|o\s+cpu\b|a\s+cpu\b|o\s+gpu\b|a\s+gpu\b|cpu\b|gpu\b|pc\b|sistema\b|system\b|maquina\b|machine\b|disco\b|ram\b|vram\b)([a-z][a-z' -]{2,})/i;

const WEATHER_TIME_HINT =
  /(?<![a-z0-9_])(amanha|tomorrow|hoje|today|depois de amanha|day after tomorrow|esta semana|this week|fim de semana|weekend|proximos dias|next days|previsao|forecast)(?![a-z0-9_])/i;

const MEMORY_PERSONAL_MARKERS =
  /\b(what did i|which model did i|what model did i|my project|my pc|my computer|my preference|what do you remember|o que lembras|qual modelo escolhi|meu projeto|meu pc|minha preferencia|o que decidimos|que decidimos)\b/i;

const CONTINUE_PROJECT_MARKERS =
  /\b(continue the|continuar o|continuar a|retomar o|retomar a|yesterday|ontem|last session|sessao anterior|onde ficamos|printer integration|integracao da impressora)\b/i;

const LOCAL_FILES_MARKERS =
  /\b(local file|ficheiro local|in my docs|no meu disco|backup|jarvis-store|jarvis-memory\.sqlite|config file|log file|logs locais)\b/i;

const COMPARE_MARKERS =
  /\b(alternative|alternativas?|compare|comparar|vs\.?|versus|difference between|diferenca entre|pros and cons|melhor que|better than)\b/i;

const OFFICIAL_DOCS_MARKERS =
  /\b(docs|documentation|documentacao|official|oficial|api reference|spec|rfc|error code|erro|exception|stack trace|troubleshoot|how to fix|como resolver)\b/i;

const COMPLEX_RESEARCH_MARKERS =
  /\b(deep research|comprehensive|detailed report|investigar|pesquisa profunda|relatorio|estudo|multiple sources|varias fontes|verify|verificar)\b/i;

const HARDWARE_NOUNS =
  /\b(cpu|processor|processador|ram|memory|memoria|gpu|vram|graphics|grafica|placa grafica|hardware|system metrics|metricas do sistema|clock|frequency|frequencia|uptime|disk|disco|nvme|pc|computador|maquina|machine|motherboard|ssd)\b/i;

const HOST_STATE_MARKERS =
  /\b(estado|status|summary|summarize|resumo|resumir|resuma|uso|usage|utilization|utilizacao|load|carga|free|livre|disponivel|used|usado|usada|allocated|alocado|alocada|health|saude|specs|especificacoes|current|atual|atualmente|agora|now|right now|neste momento|my pc|meu pc|this pc|este pc|desta maquina|this machine|local|temperatura|temperature|temp|frequency|clock|frequencia|how much|quanto)\b/i;

const HARDWARE_EXTERNAL_EXCLUSION =
  /\b(vs\.?|versus|compare|comparar|benchmark|buy|comprar|price|preco|release|lancamento|architecture|arquitetura|what is ram|o que e ram|recommend.*buy|best gpu to buy)\b/i;

const BASIC_DEFINITION_MARKERS =
  /\b(what is|what are|define|definition of|explain simply|how does|o que e|o que sao|definicao de|explica|como funciona)\b/i;

const EXPLICIT_WEB_SEARCH_MARKERS =
  /\b(search the (?:internet|web)|search online|search for|web search|look up online|look up on the (?:internet|web)|look up|find online|find out online|google for|bing for|browse the web|pesquis(?:a|ar|e) na (?:internet|web)|procur(?:a|ar|e) na (?:internet|web)|busc(?:a|ar|e) na (?:internet|web)|pesquisa online|pesquis(?:a|ar|e) sobre|procur(?:a|ar|e) informac(?:ao|oes) sobre|procur(?:a|ar|e) sobre|busca informac(?:ao|oes) sobre|pesquis(?:a|ar|e) as noticias|procur(?:a|ar|e) as noticias|pesquis(?:a|ar|e) noticias|procur(?:a|ar|e) noticias)\b/i;

const BARE_SEARCH_FOLLOWUP_MARKERS =
  /^(?:(?:por favor|pf|entao|mas|agora|ok|please|then|so)\s+)?(?:(?:pesquis(?:a|ar|e)|procur(?:a|ar|e)|busc(?:a|ar|e)|ve|verifica|confirma)\s*(?:tu|voce|ai|isso|isto|ja|mais|mais informac(?:ao|oes)|melhor|online|na internet|na web|se ha novidades|por mim)?|(?:search|look(?:\s+it)?\s+up|find(?:\s+it)?\s+out|check\s+online|google\s+it|search\s+it|search\s+for\s+more|more\s+info)(?:\s+(?:yourself|now|please|online|on the web|on the internet))?)[?!.\s]*$/i;

const META_CAPABILITY_MARKERS = [
  /\b(?:tens|tem|voce tem|tendes)\s+(?:autorizacao|permissao|acesso|capacidade)\b.*\b(?:pesquis|internet|web|online|procur|browser|navegador|ferramentas?|tools?)/i,
  /\b(?:consegues|podes|pode|sabes|consegue)\s+(?:pesquis|procur|busc|acessar|aceder|abrir|usar)\b.*\b(?:internet|web|online|browser|navegador|paginas?|sites?|sozinho|autonomamente)/i,
  /\b(?:que|quais)\s+(?:motores?|provedores?|providers?|fontes?)\s+(?:de\s+)?pesquisa\b.*\b(?:tens|disponiveis|configurados|existem|usas)/i,
  /\b(?:o\s+teu|teu|seu|o\s+seu)\s+(?:browser|navegador)\b.*\b(?:consegue|pode|abre|pesquisa|funciona|sozinho|autonomamente|control)/i,
  /\b(?:navegador|browser)\s+integrado\b.*\b(?:sozinho|autonomamente|usar|podes|consegues)/i,
  /\b(?:tens|tem)\s+(?:um\s+)?(?:browser|navegador)\b.*\b(?:podes|consegues|usar|autonomamente)/i,
  /\b(?:do you have|are you allowed|are you authorized)\s+(?:permission|access|authorization)\s+to\s+(?:search|browse|access)/i,
  /\b(?:can you|are you able to)\s+(?:search the (?:internet|web)|browse the web|control (?:the|your) browser|open pages (?:on your own|autonomously))/i,
  /\b(?:which|what)\s+search\s+(?:engines|providers)\s+(?:do you have|are available|are configured)/i,
  /\b(?:does your|can your)\s+(?:integrated\s+)?browser\s+(?:open|navigate|search|run)\b.*\b(?:autonomously|automatically|on its own)/i,
  /\b(?:nao e so a jocasta|only jocasta|apenas a jocasta)\b/i,
];

const EXTERNAL_VERIFICATION_OVERRIDE =
  /\b(?:pesquisa agora|search now|testa uma pesquisa|test a search|verifica online agora|check online now|diz-me as noticias|tell me the news|vai chover)\b/i;

const LATEST_VERSION_MARKERS =
  /\b(versao mais recente|ultima versao|latest version|newest version|latest release|current version|release version)\b/i;

const CURRENT_EVENT_MARKERS =
  /\b(eleicao|eleicoes|election|elections|quem ganhou|who won|resultado das eleicoes|election results|aconteceu hoje|happened today|ultimas noticias|breaking news)\b/i;

const FOLLOWUP_DATE_ONLY_MARKERS =
  /^(?:e\s+)?(hoje|amanha|depois de amanha|esta semana|este fim de semana|agora|today|tomorrow|this week|this weekend|now)\s*[?!.]*$/i;

const FOLLOWUP_LOCATION_PREFIX_MARKERS =
  /^(?:e\s+)?(?:em|na|no|para|in|at|for)\s+([a-z][a-z0-9,'’ -]{1,60})\s*[?!.]*$/i;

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
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
};

function formatDateInTimezone(date: Date, timezone?: string, dayOffset = 0): string {
  const target = new Date(date.getTime() + dayOffset * 86_400_000);
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(target);
      const y = parts.find((p) => p.type === 'year')?.value;
      const m = parts.find((p) => p.type === 'month')?.value;
      const d = parts.find((p) => p.type === 'day')?.value;
      if (y && m && d) return `${y}-${m}-${d}`;
    } catch {
      // fall through
    }
  }
  return target.toISOString().slice(0, 10);
}

function isPortugueseLocaleOrText(text: string, locale?: string): boolean {
  if (locale && /^pt(?:[-_]|$)/i.test(locale.trim())) return true;
  const n = normalizeForMatch(text);
  return /\b(amanha|hoje|chover|chuva|previsao|tempo|noticias|versao|mais recente|pesquisa|procura|eleicoes|qual|quem|esta semana|temperatura em|temperatura na|temperatura no)\b/i.test(
    n
  );
}

const BROWSER_CONTEXT_DEICTIC_MARKERS = [
  /\b(?:esta|essa|desta|dessa|nesta|nessa)\s+(?:pagina|p[aá]gina|artigo|noticia|not[ií]cia|site|website|documento|texto|aba|separador|sec(?:cao|ção)|paragrafo|par[aá]grafo|sele(?:cao|ção)|trecho|excerto|conteudo|conte[uú]do|tabela|lista)\b/i,
  /\b(?:este|esse|deste|desse|neste|nesse)\s+(?:artigo|site|website|documento|texto|paragrafo|par[aá]grafo|trecho|excerto|conteudo|conte[uú]do|link|pdf|manual|post|topico|t[oó]pico|pagina)\b/i,
  /\b(?:a|o)\s+(?:pagina|artigo|site|texto|paragrafo|sele(?:cao|ção))\s+(?:abert[oa]|anexad[oa]|atual|partilhad[oa]|selecionad[oa])\b/i,
  /\b(?:o\s+que\s+(?:diz|significa|quer\s+dizer|explica|contem|cont[eé]m|resume|fala)\s+(?:isto|isso|este|esta|esse|essa|aqui|o\s+texto|o\s+paragrafo|o\s+artigo|a\s+pagina))\b/i,
  /\b(?:resum(?:e|a|ir)|explic(?:a|e|ar)|traduz(?:a|e|ir)?|analis(?:a|e|ar)|sintetiz(?:a|e|ar)|rev(?:e|ê|er)|extra(?:i|ia|ir)|list(?:a|e|ar)\s+(?:os\s+pontos|as\s+ideias|o\s+que\s+diz))\s+(?:isto|isso|este|esta|esse|essa|a\s+pagina|o\s+artigo|o\s+texto|o\s+paragrafo|a\s+sele(?:cao|ção)|aqui|o\s+conteudo)\b/i,
  /\b(?:this|that|the\s+open|the\s+attached|the\s+current|the\s+selected)\s+(?:page|article|website|site|doc|document|text|paragraph|passage|excerpt|selection|tab|post|content|table|list)\b/i,
  /\b(?:summarize|summarise|explain|translate|analyze|analyse|break\s+down|tldr|tl;dr|review|extract\s+from)\s+(?:this|that|it|the\s+page|the\s+article|the\s+text|this\s+paragraph|this\s+selection|here)\b/i,
  /\b(?:what\s+does\s+(?:this|that|it)\s+(?:mean|say|explain|article\s+say|page\s+say|paragraph\s+say))\b/i,
  /^(?:o\s+que\s+significa\s+isto|o\s+que\s+quer\s+dizer\s+isto|resum(?:e|a)\s+isto|explic(?:a|e)\s+isto|what\s+does\s+this\s+mean|summarize\s+this|explain\s+this)[?!.\s]*$/i,
];

export function isDeicticBrowserContextQuery(query: string): boolean {
  const n = normalizeForMatch(query);
  if (!n) return false;
  if (EXPLICIT_WEB_SEARCH_MARKERS.test(n) || EXTERNAL_VERIFICATION_OVERRIDE.test(n)) {
    return false;
  }
  return BROWSER_CONTEXT_DEICTIC_MARKERS.some((rx) => rx.test(n));
}

export function isMetaCapabilityQuestion(query: string): boolean {
  const n = normalizeForMatch(query);
  if (!n) return false;
  if (EXTERNAL_VERIFICATION_OVERRIDE.test(n)) return false;
  return META_CAPABILITY_MARKERS.some((rx) => rx.test(n));
}

export function isWeatherQuery(query: string): boolean {
  const n = normalizeForMatch(query);
  if (!n) return false;
  // Never treat explicit CPU/GPU/RAM/PC hardware temperature questions as weather
  if (HARDWARE_NOUNS.test(n) && TEMPERATURE_WORD.test(n) && !WEATHER_MARKERS.test(n)) {
    return false;
  }
  if (WEATHER_MARKERS.test(n)) {
    // Avoid false match on "tempo" used as elapsed time ("quanto tempo demora")
    if (
      /\btempo\b/i.test(n) &&
      !/\b(previsao|chuva|chover|chove|meteorologia|clima|sol|neve|vento|trovoada|weather|rain|forecast|amanha|hoje|tomorrow|today|em\s+[a-z]|na\s+[a-z]|no\s+[a-z]|in\s+[a-z])\b/i.test(
        n
      )
    ) {
      return false;
    }
    if (/\b(quanto tempo|ha quanto tempo|mais tempo|pouco tempo|muito tempo|tempo de resposta)\b/i.test(n)) {
      return false;
    }
    return true;
  }
  if (TEMPERATURE_WORD.test(n)) {
    if (HARDWARE_NOUNS.test(n)) return false;
    if (WEATHER_TIME_HINT.test(n) || LOCATION_PREPOSITION_HINT.test(n)) return true;
  }
  return false;
}

export function extractRequestedResultCount(query: string): number | undefined {
  const q = normalizeForMatch(query);
  if (!q) return undefined;
  const rx =
    /\b(?:top\s+|summarize\s+(?:the\s+)?|list\s+(?:the\s+)?|give\s+me\s+(?:the\s+)?|find\s+(?:the\s+)?|show\s+(?:the\s+)?|resum(?:a|ir|e)\s+(?:os|as)?\s*)(\d+|one|two|three|four|five|six|seven|eight|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito)\b(?:\s+(?:most\s+)?(?:relevant|recent|latest|top|best|main|key|principais|relevantes|recentes))?\s*(?:results?|sources?|articles?|items?|links?|news|stories|resultados?|fontes?|artigos?|noticias?|itens?)?/i;
  const match = q.match(rx);
  const raw = match?.[1]?.toLowerCase();
  if (!raw) {
    const fallbackRx =
      /\b(\d+|one|two|three|four|five|six|seven|eight|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito)\s+(?:most\s+)?(?:relevant|recent|latest|top|best|main|key|principais|relevantes|recentes)?\s*(?:results?|sources?|articles?|links?|news\s+items?|stories|resultados?|fontes?|artigos?)\b/i;
    const fb = q.match(fallbackRx)?.[1]?.toLowerCase();
    if (!fb) return undefined;
    const val = /^\d+$/.test(fb) ? Number(fb) : COUNT_WORDS[fb];
    return typeof val === 'number' && Number.isFinite(val) && val >= 1 ? Math.min(8, Math.floor(val)) : undefined;
  }
  const val = /^\d+$/.test(raw) ? Number(raw) : COUNT_WORDS[raw];
  return typeof val === 'number' && Number.isFinite(val) && val >= 1 ? Math.min(8, Math.floor(val)) : undefined;
}

function extractLocationPhrase(rawQuery: string): string | null {
  const cleaned = rawQuery.replace(/[?!.]+$/g, '').trim();
  const norm = normalizeForMatch(cleaned);
  // Look for "em/na/no/in/for <location>" excluding temporal tail words
  const match = cleaned.match(
    /(?:^|\s)(?:em|na|no|in|at|for)\s+([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9,'’ -]{1,60})/i
  );
  if (!match?.[1]) {
    // Also detect bare city/region phrases like "Cabreiros, Braga, Portugal"
    const bareWords = cleaned.split(/\s+/).filter(Boolean);
    if (
      bareWords.length >= 1 &&
      bareWords.length <= 5 &&
      !WEATHER_MARKERS.test(norm) &&
      !EXPLICIT_WEB_SEARCH_MARKERS.test(norm) &&
      !BARE_SEARCH_FOLLOWUP_MARKERS.test(norm) &&
      !BASIC_DEFINITION_MARKERS.test(norm) &&
      !HARDWARE_NOUNS.test(norm) &&
      !isMetaCapabilityQuestion(cleaned) &&
      (cleaned.includes(',') || bareWords.length <= 4)
    ) {
      return cleaned;
    }
    return null;
  }
  let loc = match[1]
    .replace(/\s+(?:amanh[ãa]|hoje|depois\s+de\s+amanh[ãa]|esta\s+semana|agora|tomorrow|today|this\s+week|now)$/i, '')
    .replace(/^[,\s]+|[,\s]+$/g, '')
    .trim();
  const locNorm = normalizeForMatch(loc);
  if (
    !loc ||
    /^(?:o\s+)?(?:cpu|gpu|ram|vram|pc|sistema|system|maquina|internet|web|online|google|bing|geral|portugues|ingles)$/i.test(
      locNorm
    )
  ) {
    return null;
  }
  return loc;
}

export function extractSearchQuery(
  query: string,
  context?: ResearchResolutionContext
): string {
  const original = query.replace(/[?!.]+$/g, '').trim();
  if (!original) return '';
  const norm = normalizeForMatch(original);

  // Weather query normalization (keeps location and date/day cleanly)
  if (isWeatherQuery(original)) {
    const loc = extractLocationPhrase(original);
    const isTomorrow = /\b(amanha|tomorrow)\b/i.test(norm);
    const isDayAfter = /\b(depois de amanha|day after tomorrow)\b/i.test(norm);
    const isToday = /\b(hoje|today|agora|now)\b/i.test(norm);
    const usePt = isPortugueseLocaleOrText(original, context?.locale || context?.language);
    const baseLabel = usePt ? 'previsão tempo' : 'weather forecast';
    let dayToken = '';
    if (isDayAfter) {
      dayToken = context?.now ? formatDateInTimezone(context.now, context.timezone, 2) : usePt ? 'depois de amanhã' : 'day after tomorrow';
    } else if (isTomorrow) {
      dayToken = context?.now ? formatDateInTimezone(context.now, context.timezone, 1) : usePt ? 'amanhã' : 'tomorrow';
    } else if (isToday) {
      dayToken = context?.now ? formatDateInTimezone(context.now, context.timezone, 0) : usePt ? 'hoje' : 'today';
    }
    const parts = [baseLabel, loc || '', dayToken].filter(Boolean);
    return parts.join(' ').replace(/\s{2,}/g, ' ').trim();
  }

  // Latest software/product version extraction (concise query)
  const ptVersionMatch = original.match(
    /^(?:qual\s+[ée]\s+a\s+|diga\s+a\s+)?vers[ãa]o\s+mais\s+recente\s+(?:d[oa]s?|of)\s+(.+)$/i
  );
  if (ptVersionMatch?.[1]) {
    const subject = ptVersionMatch[1].trim();
    const useEnHint = context?.locale && /^en(?:[-_]|$)/i.test(context.locale);
    return useEnHint ? `latest ${subject} version` : `latest ${subject} version`;
  }
  const enVersionMatch = original.match(
    /^(?:what\s+is\s+the\s+)?(?:latest|newest|current)\s+(?:version|release)\s+of\s+(.+)$/i
  );
  if (enVersionMatch?.[1]) {
    return `latest ${enVersionMatch[1].trim()} version`;
  }

  let cleaned = original
    // Leading conversational web-search instructions (EN & PT)
    .replace(
      /^(?:por\s+favor\s+|podes\s+|consegues\s+|please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:search|look\s+up|find|browse|check|google|pesquis(?:a|ar|e)|procur(?:a|ar|e)|busc(?:a|ar|e))\s+(?:the\s+|on\s+the\s+|na\s+|no\s+)?(?:internet|web|online)\s+(?:for|about|on|sobre|por|para|as|os|a|o)?\s*/i,
      ''
    )
    .replace(
      /^(?:por\s+favor\s+|podes\s+|consegues\s+|please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:search\s+online\s+for|web\s+search\s+for|search\s+for|look\s+up\s+(?:the\s+)?|find\s+me\s+(?:the\s+)?|pesquis(?:a|ar|e)\s+(?:por|sobre|as|os|a|o)\s+|procur(?:a|ar|e)\s+(?:informa[cç][ãa]o\s+sobre|informa[cç][õo]es\s+sobre|sobre|por|as|os|a|o)\s+|busc(?:a|ar|e)\s+(?:informa[cç][ãa]o\s+sobre|sobre|por)\s+)/i,
      ''
    )
    // Leading conversational question wrappers
    .replace(/^(?:quais\s+(?:s[ãa]o\s+)?(?:as|os)|qual\s+[ée]\s+(?:a|o)|d[áa]-me\s+(?:as|os)|mostra(?:-me)?\s+(?:as|os))\s+/i, '')
    // Trailing summarization / citation formatting clauses
    .replace(
      /\s*(?:,|;)?\s+(?:and|e)\s+(?:then\s+)?(?:summarize|summarise|list|explain|compare|give\s+me|show\s+me|provide|return|include|resum(?:a|ir|e)|list(?:a|ar|e)|expliq(?:ue|ar)|mostr(?:a|ar|e))\b[\s\S]*$/i,
      ''
    )
    .replace(
      /\s+\b(?:with|including|citing|com)\s+(?:real\s+|clickable\s+)?(?:sources?|citations?|links?|urls?|references?|fontes?|refer[eê]ncias?)\b[\s\S]*$/i,
      ''
    )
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
  const n = normalizeForMatch(query);
  if (!n) return false;
  if (NEWS_QUERY_OVERRIDE.test(n) || EXPLICIT_WEB_SEARCH_MARKERS.test(n)) return false;
  if (HARDWARE_EXTERNAL_EXCLUSION.test(n)) return false;
  if (isMetaCapabilityQuestion(query)) return false;

  // Explicit weather/forecast/location context overrides bare "temperatura"
  if (WEATHER_MARKERS.test(n) && !HARDWARE_NOUNS.test(n)) {
    return false;
  }
  if (TEMPERATURE_WORD.test(n) && !HARDWARE_NOUNS.test(n)) {
    if (WEATHER_TIME_HINT.test(n) || LOCATION_PREPOSITION_HINT.test(n)) {
      return false;
    }
  }

  const matchedSubsystems = [
    /\b(cpu|processador|processor)\b/i,
    /\b(ram|memoria|memory)\b/i,
    /\b(gpu|vram|grafica|graphics)\b/i,
  ].filter((rx) => rx.test(n)).length;
  if (matchedSubsystems >= 2) {
    return true;
  }
  if (HARDWARE_NOUNS.test(n) && (HOST_STATE_MARKERS.test(n) || TEMPERATURE_WORD.test(n))) {
    return true;
  }
  // Bare "temperatura?" without location/forecast can stay cautious; only explicit host markers trigger hardware
  return false;
}

export function isCurrentNewsQuery(query: string): boolean {
  const n = normalizeForMatch(query);
  if (!n || isHostHardwareTelemetryQuery(query)) return false;
  return (
    NEWS_QUERY_OVERRIDE.test(n) ||
    /(?<![a-z0-9_])(today|tomorrow|hoje|amanha|yesterday|ontem|this week|esta semana|right now|agora)(?![a-z0-9_])/i.test(
      n
    )
  );
}

export function isTimeSensitiveForWikipediaExclusion(
  query: string,
  freshness?: LangSearchFreshness,
  intentCategory?: ResearchIntentCategory
): boolean {
  if (
    intentCategory === 'weather' ||
    intentCategory === 'news' ||
    intentCategory === 'latest_version' ||
    intentCategory === 'current_event'
  ) {
    return true;
  }
  if (freshness === 'oneDay' || freshness === 'oneWeek' || freshness === 'oneMonth') {
    return true;
  }
  const n = normalizeForMatch(query);
  return (
    isCurrentNewsQuery(query) ||
    isWeatherQuery(query) ||
    LATEST_VERSION_MARKERS.test(n) ||
    CURRENT_EVENT_MARKERS.test(n) ||
    /\b(latest|newest|current|recent|mais recente|ultim[ao]s?|versao|version|release|eleicoes|elections|ganhou|who won)\b/i.test(
      n
    )
  );
}

export function inferSearchFreshness(
  query: string
): 'oneDay' | 'oneWeek' | 'oneMonth' | undefined {
  const n = normalizeForMatch(query);
  if (!n || isHostHardwareTelemetryQuery(query) || isMetaCapabilityQuestion(query)) return undefined;
  if (isWeatherQuery(query)) {
    if (/\b(esta semana|this week|proximos dias|next days|7 dias|7 days)\b/i.test(n)) {
      return 'oneWeek';
    }
    return 'oneDay';
  }
  if (
    /(?<![a-z0-9_])(today|hoje|tomorrow|amanha|depois de amanha|right now|agora|yesterday|ontem|breaking|headlines?|manchetes?|happened yesterday|aconteceu ontem|noticias de hoje|latest news|ultimas noticias)(?![a-z0-9_])/i.test(
      n
    )
  ) {
    return 'oneDay';
  }
  if (
    /(?<![a-z0-9_])(this week|esta semana|recent|recently|novidades|atualidades|acontecimentos|news|noticia|noticias)(?![a-z0-9_])/i.test(
      n
    )
  ) {
    return 'oneWeek';
  }
  if (CURRENT_TIME_MARKERS.test(n)) {
    return 'oneMonth';
  }
  return undefined;
}

function buildSubQueries(
  query: string,
  mode: ResearchDecision['mode'],
  context?: ResearchResolutionContext
): string[] {
  const cleaned = extractSearchQuery(query, context);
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

function isBareLocationFollowUp(query: string): boolean {
  const cleaned = query.replace(/[?!.]+$/g, '').trim();
  const n = normalizeForMatch(cleaned);
  if (!n || n.length > 64) return false;
  if (FOLLOWUP_LOCATION_PREFIX_MARKERS.test(n)) return true;
  // Bare location like "Cabreiros, Braga" or "Cabreiros Braga Portugal"
  if (
    cleaned.includes(',') &&
    cleaned.split(/\s+/).length <= 5 &&
    !WEATHER_MARKERS.test(n) &&
    !BASIC_DEFINITION_MARKERS.test(n) &&
    !HARDWARE_NOUNS.test(n) &&
    !MEMORY_PERSONAL_MARKERS.test(n) &&
    !EXPLICIT_WEB_SEARCH_MARKERS.test(n) &&
    !isMetaCapabilityQuestion(cleaned)
  ) {
    return true;
  }
  return false;
}

function isBareDateFollowUp(query: string): boolean {
  return FOLLOWUP_DATE_ONLY_MARKERS.test(normalizeForMatch(query));
}

function isBareSearchFollowUp(query: string): boolean {
  const n = normalizeForMatch(query);
  if (!n) return false;
  if (BARE_SEARCH_FOLLOWUP_MARKERS.test(n)) return true;
  if (/^(?:ve\s+se\s+ha\s+novidades|procura\s+mais\s+informacao|pesquisa\s+mais\s+sobre\s+isso|check\s+if\s+there\s+are\s+updates)$/i.test(n)) {
    return true;
  }
  return false;
}

/**
 * Classifies whether a single request should be answered directly, served from memory,
 * or routed to external web research.
 */
export function classifyResearchNeed(
  query: string,
  context?: ResearchResolutionContext
): ResearchDecision {
  const q = query.trim();
  const n = normalizeForMatch(q);
  if (!q) {
    return {
      mode: 'direct',
      needsWeb: false,
      needsMemory: false,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Empty query — respond directly.',
      suggestedQueries: [],
      intentCategory: 'general',
    };
  }

  // Meta-questions about Jarvis permissions, search engines, or browser autonomy
  if (isMetaCapabilityQuestion(q)) {
    return {
      mode: 'direct',
      needsWeb: false,
      needsMemory: false,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Capability/permission question — answer accurately from actual Jarvis configuration and tools without web search.',
      suggestedQueries: [],
      intentCategory: 'meta_capability',
      isMetaQuestion: true,
    };
  }

  if (context?.hasBrowserContext && isDeicticBrowserContextQuery(q)) {
    return {
      mode: 'direct',
      needsWeb: false,
      needsMemory: false,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Refers to the attached browser page context — answer from attached page without redundant web search.',
      suggestedQueries: [],
      intentCategory: 'general',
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
      intentCategory: 'hardware',
    };
  }

  if (CONTINUE_PROJECT_MARKERS.test(n) && !NEWS_QUERY_OVERRIDE.test(n)) {
    return {
      mode: 'continue_project',
      needsWeb: false,
      needsMemory: true,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Continuing prior project context — retrieve interconnected project memory first.',
      suggestedQueries: [],
      intentCategory: 'memory',
    };
  }

  if (MEMORY_PERSONAL_MARKERS.test(n)) {
    return {
      mode: 'local_memory',
      needsWeb: false,
      needsMemory: true,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'User-specific or prior-decision question — query local knowledge graph.',
      suggestedQueries: [],
      intentCategory: 'memory',
    };
  }

  if (LOCAL_FILES_MARKERS.test(n)) {
    return {
      mode: 'local_knowledge',
      needsWeb: false,
      needsMemory: true,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'References local files/config — search local knowledge base and workspace memory.',
      suggestedQueries: [],
      intentCategory: 'memory',
    };
  }

  // Weather forecast queries (PT & EN)
  if (isWeatherQuery(q)) {
    return {
      mode: 'web_search',
      needsWeb: true,
      needsMemory: false,
      delegateToResearchAgent: false,
      compareMultipleSources: true,
      reason: 'Weather forecast query — search live external weather sources.',
      suggestedQueries: buildSubQueries(q, 'web_search', context),
      intentCategory: 'weather',
    };
  }

  // Bare search command without topic ("pesquisa tu", "pesquisa isso")
  if (isBareSearchFollowUp(q)) {
    return {
      mode: 'direct',
      needsWeb: false,
      needsMemory: true,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Follow-up search command without a topic in this turn; requires prior user context to search.',
      suggestedQueries: [],
      intentCategory: 'follow_up',
      isFollowUp: true,
    };
  }

  if (COMPLEX_RESEARCH_MARKERS.test(n) || q.length > 220) {
    return {
      mode: 'complex_delegation',
      needsWeb: true,
      needsMemory: true,
      delegateToResearchAgent: true,
      compareMultipleSources: true,
      reason: 'Multi-part research question — run Jarvis multi-source research with verification.',
      suggestedQueries: buildSubQueries(q, 'complex_delegation', context),
      intentCategory: 'current_event',
    };
  }

  if (COMPARE_MARKERS.test(n)) {
    return {
      mode: 'comparative_research',
      needsWeb: true,
      needsMemory: true,
      delegateToResearchAgent: true,
      compareMultipleSources: true,
      reason: 'Comparative evaluation requested — compare multiple independent sources.',
      suggestedQueries: buildSubQueries(q, 'comparative_research', context),
      intentCategory: 'comparison',
    };
  }

  if (CURRENT_TIME_MARKERS.test(n) || EXPLICIT_WEB_SEARCH_MARKERS.test(n)) {
    const intentCategory: ResearchIntentCategory = LATEST_VERSION_MARKERS.test(n)
      ? 'latest_version'
      : NEWS_QUERY_OVERRIDE.test(n)
        ? 'news'
        : CURRENT_EVENT_MARKERS.test(n)
          ? 'current_event'
          : 'general';
    return {
      mode: 'web_search',
      needsWeb: true,
      needsMemory: false,
      delegateToResearchAgent: false,
      compareMultipleSources: true,
      reason: EXPLICIT_WEB_SEARCH_MARKERS.test(n)
        ? 'Explicit web search requested — search external web sources via Jarvis backend.'
        : 'Time-sensitive or changing information — search external web sources.',
      suggestedQueries: buildSubQueries(q, 'web_search', context),
      intentCategory,
    };
  }

  if (OFFICIAL_DOCS_MARKERS.test(n)) {
    return {
      mode: 'official_docs',
      needsWeb: true,
      needsMemory: true,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Technical issue or specification lookup — consult official documentation and reliable sources.',
      suggestedQueries: buildSubQueries(q, 'official_docs', context),
      intentCategory: 'docs',
    };
  }

  if (BASIC_DEFINITION_MARKERS.test(n)) {
    return {
      mode: 'direct',
      needsWeb: false,
      needsMemory: false,
      delegateToResearchAgent: false,
      compareMultipleSources: false,
      reason: 'Foundational concept — answer directly without unnecessary web search.',
      suggestedQueries: [],
      intentCategory: 'encyclopedic',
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
    intentCategory: 'general',
  };
}

/**
 * Resolves follow-up research intent and search queries using bounded RECENT USER messages ONLY.
 * Assistant turns are intentionally ignored so prior hallucinations never steer or poison research.
 */
export function resolveResearchDecisionWithHistory(
  query: string,
  history: ResearchHistoryMessage[] = [],
  context?: ResearchResolutionContext
): { decision: ResearchDecision; effectiveQuery: string; freshness?: LangSearchFreshness } {
  const trimmed = query.trim();
  const base = classifyResearchNeed(trimmed, context);
  const directFreshness = inferSearchFreshness(trimmed);

  // Never override meta-capability, attached browser page references, hardware, memory, or project continuation
  if (
    base.isMetaQuestion ||
    (context?.hasBrowserContext && isDeicticBrowserContextQuery(trimmed)) ||
    base.intentCategory === 'hardware' ||
    base.intentCategory === 'memory' ||
    base.mode === 'continue_project'
  ) {
    return { decision: base, effectiveQuery: trimmed, freshness: directFreshness };
  }

  const isFollowUpCandidate =
    isBareSearchFollowUp(trimmed) || isBareLocationFollowUp(trimmed) || isBareDateFollowUp(trimmed);

  if (!isFollowUpCandidate) {
    return {
      decision: base,
      effectiveQuery: base.suggestedQueries[0] || extractSearchQuery(trimmed, context) || trimmed,
      freshness: directFreshness,
    };
  }

  // Gather at most 6 recent USER turns (newest first), skipping bare meta/hardware/follow-up turns
  const recentUserTurns = history
    .filter((m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim().length > 0)
    .slice(-6)
    .reverse()
    .map((m) => m.content.trim());

  let anchorTopic: string | null = null;
  let anchorDecision: ResearchDecision | null = null;
  let inheritedLocation: string | null = null;
  let inheritedDayToken: 'today' | 'tomorrow' | 'dayAfter' | null = null;

  for (const prev of recentUserTurns) {
    const prevNorm = normalizeForMatch(prev);
    if (isMetaCapabilityQuestion(prev)) continue;
    if (isHostHardwareTelemetryQuery(prev)) break; // Stop at unrelated hardware context

    if (isBareSearchFollowUp(prev)) continue;

    if (!inheritedDayToken) {
      if (/\b(depois de amanha|day after tomorrow)\b/i.test(prevNorm)) inheritedDayToken = 'dayAfter';
      else if (/\b(amanha|tomorrow)\b/i.test(prevNorm)) inheritedDayToken = 'tomorrow';
      else if (/\b(hoje|today)\b/i.test(prevNorm)) inheritedDayToken = 'today';
    }

    if (isBareDateFollowUp(prev)) continue;

    if (isBareLocationFollowUp(prev)) {
      if (!inheritedLocation) {
        const locMatch = prev.match(/^(?:e\s+)?(?:em|na|no|in|at|for)\s+(.+?)[\s?!.]*$/i);
        inheritedLocation = (locMatch?.[1] || prev.replace(/[?!.]+$/g, '')).trim();
      }
      continue;
    }

    const prevDecision = classifyResearchNeed(prev, context);
    // Stop carrying over if the prior topic is a completely unrelated encyclopedic/general prompt
    if (prevDecision.needsWeb || isWeatherQuery(prev)) {
      anchorTopic = prev;
      anchorDecision = prevDecision;
      if (!inheritedLocation && isWeatherQuery(prev)) {
        inheritedLocation = extractLocationPhrase(prev);
      }
      break;
    }
    // Allow explicit "pesquisa isso" / "search it" to research the immediately preceding substantive question
    if (isBareSearchFollowUp(trimmed) && prev.length >= 4 && prevDecision.intentCategory !== 'memory') {
      anchorTopic = prev;
      anchorDecision = prevDecision;
      break;
    }
    break;
  }

  if (!anchorTopic || !anchorDecision) {
    return {
      decision: base,
      effectiveQuery: trimmed,
      freshness: directFreshness,
    };
  }

  // Override location or date if current turn provides a refinement
  const curNorm = normalizeForMatch(trimmed);
  let finalLocation = inheritedLocation;
  if (isBareLocationFollowUp(trimmed)) {
    const locMatch = trimmed.match(/^(?:e\s+)?(?:em|na|no|in|at|for)\s+(.+?)[\s?!.]*$/i);
    finalLocation = (locMatch?.[1] || trimmed.replace(/[?!.]+$/g, '')).trim();
  }

  let finalDay = inheritedDayToken;
  if (isBareDateFollowUp(trimmed) || /\b(amanha|tomorrow|hoje|today|depois de amanha)\b/i.test(curNorm)) {
    if (/\b(depois de amanha|day after tomorrow)\b/i.test(curNorm)) finalDay = 'dayAfter';
    else if (/\b(amanha|tomorrow)\b/i.test(curNorm)) finalDay = 'tomorrow';
    else if (/\b(hoje|today)\b/i.test(curNorm)) finalDay = 'today';
  }

  if (anchorDecision.intentCategory === 'weather' || isWeatherQuery(anchorTopic)) {
    const usePt = isPortugueseLocaleOrText(`${anchorTopic} ${trimmed}`, context?.locale || context?.language);
    const label = usePt ? 'previsão tempo' : 'weather forecast';
    const dayStr =
      finalDay === 'dayAfter'
        ? context?.now
          ? formatDateInTimezone(context.now, context.timezone, 2)
          : usePt
            ? 'depois de amanhã'
            : 'day after tomorrow'
        : finalDay === 'tomorrow'
          ? context?.now
            ? formatDateInTimezone(context.now, context.timezone, 1)
            : usePt
              ? 'amanhã'
              : 'tomorrow'
          : finalDay === 'today'
            ? context?.now
              ? formatDateInTimezone(context.now, context.timezone, 0)
              : usePt
                ? 'hoje'
                : 'today'
            : '';
    const mergedQuery = [label, finalLocation || '', dayStr].filter(Boolean).join(' ').replace(/\s{2,}/g, ' ').trim();
    return {
      decision: {
        mode: 'web_search',
        needsWeb: true,
        needsMemory: false,
        delegateToResearchAgent: false,
        compareMultipleSources: true,
        reason: `Follow-up weather query resolved from recent user context ("${anchorTopic.slice(0, 60)}").`,
        suggestedQueries: [mergedQuery],
        intentCategory: 'weather',
        isFollowUp: true,
        usedHistory: true,
      },
      effectiveQuery: mergedQuery,
      freshness: 'oneDay',
    };
  }

  const baseAnchorQuery = extractSearchQuery(anchorTopic, context) || anchorTopic;
  const mergedQuery =
    isBareLocationFollowUp(trimmed) && finalLocation
      ? `${baseAnchorQuery} ${finalLocation}`
      : isBareDateFollowUp(trimmed) && finalDay
        ? `${baseAnchorQuery} ${finalDay === 'tomorrow' ? (context?.now ? formatDateInTimezone(context.now, context.timezone, 1) : 'tomorrow') : finalDay === 'today' ? (context?.now ? formatDateInTimezone(context.now, context.timezone, 0) : 'today') : 'day after tomorrow'}`
        : baseAnchorQuery;
  const mergedFreshness =
    isBareDateFollowUp(trimmed) ? 'oneDay' : inferSearchFreshness(anchorTopic) ?? inferSearchFreshness(mergedQuery);

  return {
    decision: {
      mode: anchorDecision.mode === 'direct' ? 'web_search' : anchorDecision.mode,
      needsWeb: true,
      needsMemory: false,
      delegateToResearchAgent: anchorDecision.delegateToResearchAgent,
      compareMultipleSources: true,
      reason: `Follow-up search request resolved from recent user context ("${anchorTopic.slice(0, 60)}").`,
      suggestedQueries: [mergedQuery],
      intentCategory: anchorDecision.intentCategory === 'general' ? 'follow_up' : anchorDecision.intentCategory,
      isFollowUp: true,
      usedHistory: true,
    },
    effectiveQuery: mergedQuery,
    freshness: mergedFreshness,
  };
}
