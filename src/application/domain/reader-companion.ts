import type { ReflowBlock } from './book-reflow';
import type { SupportedLocale } from './material';

export type SectionPriority = 'CORE' | 'SUPPORTING' | 'SKIM';
export type MicroCheckKind = 'RECALL' | 'PREDICT' | 'MECHANISM';

export interface BlueprintMentalModel {
  title: string;
  summary: string;
  whyItMatters: string;
}

export interface BlueprintSectionItem {
  heading: string;
  takeaway: string;
  priority: SectionPriority;
  anchorQuote: string;
  anchorOffset: number | null;
}

export interface InlineMicroCheck {
  id: string;
  kind: MicroCheckKind;
  prompt: string;
  answer: string;
  sourceQuote: string;
  anchorOffset: number | null;
  afterBlockIndex: number;
}

export interface ChapterBlueprint {
  materialId: string;
  unitId: string | null;
  unitTitle: string;
  locale: SupportedLocale;
  readingGoal: string | null;
  coreThesis: string;
  mentalModels: BlueprintMentalModel[];
  sectionMap: BlueprintSectionItem[];
  microChecks: InlineMicroCheck[];
  cached: boolean;
}

export interface PassageExplanation {
  simpleExplanation: string;
  analogy: string | null;
  prerequisiteNote: string | null;
  suggestedCard: {
    prompt: string;
    answer: string;
  };
  cached: boolean;
}

function normalizeQuoteText(value: string): string {
  return value
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/([A-Za-zÀ-ÖØ-öø-ÿ])-\s*\n\s*([a-zà-öø-ÿ])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase();
}

export function findQuoteOffset(chapterText: string, baseOffset: number, quote: string): number | null {
  const clean = quote.trim();
  if (!clean) return null;
  const exact = chapterText.indexOf(clean);
  if (exact !== -1) return baseOffset + exact;
  const lowerChapter = chapterText.toLocaleLowerCase();
  const lowerQuote = clean.toLocaleLowerCase();
  const insensitive = lowerChapter.indexOf(lowerQuote);
  if (insensitive !== -1) return baseOffset + insensitive;

  // Normalize whitespace, smart quotes, and PDF hyphenation, anchoring on a strong token (>= 4 chars)
  // so quotes starting with short words ("The", "A", "In", "Go") still anchor reliably.
  const fullNormalized = normalizeQuoteText(clean.replace(/\.{3}|…/g, ' '));
  for (const sliceLen of [52, 28]) {
    const normalizedPrefix = fullNormalized.slice(0, sliceLen).trim();
    if (normalizedPrefix.length < 16) continue;
    const words = normalizedPrefix.split(' ').filter((w) => w.length >= 4);
    const anchorWord = words.sort((a, b) => b.length - a.length)[0];
    if (!anchorWord) continue;
    const anchorOffsetInPrefix = normalizedPrefix.indexOf(anchorWord);
    let searchFrom = 0;
    while (searchFrom < lowerChapter.length) {
      const hit = lowerChapter.indexOf(anchorWord, searchFrom);
      if (hit === -1) break;
      const windowStart = Math.max(0, hit - anchorOffsetInPrefix - 16);
      const windowText = normalizeQuoteText(
        chapterText.slice(windowStart, hit + normalizedPrefix.length + 32),
      );
      if (windowText.includes(normalizedPrefix)) {
        return baseOffset + Math.max(0, hit - anchorOffsetInPrefix);
      }
      searchFrom = hit + anchorWord.length;
    }
  }
  return null;
}

export function locateBlockForOffset(blocks: readonly ReflowBlock[], offset: number | null, fallbackIndex: number): number {
  if (!blocks.length) return 0;
  if (offset !== null) {
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index]!;
      if (offset >= block.startOffset && offset <= block.endOffset) return index;
      if (block.startOffset > offset) return Math.max(0, index - 1);
    }
  }
  return Math.min(blocks.length - 1, Math.max(0, fallbackIndex));
}

export function buildZeroSpoilerWindow(fullContent: string, passageOffset: number, maxChars = 10_000): string {
  const safeEnd = Math.max(0, Math.min(fullContent.length, passageOffset));
  const start = Math.max(0, safeEnd - maxChars);
  return fullContent.slice(start, safeEnd);
}
