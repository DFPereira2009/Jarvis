/**
 * European Portuguese (pt-PT) speech text normalization layer for local offline TTS (Piper Tugão).
 * Pure, deterministic, zero external dependencies, designed to preserve semantic meaning,
 * proper nouns, technical identifiers, and natural prosody without adding noticeable latency.
 */

const PT_PT_UNITS = [
  'zero',
  'um',
  'dois',
  'três',
  'quatro',
  'cinco',
  'seis',
  'sete',
  'oito',
  'nove',
];

const PT_PT_UNITS_FEM = [
  'zero',
  'uma',
  'duas',
  'três',
  'quatro',
  'cinco',
  'seis',
  'sete',
  'oito',
  'nove',
];

const PT_PT_TEENS = [
  'dez',
  'onze',
  'doze',
  'treze',
  'catorze',
  'quinze',
  'dezasseis',
  'dezassete',
  'dezoito',
  'dezanove',
];

const PT_PT_TENS = [
  '',
  'dez',
  'vinte',
  'trinta',
  'quarenta',
  'cinquenta',
  'sessenta',
  'setenta',
  'oitenta',
  'noventa',
];

const PT_PT_HUNDREDS = [
  '',
  'cento',
  'duzentos',
  'trezentos',
  'quatrocentos',
  'quinhentos',
  'seiscentos',
  'setecentos',
  'oitocentos',
  'novecentos',
];

const PT_PT_HUNDREDS_FEM = [
  '',
  'cento',
  'duzentas',
  'trezentas',
  'quatrocentas',
  'quinhentas',
  'seiscentas',
  'setecentas',
  'oitocentas',
  'novecentas',
];

const PT_PT_MONTHS: Record<number, string> = {
  1: 'janeiro',
  2: 'fevereiro',
  3: 'março',
  4: 'abril',
  5: 'maio',
  6: 'junho',
  7: 'julho',
  8: 'agosto',
  9: 'setembro',
  10: 'outubro',
  11: 'novembro',
  12: 'dezembro',
};

const PT_PT_ORDINAL_UNITS_M = [
  '',
  'primeiro',
  'segundo',
  'terceiro',
  'quarto',
  'quinto',
  'sexto',
  'sétimo',
  'oitavo',
  'nono',
];

const PT_PT_ORDINAL_TENS_M = [
  '',
  'décimo',
  'vigésimo',
  'trigésimo',
  'quadragésimo',
  'quinquagésimo',
  'sexagésimo',
  'septuagésimo',
  'octogésimo',
  'nonagésimo',
];

function underThousandToPtPt(n: number, feminine = false): string {
  const units = feminine ? PT_PT_UNITS_FEM : PT_PT_UNITS;
  const hundreds = feminine ? PT_PT_HUNDREDS_FEM : PT_PT_HUNDREDS;

  if (n === 0) return 'zero';
  if (n === 100) return 'cem';

  const parts: string[] = [];
  const c = Math.floor(n / 100);
  const rem = n % 100;

  if (c > 0) {
    parts.push(hundreds[c]);
  }
  if (rem > 0) {
    if (rem < 10) {
      parts.push(units[rem]);
    } else if (rem < 20) {
      parts.push(PT_PT_TEENS[rem - 10]);
    } else {
      const d = Math.floor(rem / 10);
      const u = rem % 10;
      if (u === 0) {
        parts.push(PT_PT_TENS[d]);
      } else {
        parts.push(`${PT_PT_TENS[d]} e ${units[u]}`);
      }
    }
  }
  return parts.join(' e ');
}

export function integerToPtPtWords(rawValue: number, options: { feminine?: boolean } = {}): string {
  if (!Number.isFinite(rawValue)) return String(rawValue);
  const feminine = Boolean(options.feminine);
  const n = Math.trunc(rawValue);

  if (n < 0) {
    return `menos ${integerToPtPtWords(Math.abs(n), options)}`;
  }
  if (n === 0) return 'zero';
  if (n > 999_999_999) {
    return String(n).split('').map((d) => PT_PT_UNITS[Number(d)] ?? d).join(' ');
  }

  const millions = Math.floor(n / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1000);
  const rest = n % 1000;

  const segments: string[] = [];

  if (millions > 0) {
    if (millions === 1) {
      segments.push('um milhão');
    } else {
      segments.push(`${underThousandToPtPt(millions, false)} milhões`);
    }
  }

  if (thousands > 0) {
    if (thousands === 1) {
      segments.push('mil');
    } else {
      segments.push(`${underThousandToPtPt(thousands, false)} mil`);
    }
  }

  if (rest > 0) {
    const restText = underThousandToPtPt(rest, feminine);
    if (segments.length > 0) {
      const needsConjunction = rest < 100 || rest % 100 === 0;
      if (needsConjunction) {
        segments[segments.length - 1] = `${segments[segments.length - 1]} e ${restText}`;
      } else {
        segments.push(restText);
      }
    } else {
      segments.push(restText);
    }
  } else if (millions > 0 && thousands > 0) {
    return `${segments[0]} e ${segments[1]}`;
  }

  return segments.join(' ');
}

