export type ReflowBlockKind = 'heading' | 'paragraph' | 'list_item' | 'code' | 'quote';

export interface ReflowBlock {
  id: string;
  kind: ReflowBlockKind;
  level?: number;
  text: string;
  sourceExcerpt: string;
  startOffset: number;
  endOffset: number;
}

export interface ReflowedChapter {
  blocks: ReflowBlock[];
  wordCount: number;
  estimatedMinutes: number;
}

export interface ReflowPage {
  pageNumber: number;
  startOffset: number;
  endOffset: number;
  blocks: ReflowBlock[];
  wordCount: number;
  estimatedMinutes: number;
}

export interface PaginatedReflowResult {
  pages: ReflowPage[];
  totalBookPages: number;
  hasOriginalPages: boolean;
  blocks: ReflowBlock[];
  wordCount: number;
  estimatedMinutes: number;
}

interface LineSpan {
  raw: string;
  trimmed: string;
  start: number;
  end: number;
}

const WORDS_PER_MINUTE = 220;
const MAX_PARAGRAPH_CHARS = 1_100;
const VIRTUAL_PAGE_TARGET_WORDS = 360;

function splitLinesWithOffsets(content: string): LineSpan[] {
  const spans: LineSpan[] = [];
  let cursor = 0;
  while (cursor <= content.length) {
    const newline = content.indexOf('\n', cursor);
    const end = newline === -1 ? content.length : newline;
    const raw = content.slice(cursor, end).replace(/\r$/, '');
    spans.push({ raw, trimmed: raw.trim(), start: cursor, end });
    if (newline === -1) break;
    cursor = newline + 1;
  }
  return spans;
}

function isStandalonePageNumber(line: string): boolean {
  return /^(?:page\s+|p[aá]gina\s+|p\.\s*)?\d{1,4}$/i.test(line) || /^[-–—]\s*\d{1,4}\s*[-–—]$/.test(line);
}

function isMarkdownHeading(line: string): { level: number; text: string } | null {
  const match = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
  if (!match) return null;
  return { level: Math.min(3, match[1]!.length), text: match[2]!.trim() };
}

function isPrintedHeading(line: string, prevBlank: boolean): { level: number; text: string } | null {
  if (!line || line.length > 105) return null;
  if (/^(?:chapter|cap[ií]tulo|part|parte)\s+\d{1,3}\b/i.test(line)) {
    return { level: 1, text: line };
  }
  if (/^(?:section|se[cç][aã]o)\s+\d{1,3}\b/i.test(line)) {
    return { level: 2, text: line };
  }
  if (/^\d{1,2}(?:\.\d{1,2})+\s+[A-ZÀ-ÖØ-Þ]/.test(line) && !/[.;,]$/.test(line)) {
    return { level: 2, text: line };
  }
  if (
    prevBlank &&
    line.length >= 4 &&
    line.length <= 72 &&
    /^[A-ZÀ-ÖØ-Þ0-9\s:–—-]+$/.test(line) &&
    /[A-ZÀ-ÖØ-Þ]{3}/.test(line)
  ) {
    return { level: 2, text: line };
  }
  return null;
}

function isListItem(line: string): string | null {
  const match = line.match(/^(?:[-*•◦▪]|\d{1,3}[.)])\s+(.+)$/);
  return match ? match[1]!.trim() : null;
}

