import type { SupportedLocale } from './material';
import { findQuoteOffset } from './reader-companion';

export interface EvaluatableBlueprintOutput {
  coreThesis: string;
  mentalModels: readonly {
    title: string;
    summary: string;
    whyItMatters: string;
  }[];
  sectionMap: readonly {
    heading: string;
    takeaway: string;
    priority: string;
    anchorQuote: string;
  }[];
  microChecks: readonly {
    kind: string;
    prompt: string;
    answer: string;
    sourceQuote: string;
  }[];
}

export interface EvaluatableExplanationOutput {
  simpleExplanation: string;
  analogy: string | null;
  prerequisiteNote: string | null;
  suggestedCard: {
    prompt: string;
    answer: string;
  };
}

export interface QualityCheckIssue {
  code:
    | 'LOCALE_MISMATCH'
    | 'META_FLUFF'
    | 'SUMMARY_TOO_LONG'
    | 'SUMMARY_TOO_SHORT'
    | 'TOO_MANY_MODELS'
    | 'TRIVIA_QUESTION'
    | 'YES_NO_QUESTION'
    | 'SHALLOW_QUESTION'
    | 'UNGROUNDED_QUOTE'
    | 'ANSWER_LENGTH';
  message: string;
}

export interface QualityReport {
  passed: boolean;
  score: number; // 0..100
  issues: QualityCheckIssue[];
}

const PT_STOPWORDS = new Set([
  'de', 'da', 'do', 'das', 'dos', 'em', 'para', 'com', 'por', 'que', 'uma', 'um',
  'os', 'as', 'nao', 'não', 'mais', 'como', 'entre', 'sem', 'quando', 'porque',
  'pelo', 'pela', 'isso', 'este', 'esta', 'sao', 'são', 'ao', 'aos', 'se',
]);

const EN_STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'from', 'this', 'into', 'when', 'why',
  'how', 'what', 'which', 'without', 'between', 'through', 'because', 'while',
  'where', 'they', 'their', 'are', 'does', 'not', 'can', 'should',
]);