export function decimalStringToPtPtWords(rawToken: string, options: { feminine?: boolean } = {}): string {
  const normalized = rawToken.trim();
  const isNeg = normalized.startsWith('-');
  const unsigned = isNeg ? normalized.slice(1) : normalized;
  const sepIdx = unsigned.search(/[.,]/);
  if (sepIdx === -1) {
    const intVal = Number(unsigned);
    if (!Number.isFinite(intVal)) return rawToken;
    const words = integerToPtPtWords(intVal, options);
    return isNeg ? `menos ${words}` : words;
  }

  const intPartStr = unsigned.slice(0, sepIdx) || '0';
  const fracPartStr = unsigned.slice(sepIdx + 1);
  const intVal = Number(intPartStr);
  if (!Number.isFinite(intVal)) return rawToken;

  const intWords = integerToPtPtWords(intVal, options);
  let fracWords: string;

  if (!fracPartStr) {
    return isNeg ? `menos ${intWords}` : intWords;
  }

  if (fracPartStr.startsWith('0') || fracPartStr.length > 2) {
    fracWords = fracPartStr
      .split('')
      .map((d) => PT_PT_UNITS[Number(d)] ?? d)
      .join(' ');
  } else {
    const fracVal = Number(fracPartStr);
    fracWords = Number.isFinite(fracVal) ? integerToPtPtWords(fracVal, { feminine: false }) : fracPartStr;
  }

  const combined = `${intWords} vírgula ${fracWords}`;
  return isNeg ? `menos ${combined}` : combined;
}

function ordinalToPtPtWords(n: number, feminine: boolean): string | null {
  if (!Number.isInteger(n) || n < 1 || n > 99) return null;
  const tens = Math.floor(n / 10);
  const unit = n % 10;
  const parts: string[] = [];
  if (tens > 0) parts.push(PT_PT_ORDINAL_TENS_M[tens]);
  if (unit > 0) parts.push(PT_PT_ORDINAL_UNITS_M[unit]);
  let result = parts.join(' ');
  if (feminine) {
    result = result.replace(/o\b/g, 'a');
  }
  return result;
}

function formatPtPtTime(hourRaw: number, minuteRaw: number): string {
  if (hourRaw === 0 && minuteRaw === 0) return 'meia-noite';
  if (hourRaw === 12 && minuteRaw === 0) return 'meio-dia';

  const hourWords =
    hourRaw === 0
      ? 'meia-noite'
      : `${integerToPtPtWords(hourRaw, { feminine: true })} ${hourRaw === 1 ? 'hora' : 'horas'}`;

  if (minuteRaw === 0) {
    return hourWords;
  }
  const minWords = `${integerToPtPtWords(minuteRaw, { feminine: false })} ${minuteRaw === 1 ? 'minuto' : 'minutos'}`;
  return `${hourWords} e ${minWords}`;
}

function formatPtPtDate(day: number, month: number, year: number): string | null {
  const monthName = PT_PT_MONTHS[month];
  if (!monthName || day < 1 || day > 31 || year < 1000 || year > 2999) return null;
  const dayWords = integerToPtPtWords(day, { feminine: false });
  const yearWords = integerToPtPtWords(year, { feminine: false });
  return `${dayWords} de ${monthName} de ${yearWords}`;
}

function normalizeUrlToken(rawUrl: string): string {
  const trailingMatch = rawUrl.match(/([.,;:!?)]+)$/);
  const trailing = trailingMatch ? trailingMatch[1] : '';
  const cleanUrl = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
  try {
    const parsed = new URL(cleanUrl);
    const host = parsed.hostname.replace(/^www\./i, '');
    return `ligação para ${host}${trailing}`;
  } catch {
    return `ligação web${trailing}`;
  }
}