function isCodeLikeLine(raw: string, trimmed: string): boolean {
  if (!trimmed) return false;
  if (/^(?: {4,}|\t)/.test(raw)) return true;
  if (/^(?:func |function |const |let |var |class |interface |type |import |export |package |def |return |if\s*\(|for\s*\(|SELECT |INSERT |UPDATE |CREATE TABLE )/.test(trimmed)) {
    return true;
  }
  return false;
}

function joinWrappedLines(lines: string[]): string {
  let output = '';
  for (const part of lines) {
    if (!output) {
      output = part;
      continue;
    }
    if (/[A-Za-zÀ-ÖØ-öø-ÿ]-$/.test(output) && /^[a-zà-öø-ÿ]/.test(part)) {
      output = `${output.slice(0, -1)}${part}`;
    } else {
      output = `${output} ${part}`;
    }
  }
  return output.replace(/\s+/g, ' ').trim();
}

function shouldBreakParagraph(currentLines: string[], currentLength: number, nextLine: string): boolean {
  if (!currentLines.length) return false;
  const previous = currentLines[currentLines.length - 1]!;
  if (currentLength >= MAX_PARAGRAPH_CHARS && /[.!?:"”)\]]$/.test(previous)) return true;
  if (
    previous.length < 56 &&
    /[.!?]["”']?$/.test(previous) &&
    /^[A-ZÀ-ÖØ-Þ“"‘'(]/.test(nextLine) &&
    currentLines.length >= 2
  ) {
    return true;
  }
  return false;
}

function countWords(blocks: readonly ReflowBlock[]): number {
  return blocks.reduce((total, block) => total + block.text.split(/\s+/).filter(Boolean).length, 0);
}

/**
 * Deterministically transforms raw PDF, EPUB, Markdown, or TXT text
 * into clean reflowable reading blocks while preserving exact UTF-16 source
 * offsets for verbatim card creation and passage grounding.
 */
export function reflowChapterText(chapterText: string, baseOffset = 0, idPrefix = 'b'): ReflowedChapter {
  const normalized = chapterText.replace(/\f/g, '\n');
  const spans = splitLinesWithOffsets(normalized);
  const blocks: ReflowBlock[] = [];
  let blockIndex = 0;

  let paragraphLines: string[] = [];
  let paragraphStart = -1;
  let paragraphEnd = -1;
  let paragraphLength = 0;

  const pushBlock = (kind: ReflowBlockKind, text: string, start: number, end: number, level?: number) => {
    const clean = text.trim();
    if (!clean) return;
    const excerpt = chapterText.slice(start, end);
    if (!excerpt.trim()) return;
    blockIndex++;
    blocks.push({
      id: `${idPrefix}-${blockIndex}`,
      kind,
      ...(level !== undefined ? { level } : {}),
      text: clean,
      sourceExcerpt: excerpt,
      startOffset: baseOffset + start,
      endOffset: baseOffset + end,
    });
  };

  const flushParagraph = () => {
    if (!paragraphLines.length) return;
    const text = joinWrappedLines(paragraphLines);
    pushBlock('paragraph', text, paragraphStart, paragraphEnd);
    paragraphLines = [];
    paragraphStart = -1;
    paragraphEnd = -1;
    paragraphLength = 0;
  };

  let inFence = false;
  let fenceLines: string[] = [];
  let fenceStart = -1;
  let fenceEnd = -1;
  let prevBlank = true;

  for (let index = 0; index < spans.length; index++) {
    const span = spans[index]!;
    const trimmed = span.trimmed;

    if (/^```/.test(trimmed)) {
      if (!inFence) {
        flushParagraph();
        inFence = true;
        fenceLines = [];
        fenceStart = span.start;
        fenceEnd = span.end;
      } else {
        fenceEnd = span.end;
        pushBlock('code', fenceLines.join('\n'), fenceStart, fenceEnd);
        inFence = false;
        fenceLines = [];
      }
      prevBlank = false;
      continue;
    }

    if (inFence) {
      fenceLines.push(span.raw);
      fenceEnd = span.end;
      continue;
    }

    if (!trimmed) {
      flushParagraph();
      prevBlank = true;
      continue;
    }

    if (isStandalonePageNumber(trimmed)) {
      continue;
    }

    const mdHeading = isMarkdownHeading(trimmed);
    if (mdHeading) {
      flushParagraph();
      pushBlock('heading', mdHeading.text, span.start, span.end, mdHeading.level);
      prevBlank = false;
      continue;
    }

    const printedHeading = isPrintedHeading(trimmed, prevBlank);
    if (printedHeading) {
      flushParagraph();
      pushBlock('heading', printedHeading.text, span.start, span.end, printedHeading.level);
      prevBlank = false;
      continue;
    }

    if (trimmed.startsWith('>')) {
      flushParagraph();
      const quoteParts: string[] = [trimmed.replace(/^>\s?/, '')];
      const qStart = span.start;
      let qEnd = span.end;
      while (index + 1 < spans.length && spans[index + 1]!.trimmed.startsWith('>')) {
        index++;
        quoteParts.push(spans[index]!.trimmed.replace(/^>\s?/, ''));
        qEnd = spans[index]!.end;
      }
      pushBlock('quote', joinWrappedLines(quoteParts), qStart, qEnd);
      prevBlank = false;
      continue;
    }

    const listText = isListItem(trimmed);
    if (listText) {
      flushParagraph();
      pushBlock('list_item', listText, span.start, span.end);
      prevBlank = false;
      continue;
    }

    if (isCodeLikeLine(span.raw, trimmed) && paragraphLines.length === 0) {
      const codeLines: string[] = [span.raw];
      const cStart = span.start;
      let cEnd = span.end;
      while (index + 1 < spans.length && isCodeLikeLine(spans[index + 1]!.raw, spans[index + 1]!.trimmed)) {
        index++;
        codeLines.push(spans[index]!.raw);
        cEnd = spans[index]!.end;
      }
      pushBlock('code', codeLines.join('\n'), cStart, cEnd);
      prevBlank = false;
      continue;
    }

    if (shouldBreakParagraph(paragraphLines, paragraphLength, trimmed)) {
      flushParagraph();
    }

    if (paragraphStart === -1) paragraphStart = span.start;
    paragraphEnd = span.end;
    paragraphLines.push(trimmed);
    paragraphLength += trimmed.length + 1;
    prevBlank = false;
  }

  if (inFence && fenceLines.length) {
    pushBlock('code', fenceLines.join('\n'), fenceStart, fenceEnd);
  }
  flushParagraph();

  const words = countWords(blocks);
  return {
    blocks,
    wordCount: words,
    estimatedMinutes: Math.max(1, Math.ceil(words / WORDS_PER_MINUTE)),
  };
}

/**
 * Splits a chapter (or whole book) into real 1-to-1 book pages when the source contains
 * original PDF form-feed page breaks ('\f'), or into clean book-sized pages for EPUB/MD/TXT.
 */
export function paginateChapterText(
  fullContent: string,
  chapterStartOffset: number,
  chapterEndOffset: number,
): PaginatedReflowResult {
  const safeStart = Math.max(0, Math.min(fullContent.length, chapterStartOffset));
  const safeEnd = Math.max(safeStart, Math.min(fullContent.length, chapterEndOffset));

  if (fullContent.includes('\f')) {
    const rawPages = fullContent.split('\f');
    const pages: ReflowPage[] = [];
    const allBlocks: ReflowBlock[] = [];
    let cursor = 0;

    for (let i = 0; i < rawPages.length; i++) {
      const rawPage = rawPages[i]!;
      const pageStart = cursor;
      const pageEnd = cursor + rawPage.length;
      cursor = pageEnd + 1; // +1 for '\f'

      // Include every original PDF page that overlaps this chapter slice.
      const overlaps =
        (pageEnd >= safeStart && pageStart < safeEnd) ||
        (safeStart === safeEnd && pageStart === safeStart);
      if (!overlaps) continue;

      const reflowed = reflowChapterText(rawPage, pageStart, `p${i + 1}-b`);
      pages.push({
        pageNumber: i + 1,
        startOffset: pageStart,
        endOffset: pageEnd,
        blocks: reflowed.blocks,
        wordCount: reflowed.wordCount,
        estimatedMinutes: reflowed.estimatedMinutes,
      });
      allBlocks.push(...reflowed.blocks);
    }

    const totalWords = countWords(allBlocks);
    return {
      pages,
      totalBookPages: rawPages.length,
      hasOriginalPages: true,
      blocks: allBlocks,
      wordCount: totalWords,
      estimatedMinutes: Math.max(1, Math.ceil(totalWords / WORDS_PER_MINUTE)),
    };
  }

  // Non-PDF sources (EPUB, Markdown, TXT): paginate cleanly at paragraph/heading boundaries.
  const chapterSlice = fullContent.slice(safeStart, safeEnd);
  const reflowed = reflowChapterText(chapterSlice, safeStart, 'b');
  const pages: ReflowPage[] = [];
  let bucket: ReflowBlock[] = [];
  let bucketWords = 0;

  const flushPage = () => {
    if (!bucket.length) return;
    const pageNumber = pages.length + 1;
    pages.push({
      pageNumber,
      startOffset: bucket[0]!.startOffset,
      endOffset: bucket[bucket.length - 1]!.endOffset,
      blocks: bucket,
      wordCount: bucketWords,
      estimatedMinutes: Math.max(1, Math.ceil(bucketWords / WORDS_PER_MINUTE)),
    });
    bucket = [];
    bucketWords = 0;
  };

  for (const block of reflowed.blocks) {
    const words = block.text.split(/\s+/).filter(Boolean).length;
    if (
      bucket.length > 0 &&
      (bucketWords + words > VIRTUAL_PAGE_TARGET_WORDS ||
        (block.kind === 'heading' && (block.level ?? 2) <= 2 && bucketWords >= 160))
    ) {
      flushPage();
    }
    bucket.push(block);
    bucketWords += words;
  }
  flushPage();

  if (!pages.length) {
    pages.push({
      pageNumber: 1,
      startOffset: safeStart,
      endOffset: safeEnd,
      blocks: [],
      wordCount: 0,
      estimatedMinutes: 1,
    });
  }

  return {
    pages,
    totalBookPages: pages.length,
    hasOriginalPages: false,
    blocks: reflowed.blocks,
    wordCount: reflowed.wordCount,
    estimatedMinutes: reflowed.estimatedMinutes,
  };
}