export function detectLikelyLocale(text: string): SupportedLocale | 'unknown' {
  const words = text
    .toLocaleLowerCase()
    .replace(/[^a-zà-öø-ÿ\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  if (words.length < 6) return 'unknown';

  let ptHits = 0;
  let enHits = 0;
  for (const w of words) {
    if (PT_STOPWORDS.has(w)) ptHits++;
    if (EN_STOPWORDS.has(w)) enHits++;
  }
  const hasPtDiacritics = /[ãõçáéíóúâêô]/i.test(text);
  if (hasPtDiacritics) ptHits += 3;

  if (ptHits === 0 && enHits === 0) return 'unknown';
  if (ptHits >= enHits * 1.2) return 'pt-BR';
  if (enHits >= ptHits * 1.2) return 'en-US';
  return 'unknown';
}

const META_FLUFF_PATTERNS = [
  /^(?:neste|este)\s+cap[ií]tulo\s*,?\s*(?:o\s+autor|os\s+autores|vamos|apresenta|introduz|aborda|explora|discute|trata)/i,
  /^(?:in\s+this\s+chapter|this\s+chapter)\s*,?\s*(?:the\s+author|we\s+will|introduces|covers|discusses|presents|explores|explains\s+how\s+the\s+book)/i,
  /^(?:este\s+trecho|neste\s+trecho)\s+(?:fala|trata|aborda|apresenta)/i,
  /^(?:this\s+passage|this\s+excerpt)\s+(?:talks\s+about|discusses|presents)/i,
];

export function hasMetaFluff(text: string): boolean {
  const clean = text.trim();
  return META_FLUFF_PATTERNS.some((pattern) => pattern.test(clean));
}

const TRIVIA_PATTERNS = [
  /^(?:qual\s+[ée]\s+(?:o\s+comando|a\s+tecla|o\s+s[ií]mbolo|o\s+operador|a\s+palavra-chave|a\s+sintaxe|o\s+pacote|a\s+fun[çc][ãa]o\s+do\s+identificador|o\s+nome\s+do\s+comando))/i,
  /^(?:que\s+(?:comando|s[ií]mbolo|operador|palavra-chave|pacote)\s+)/i,
  /^(?:which\s+(?:command|keyword|symbol|operator|flag|package|function)\s+(?:is\s+used|formats|prints|compiles|declares))/i,
  /^(?:what\s+(?:is\s+the\s+(?:blank\s+identifier|symbol|keyword|command|syntax|operator|file\s+extension)|command\s+is\s+used))/i,
  /\b(?:identificador\s+em\s+branco|blank\s+identifier)\b/i,
  /\bgofmt\b.*(?:comando|command|faz|does)/i,
  /^(?:o\s+que\s+significa\s+a\s+sigla|what\s+does\s+the\s+acronym)/i,
];

const YES_NO_PATTERNS = [
  /^(?:[ée]\s+poss[ií]vel|pode-se|podemos|existe\s+algum|o\s+\w+\s+permite|voc[êe]\s+deve)\b/i,
  /^(?:is\s+it\s+possible|can\s+you|does\s+\w+\s+(?:allow|support|permit)|should\s+you\s+always|are\s+\w+\s+mutable)\b/i,
];

const CONCEPTUAL_DEPTH_PATTERNS = [
  /\b(?:por\s+que|por\s+qual\s+motivo|como\b|(?:qual|quais)\s+(?:(?:[ée]|s[ãa]o)\s+)?(?:(?:os?|as?)\s+)?(?:impactos?|riscos?|custos?|problemas?|vantagens?|desvantagens?|diferen[çc]as?|efeitos?|consequ[êe]ncias?|trade-?offs?|limita[çc][õo]es?|raz[õo]es?|motivos?|benef[ií]cios?|papel)|o\s+que\s+(?:acontece|ocorre|falha|muda|impede|torna|exige|garante|diferencia|causa)|em\s+que\s+(?:situa[çc][ãa]o|cen[aá]rio|caso)|quando\s+(?:vale|devemos|usar|evitar|escolher|[ée]\s+prefer[ií]vel)|de\s+que\s+(?:forma|maneira))\b/i,
  /\b(?:why\b|how\s+(?:does|do|can|would|is|should)|what\s+(?:(?:is|are)\s+(?:the\s+)?)?(?:happens|breaks|fails|trade-?offs?|risks?|costs?|problems?|prevents|distinguishes|consequences?|effects?|advantages?|limitations?|makes|forces|causes|difference)|when\s+(?:should|is\s+it|would)|in\s+what\s+(?:situation|scenario|case)|compare|contrast)\b/i,
];

export function isTrivialQuestion(prompt: string): boolean {
  const clean = prompt.trim();
  return clean.length < 22 || TRIVIA_PATTERNS.some((pattern) => pattern.test(clean));
}

export function isYesNoQuestion(prompt: string): boolean {
  return YES_NO_PATTERNS.some((pattern) => pattern.test(prompt.trim()));
}

export function hasConceptualDepth(prompt: string): boolean {
  return CONCEPTUAL_DEPTH_PATTERNS.some((pattern) => pattern.test(prompt.trim()));
}

export function evaluateBlueprintQuality(
  output: EvaluatableBlueprintOutput,
  chapterText: string,
  locale: SupportedLocale,
): QualityReport {
  const issues: QualityCheckIssue[] = [];

  // 1. Locale fidelity across generated text
  const combinedSample = [
    output.coreThesis,
    ...output.mentalModels.map((m) => m.summary),
    ...output.microChecks.map((c) => `${c.prompt} ${c.answer}`),
  ].join(' ');
  const detected = detectLikelyLocale(combinedSample);
  if (detected !== 'unknown' && detected !== locale) {
    issues.push({
      code: 'LOCALE_MISMATCH',
      message: `Output appears to be in ${detected}, but requested locale is ${locale}.`,
    });
  }

  // 2. Meta-fluff check
  if (hasMetaFluff(output.coreThesis)) {
    issues.push({
      code: 'META_FLUFF',
      message: 'coreThesis uses meta-narration ("In this chapter, the author...") instead of stating the real idea directly.',
    });
  }

  // 3. Summary conciseness & completeness
  if (output.coreThesis.trim().length > 360) {
    issues.push({
      code: 'SUMMARY_TOO_LONG',
      message: `coreThesis is ${output.coreThesis.trim().length} chars (must be <= 360 chars).`,
    });
  } else if (output.coreThesis.trim().length < 40) {
    issues.push({
      code: 'SUMMARY_TOO_SHORT',
      message: `coreThesis is too brief (${output.coreThesis.trim().length} chars, need >= 40 chars).`,
    });
  }

  if (output.mentalModels.length > 3) {
    issues.push({
      code: 'TOO_MANY_MODELS',
      message: `mentalModels has ${output.mentalModels.length} items (keep strictly 2-3 concise items).`,
    });
  }
  for (const model of output.mentalModels) {
    if (model.summary.trim().length > 240) {
      issues.push({
        code: 'SUMMARY_TOO_LONG',
        message: `mentalModel "${model.title}" summary is ${model.summary.trim().length} chars (must be <= 240 chars).`,
      });
    }
  }

  // 4. Question relevance, depth, grounding, and answer quality
  let conceptualCount = 0;
  let groundedCount = 0;

  for (const check of output.microChecks) {
    if (isTrivialQuestion(check.prompt)) {
      issues.push({
        code: 'TRIVIA_QUESTION',
        message: `Trivial syntax/lookup question rejected: "${check.prompt}"`,
      });
    }
    if (isYesNoQuestion(check.prompt)) {
      issues.push({
        code: 'YES_NO_QUESTION',
        message: `Yes/no question rejected (use why/how/trade-off): "${check.prompt}"`,
      });
    }
    if (hasConceptualDepth(check.prompt)) {
      conceptualCount++;
    }
    if (findQuoteOffset(chapterText, 0, check.sourceQuote) !== null) {
      groundedCount++;
    }
    const ansLen = check.answer.trim().length;
    if (ansLen < 30 || ansLen > 340) {
      issues.push({
        code: 'ANSWER_LENGTH',
        message: `Answer length ${ansLen} chars outside target 30..340 chars for "${check.prompt}"`,
      });
    }
  }

  const minConceptual = Math.max(1, Math.ceil(output.microChecks.length * 0.75));
  if (conceptualCount < minConceptual) {
    issues.push({
      code: 'SHALLOW_QUESTION',
      message: `Only ${conceptualCount}/${output.microChecks.length} questions test causal/trade-off/applied reasoning (need >= ${minConceptual}).`,
    });
  }

  const minGrounded = Math.max(1, Math.ceil(output.microChecks.length * 0.65));
  if (groundedCount < minGrounded) {
    issues.push({
      code: 'UNGROUNDED_QUOTE',
      message: `Only ${groundedCount}/${output.microChecks.length} question sourceQuotes matched CHAPTER_TEXT verbatim.`,
    });
  }

  const penalty = issues.reduce((total, issue) => {
    if (issue.code === 'LOCALE_MISMATCH' || issue.code === 'TRIVIA_QUESTION') return total + 30;
    if (issue.code === 'META_FLUFF' || issue.code === 'UNGROUNDED_QUOTE' || issue.code === 'SHALLOW_QUESTION') return total + 20;
    return total + 10;
  }, 0);

  return {
    passed: issues.length === 0,
    score: Math.max(0, 100 - penalty),
    issues,
  };
}

export function evaluateExplanationQuality(
  output: EvaluatableExplanationOutput,
  locale: SupportedLocale,
): QualityReport {
  const issues: QualityCheckIssue[] = [];
  const sample = `${output.simpleExplanation} ${output.suggestedCard.prompt} ${output.suggestedCard.answer}`;
  const detected = detectLikelyLocale(sample);
  if (detected !== 'unknown' && detected !== locale) {
    issues.push({
      code: 'LOCALE_MISMATCH',
      message: `Explanation appears to be in ${detected}, expected ${locale}.`,
    });
  }
  if (hasMetaFluff(output.simpleExplanation)) {
    issues.push({
      code: 'META_FLUFF',
      message: 'simpleExplanation opens with meta-narration instead of directly explaining the idea.',
    });
  }
  if (output.simpleExplanation.trim().length > 620) {
    issues.push({
      code: 'SUMMARY_TOO_LONG',
      message: `simpleExplanation is ${output.simpleExplanation.trim().length} chars (must be <= 620 chars).`,
    });
  }
  if (isTrivialQuestion(output.suggestedCard.prompt)) {
    issues.push({
      code: 'TRIVIA_QUESTION',
      message: `suggestedCard asks trivia: "${output.suggestedCard.prompt}"`,
    });
  }
  if (isYesNoQuestion(output.suggestedCard.prompt)) {
    issues.push({
      code: 'YES_NO_QUESTION',
      message: `suggestedCard is a yes/no question: "${output.suggestedCard.prompt}"`,
    });
  }
  const ansLen = output.suggestedCard.answer.trim().length;
  if (ansLen < 20 || ansLen > 300) {
    issues.push({
      code: 'ANSWER_LENGTH',
      message: `suggestedCard answer length ${ansLen} outside target 20..300 chars.`,
    });
  }

  const penalty = issues.length * 20;
  return {
    passed: issues.length === 0,
    score: Math.max(0, 100 - penalty),
    issues,
  };
}