/**
 * Normalizes European Portuguese (pt-PT) text for natural offline neural TTS (Piper Tugão).
 */
export function normalizePtPtForSpeech(input: string): string {
  if (typeof input !== 'string') return '';
  const trimmedOriginal = input.trim();
  if (!trimmedOriginal) return '';

  let text = trimmedOriginal
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');

  // 1. Replace fenced code blocks safely so raw syntax isn't spelled out
  text = text.replace(/```[\s\S]*?```/g, '\nBloco de código omitido.\n');

  // 2. Markdown links: keep spoken label cleanly
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, '$1');

  // 3. Bare HTTP(S) URLs: speak clean hostname instead of query parameters/slashes
  text = text.replace(/\bhttps?:\/\/[^\s<>"'`]+/gi, (match) => normalizeUrlToken(match));

  // 4. Email addresses
  text = text.replace(/\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, '$1 arroba $2');

  // 5. Inline code backticks: strip backticks and smooth simple snake_case tokens
  text = text.replace(/`([^`\n]+)`/g, (_m, inner: string) => {
    if (/^[a-z0-9_]+$/i.test(inner) && inner.includes('_')) {
      return inner.replace(/_/g, ' ');
    }
    return inner;
  });

  // 6. Markdown structural formatting & bullet line pauses
  text = text
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,;:!?]|$)/g, '$1$2')
    .replace(/^[ \t]*[-*•][ \t]+/gm, '');

  // Ensure line breaks introduce clean sentence pauses instead of fusing sentences together
  text = text.replace(/([^\n.!?:;,])[ \t]*\n+[ \t]*(?=[^\n])/g, '$1. ');
  text = text.replace(/\n+/g, ' ');

  // 7. Abbreviations in pt-PT (before generic period/number passes)
  const abbrevRules: Array<[RegExp, string]> = [
    [/\bExm[aª]\.(?=\s|$)/gi, 'Excelentíssima'],
    [/\bExm[oº]\.(?=\s|$)/gi, 'Excelentíssimo'],
    [/\b(?:Sra\.|Sr\.ª)(?=\s|$)/g, 'Senhora'],
    [/\bSr\.(?=\s|$)/g, 'Senhor'],
    [/\b(?:Dra\.|Dr\.ª)(?=\s|$)/g, 'Doutora'],
    [/\bDr\.(?=\s|$)/g, 'Doutor'],
    [/\bEng\.ª(?=\s|$)/g, 'Engenheira'],
    [/\b(?:Eng\.º|Eng\.)(?=\s|$)/g, 'Engenheiro'],
    [/\bProf\.ª(?=\s|$)/g, 'Professora'],
    [/\bProf\.(?=\s|$)/g, 'Professor'],
    [/\bp\.\s*ex\./gi, 'por exemplo'],
    [/\bi\.\s*e\./gi, 'isto é'],
    [/\bn\.?\s*º(?=\s|\d|$)/gi, 'número'],
    [/\bart\.?\s*º(?=\s|\d|$)/gi, 'artigo'],
    [/\baprox\.(?=\s|$)/gi, 'aproximadamente'],
    [/\bmáx\.(?=\s|$)/gi, 'máximo'],
    [/\bmín\.(?=\s|$)/gi, 'mínimo'],
    [/\bpág\.(?=\s|\d|$)/gi, 'página'],
    [/\bcap\.(?=\s|\d|$)/gi, 'capítulo'],
    [/\btel\.(?=\s|:|\d|$)/gi, 'telefone'],
    [/\bobs\.(?=\s|:|$)/gi, 'observação'],
    [/\betc\.(?=\s+[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ]|\s*$)/g, 'et cetera.'],
    [/\betc\.(?=\s)/gi, 'et cetera'],
  ];
  for (const [pattern, replacement] of abbrevRules) {
    text = text.replace(pattern, replacement);
  }

  // 8. Dates (DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD)
  text = text.replace(
    /\b(0?[1-9]|[12]\d|3[01])[\/\-](0?[1-9]|1[0-2])[\/\-]((?:19|20)\d{2})\b/g,
    (m, dStr: string, mStr: string, yStr: string) =>
      formatPtPtDate(Number(dStr), Number(mStr), Number(yStr)) ?? m
  );
  text = text.replace(
    /\b((?:19|20)\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])\b/g,
    (m, yStr: string, mStr: string, dStr: string) =>
      formatPtPtDate(Number(dStr), Number(mStr), Number(yStr)) ?? m
  );

  // 9. Explicit Portuguese time phrases ("09 horas e 30 minutos") and compact times ("09:30", "09h30")
  text = text.replace(
    /\b([01]?\d|2[0-3])\s+(horas?)\s+e\s+([0-5]?\d)\s+(minutos?)\b/gi,
    (_m, hStr: string, _hUnit: string, mStr: string, _mUnit: string) => {
      const h = Number(hStr);
      const min = Number(mStr);
      const hWord = `${integerToPtPtWords(h, { feminine: true })} ${h === 1 ? 'hora' : 'horas'}`;
      const mWord = `${integerToPtPtWords(min, { feminine: false })} ${min === 1 ? 'minuto' : 'minutos'}`;
      return `${hWord} e ${mWord}`;
    }
  );
  text = text.replace(
    /(?<![A-Za-z0-9./:-])\b([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?\b(?![.:]\d|[A-Za-z0-9_-])/g,
    (_m, hStr: string, mStr: string) => formatPtPtTime(Number(hStr), Number(mStr))
  );
  text = text.replace(
    /(?<![A-Za-z0-9./:-])\b([01]?\d|2[0-3])h([0-5]\d)?\b(?![A-Za-z0-9_-])/g,
    (_m, hStr: string, mStr?: string) => formatPtPtTime(Number(hStr), mStr ? Number(mStr) : 0)
  );

  // 10. Temperatures, percentages, currency, and numeric units
  text = text.replace(
    /(?<![A-Za-zÀ-ÿ0-9_./:-])(-?\d+(?:[.,]\d+)?)\s*°\s*C\b/gi,
    (_m, numStr: string) => `${decimalStringToPtPtWords(numStr)} graus Celsius`
  );
  text = text.replace(
    /(?<![A-Za-zÀ-ÿ0-9_./:-])(-?\d+(?:[.,]\d+)?)\s*°\s*F\b/gi,
    (_m, numStr: string) => `${decimalStringToPtPtWords(numStr)} graus Fahrenheit`
  );
  text = text.replace(
    /(?<![A-Za-zÀ-ÿ0-9_./:-])(-?\d+(?:[.,]\d+)?)\s*°(?![A-Za-z])/g,
    (_m, numStr: string) => `${decimalStringToPtPtWords(numStr)} graus`
  );
  text = text.replace(
    /(?<![A-Za-zÀ-ÿ0-9_./:-])(-?\d+(?:[.,]\d+)?)\s*%/g,
    (_m, numStr: string) => `${decimalStringToPtPtWords(numStr)} por cento`
  );
  text = text.replace(
    /(?<![A-Za-zÀ-ÿ0-9_./:-])€\s*(\d+(?:[.,]\d{1,2})?)\b/g,
    (_m, numStr: string) => {
      const normalized = numStr.replace('.', ',');
      const [intS, centsS] = normalized.split(',');
      const euros = Number(intS);
      const euroPart = `${integerToPtPtWords(euros)} ${euros === 1 ? 'euro' : 'euros'}`;
      if (!centsS) return euroPart;
      if (centsS.length === 2 && Number(centsS) > 0) {
        const cents = Number(centsS);
        return `${euroPart} e ${integerToPtPtWords(cents)} ${cents === 1 ? 'cêntimo' : 'cêntimos'}`;
      }
      if (Number(centsS) === 0) return euroPart;
      return `${decimalStringToPtPtWords(normalized)} euros`;
    }
  );
  text = text.replace(
    /(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d{1,2})?)\s*(?:€|EUR\b)/g,
    (_m, numStr: string) => {
      const normalized = numStr.replace('.', ',');
      const [intS, centsS] = normalized.split(',');
      const euros = Number(intS);
      const euroPart = `${integerToPtPtWords(euros)} ${euros === 1 ? 'euro' : 'euros'}`;
      if (!centsS) return euroPart;
      if (centsS.length === 2 && Number(centsS) > 0) {
        const cents = Number(centsS);
        return `${euroPart} e ${integerToPtPtWords(cents)} ${cents === 1 ? 'cêntimo' : 'cêntimos'}`;
      }
      if (Number(centsS) === 0) return euroPart;
      return `${decimalStringToPtPtWords(normalized)} euros`;
    }
  );

  // Common unit expressions attached to numbers
  const unitRules: Array<[RegExp, string]> = [
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*km\/h\b/gi, 'quilómetros por hora'],
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*m\/s\b/gi, 'metros por segundo'],
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*km\b/gi, 'quilómetros'],
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*(?:GB|GiB)\b/g, 'gigabytes'],
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*(?:MB|MiB)\b/g, 'megabytes'],
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*(?:TB|TiB)\b/g, 'terabytes'],
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*(?:KB|KiB)\b/g, 'quilobytes'],
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*GHz\b/gi, 'gigahertz'],
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*MHz\b/gi, 'megahertz'],
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*ms\b/g, 'milissegundos'],
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*seg\.?(?=\s|$|[.,;:!?])/gi, 'segundos'],
    [/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+(?:[.,]\d+)?)\s*min\.?(?=\s|$|[.,;:!?])/gi, 'minutos'],
  ];
  for (const [pattern, unitWord] of unitRules) {
    text = text.replace(pattern, (_m, numStr: string) => `${decimalStringToPtPtWords(numStr)} ${unitWord}`);
  }

  // 11. Ordinals (1.º, 2.ª, 3º)
  text = text.replace(/(?<![A-Za-zÀ-ÿ0-9_./:-])(\d{1,2})\.?([ºª])(?=\s|$|[.,;:!?])/g, (m, numStr: string, mark: string) => {
    const word = ordinalToPtPtWords(Number(numStr), mark === 'ª');
    return word ?? m;
  });

  // 12. Number + explicit feminine noun agreement (1/2 horas, páginas, semanas, vezes, imagens)
  text = text.replace(
    /(?<![A-Za-zÀ-ÿ0-9_./:-])(\d+)\s+(horas?|minutos?|segundos?|vez(?:es)?|páginas?|semanas?|pessoas?|imagens?)\b/gi,
    (_m, numStr: string, noun: string) => {
      const lowerNoun = noun.toLowerCase();
      const fem = /^(hora|vez|página|semana|pessoa|imagem)/.test(lowerNoun);
      return `${integerToPtPtWords(Number(numStr), { feminine: fem })} ${noun}`;
    }
  );

  // 13. Standalone decimals (18,5 or 3.14) and integers (29, 2026), skipping multi-dot versions/IPs (1.4.0, 127.0.0.1) & identifiers (piper1-gpl, i5-13400F)
  text = text.replace(
    /(?<![A-Za-zÀ-ÿ0-9_./:-])(-?\d+,\d+)(?![.,]\d|[A-Za-zÀ-ÿ0-9_-])/g,
    (_m, numStr: string) => decimalStringToPtPtWords(numStr)
  );
  text = text.replace(
    /(?<![A-Za-zÀ-ÿ0-9_./:-])(-?\d+\.\d+)(?![.,]\d|[A-Za-zÀ-ÿ0-9_-])/g,
    (_m, numStr: string) => decimalStringToPtPtWords(numStr)
  );
  text = text.replace(
    /(?<![A-Za-zÀ-ÿ0-9_./:-])(-?\d+)(?![.,]\d|[A-Za-zÀ-ÿ0-9_/-])/g,
    (_m, numStr: string) => {
      const val = Number(numStr);
      if (!Number.isFinite(val)) return numStr;
      return integerToPtPtWords(val);
    }
  );

  // 14. Symbols & natural phrasing pauses
  text = text
    .replace(/\s+&\s+/g, ' e ')
    .replace(/\s*(?:->|=>|→)\s*/g, ', para ')
    .replace(/\.{3,}|…/g, ', ')
    .replace(/\s+[—–-]\s+/g, ', ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/([;!?])(?=[A-Za-zÀ-ÿ0-9])/g, '$1 ')
    .replace(/(?<=[A-Za-zÀ-ÿ]):(?=[A-Za-zÀ-ÿ0-9])/g, ': ')
    .replace(/(?<!\d),(?=[A-Za-zÀ-ÿ0-9])/g, ', ')
    .replace(/(?<=[a-zà-ÿ)])\.(?=[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ])/g, '. ')
    .replace(/,\s*\./g, '.')
    .replace(/\.{2,}/g, '.')
    .trim();

  return text || trimmedOriginal;
}
