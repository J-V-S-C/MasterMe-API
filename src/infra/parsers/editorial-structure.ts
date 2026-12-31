import { fromMarkdown } from 'mdast-util-from-markdown';
import { MIN_RELIABLE_BOOK_OUTLINE_UNITS } from '../../application/study-limits';

export type SourceType = 'TEXT' | 'TXT' | 'MARKDOWN' | 'PDF' | 'EPUB';
export interface EditorialUnit {
  order: number;
  title: string | null;
  level: number;
  startOffset: number;
  endOffset: number;
  provenance: 'HEADING' | 'PDF_OUTLINE' | 'UNSTRUCTURED' | 'STUDENT';
  pageNumber?: number;
}

const CONTENTS_SCAN_CHARS = 20_000;
const SAME_HEADING_OFFSET_TOLERANCE = 150;
const FRONT_MATTER_TITLE_PATTERN =
  /^(?:cover|contents|table of contents|brief contents|sum[aá]rio|[ií]ndice|foreword|pref[aá]cio|preface|acknowledgments|agradecimentos|about the author|sobre o autor|guide to (?:this book|readers)|guia do leitor|how to use this book)/i;
const INDEX_SECTION_PATTERN = /^(?:index|[ií]ndice remissivo)$/i;

/** Decodes single- or double-encoded HTML entities in Poppler PDF outline titles and removes duplicate tail repeats. */
function cleanOutlineTitle(raw: string): string {
  const decodeOnce = (text: string) =>
    text
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&apos;/gi, "'");
  let cleaned = decodeOnce(decodeOnce(raw)).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  // Clean occasional Poppler bookmark duplication like "Topic 1. It’s Your LifeIt’s Your Life"
  const prefixMatch = cleaned.match(/^((?:topic|chapter|cap[ií]tulo|\d+)[.\s:-]+\s*)(.+)$/i);
  if (prefixMatch) {
    const rest = prefixMatch[2]!;
    if (rest.length >= 8 && rest.length % 2 === 0) {
      const half = rest.slice(0, rest.length / 2);
      if (half.toLocaleLowerCase() === rest.slice(rest.length / 2).toLocaleLowerCase()) {
        cleaned = `${prefixMatch[1]}${half}`.trim();
      }
    }
  }
  return cleaned;
}

/** Rejects prose sentences like "Chapter 1 is a tutorial..." or "Capítulo 2 descreve..." */
function isProseChapterMention(tail: string): boolean {
  const clean = tail.trim();
  if (!clean) return true;
  if (/^[a-zà-öø-ÿ]/.test(clean)) return true;
  if (/[,;]$/.test(clean)) return true;
  if (clean.length > 45 && /\.$/.test(clean)) return true;
  return false;
}

/** Detects Table of Contents / Sumário pages so chapter detection never anchors to the TOC. */
function isTocPage(pageText: string): boolean {
  const lines = pageText
    .split('\n')
    .map((line) => line.trim().replace(/^#{1,6}\s+/, ''))
    .filter(Boolean);
  if (lines.length === 0) return false;
  const hasTocHeader = lines
    .slice(0, 6)
    .some((line) => /^(?:contents|table of contents|brief contents|sum[aá]rio|[ií]ndice)$/i.test(line.replace(/\s+/g, '')));
  let tocLikeLines = 0;
  let chapterListLines = 0;
  for (const line of lines) {
    if (/\.{2,}\s*\d{1,4}$/.test(line)) tocLikeLines++;
    else if (/^(?:chapter|cap[ií]tulo|\d{1,2}(?:\.\d{1,2})?[.:]?)\s+.+\s+\d{1,4}$/i.test(line)) tocLikeLines++;
    if (/^(?:chapter|cap[ií]tulo)\s+\d{1,3}(?:(?:[.:]\s*|\s+)\S.*)?$/i.test(line)) chapterListLines++;
  }
  if (chapterListLines >= 2 || (hasTocHeader && chapterListLines >= 1)) return true;
  return hasTocHeader ? tocLikeLines >= 2 || lines.length >= 4 : tocLikeLines >= 4;
}

/**
 * Parses top-level chapter entries from the Table of Contents (Sumário) and resolves
 * each entry to its REAL body page in the PDF (accounting for front-matter page offset),
 * never anchoring to the TOC pages themselves.
 */
function deriveTocMappedChapters(
  pageTexts: string[],
  pageStarts: number[],
  tocSourcePages?: string[],
): Array<{ title: string; level: number; startOffset: number; pageNumber: number }> {
  const tocPages = tocSourcePages && tocSourcePages.length ? tocSourcePages : pageTexts;
  const scanLimit = Math.min(25, tocPages.length);
  const tocPageIndices: number[] = [];
  for (let i = 0; i < scanLimit; i++) {
    if (isTocPage(tocPages[i]!)) tocPageIndices.push(i);
  }
  if (!tocPageIndices.length) return [];

  const lastTocPage = tocPageIndices[tocPageIndices.length - 1]!;
  const entries: Array<{ chapter: number; title: string; fullTitle: string; printedPage: number }> = [];

  for (const pageIdx of tocPageIndices) {
    for (const rawLine of tocPages[pageIdx]!.split('\n')) {
      const line = rawLine.trim().replace(/^#{1,6}\s+/, '').trim();
      // Match top-level chapters only (skip 1.1, 2.3 subsections)
      const match = line.match(
        /^(?:(?:chapter|cap[ií]tulo)\s+)?(\d{1,3})(?:[.:]\s+|\s+)(?!\d+\.)(.+?)(?:\s*\.{2,}\s*|\s+)(\d{1,4})$/i,
      );
      if (!match) continue;
      const chapter = Number(match[1]);
      const title = match[2]!.trim().replace(/\.+$/, '').trim();
      const printedPage = Number(match[3]);
      if (!title || title.length > 100 || printedPage <= 0 || printedPage > pageTexts.length) continue;
      const prev = entries[entries.length - 1];
      if (prev && (chapter <= prev.chapter || printedPage < prev.printedPage)) continue;
      entries.push({
        chapter,
        title,
        fullTitle: `${chapter}. ${title}`,
        printedPage,
      });
    }
  }

  const normalize = (value: string) =>
    value
      .toLocaleLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '');

  const hasHeadingLine = (pageText: string, needle: string): boolean => {
    if (isTocPage(pageText)) return false;
    const lines = pageText
      .split('\n')
      .map((l) => l.trim().replace(/^#{1,6}\s+/, ''))
      .filter(Boolean);
    if (!lines.length) return false;
    // Skip front-matter pages like Preface / Foreword when resolving chapter body starts
    if (FRONT_MATTER_TITLE_PATTERN.test(lines[0]!)) return false;
    return lines.slice(0, 12).some((line) => {
      if (line.length > 110) return false;
      const normLine = normalize(line);
      return normLine === needle || (normLine.includes(needle) && normLine.length <= needle.length + 14);
    });
  };

  // Fallback for TOCs without printed page numbers (e.g., Clean Architecture, Early Access PDFs):
  // parse "Chapter N: Title" or "Chapter N\nTitle" and resolve each title sequentially in the body.
  if (entries.length < 2) {
    const unnumbered: Array<{ chapter: number; title: string; fullTitle: string }> = [];
    for (const pageIdx of tocPageIndices) {
      const lines = tocPages[pageIdx]!
        .split('\n')
        .map((l) => l.trim().replace(/^#{1,6}\s+/, '').trim())
        .filter(Boolean);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const inline = line.match(/^(?:chapter|cap[ií]tulo)\s+(\d{1,3})(?:[.:]\s*|\s+)(.+)$/i);
        const bare = !inline ? line.match(/^(?:chapter|cap[ií]tulo)\s+(\d{1,3})[.:]?$/i) : null;
        const chapter = inline ? Number(inline[1]) : bare ? Number(bare[1]) : 0;
        const rawTitle = inline ? inline[2]! : bare && lines[i + 1] ? lines[i + 1]! : '';
        const title = rawTitle.trim().replace(/\.+$/, '').trim();
        if (!chapter || !title || title.length > 100 || /^(?:chapter|cap[ií]tulo|part)\b/i.test(title)) continue;
        const prev = unnumbered[unnumbered.length - 1];
        if (prev && chapter <= prev.chapter) continue;
        unnumbered.push({ chapter, title, fullTitle: `Chapter ${chapter}. ${title}` });
      }
    }
    if (unnumbered.length < 2) return [];
    const resolvedUnnumbered: Array<{ title: string; level: number; startOffset: number; pageNumber: number }> = [];
    let cursorPage = lastTocPage + 1;
    for (const entry of unnumbered) {
      const needle = normalize(entry.title);
      if (needle.length < 4) continue;
      for (let p = cursorPage; p < pageTexts.length; p++) {
        if (hasHeadingLine(pageTexts[p]!, needle)) {
          let lineOff = 0;
          let startOffset = pageStarts[p]!;
          for (const line of pageTexts[p]!.split('\n')) {
            if (normalize(line).includes(needle)) {
              startOffset = pageStarts[p]! + lineOff + Math.max(0, line.indexOf(line.trim()));
              break;
            }
            lineOff += line.length + 1;
          }
          resolvedUnnumbered.push({
            title: entry.fullTitle,
            level: 1,
            startOffset,
            pageNumber: p + 1,
          });
          cursorPage = p + 1;
          break;
        }
      }
    }
    return resolvedUnnumbered.length >= 2 ? resolvedUnnumbered : [];
  }

  // Estimate front-matter page delta by locating the first chapters after lastTocPage
  const deltaVotes = new Map<number, number>();
  for (const entry of entries.slice(0, 4)) {
    const needle = normalize(entry.title);
    if (needle.length < 4) continue;
    for (let p = lastTocPage + 1; p < pageTexts.length; p++) {
      if (hasHeadingLine(pageTexts[p]!, needle)) {
        const delta = p + 1 - entry.printedPage;
        if (delta >= 0 && delta <= 60) {
          deltaVotes.set(delta, (deltaVotes.get(delta) ?? 0) + 1);
          break;
        }
      }
    }
  }

  let bestDelta: number | null = null;
  let bestVotes = 0;
  for (const [delta, votes] of deltaVotes) {
    if (votes > bestVotes) {
      bestVotes = votes;
      bestDelta = delta;
    }
  }
  if (bestDelta === null) return [];

  const resolved: Array<{ title: string; level: number; startOffset: number; pageNumber: number }> = [];
  for (const entry of entries) {
    const estimatedIdx = entry.printedPage - 1 + bestDelta;
    if (estimatedIdx <= lastTocPage || estimatedIdx >= pageTexts.length) continue;
    const needle = normalize(entry.title);
    let chosenIdx = estimatedIdx;
    for (let offset = 0; offset <= 2; offset++) {
      const candidates = offset === 0 ? [estimatedIdx] : [estimatedIdx + offset, estimatedIdx - offset];
      const hit = candidates.find(
        (idx) => idx > lastTocPage && idx < pageTexts.length && hasHeadingLine(pageTexts[idx]!, needle),
      );
      if (hit !== undefined) {
        chosenIdx = hit;
        break;
      }
    }
    const startOffset = (() => {
      let lineOff = 0;
      for (const line of pageTexts[chosenIdx]!.split('\n')) {
        if (normalize(line).includes(needle)) {
          return pageStarts[chosenIdx]! + lineOff + Math.max(0, line.indexOf(line.trim()));
        }
        lineOff += line.length + 1;
      }
      return pageStarts[chosenIdx]!;
    })();
    if (!resolved.length || startOffset > resolved[resolved.length - 1]!.startOffset) {
      resolved.push({
        title: entry.fullTitle,
        level: 1,
        startOffset,
        pageNumber: chosenIdx + 1,
      });
    }
  }

  return resolved.length >= 2 ? resolved : [];
}

function printedChapterHeadings(
  pageTexts: string[],
  pageStarts: number[],
): Array<{
  title: string;
  level: number;
  startOffset: number;
  pageNumber: number;
}> {
  const headings: Array<{
    title: string;
    level: number;
    startOffset: number;
    pageNumber: number;
  }> = [];
  let lastChapter = 0;
  for (const [pageIndex, page] of pageTexts.entries()) {
    const lines = page.split('\n');
    const candidates: Array<{
      chapter: number;
      title: string;
      lineOffset: number;
    }> = [];
    let lineOffset = 0;
    for (const [index, line] of lines.entries()) {
      const stripped = line.trim().replace(/^#{1,6}\s+/, '');
      const match = stripped
        .match(/^(?:chapter|cap[ií]tulo)\s+(\d{1,3})(?:[.:\s-]+)(.+)$/i);
      if (
        match &&
        !/\.{2,}|\s\d{1,4}$/.test(match[2]!) &&
        !isProseChapterMention(match[2]!) &&
        match[2]!.length <= 110
      ) {
        candidates.push({
          chapter: Number(match[1]),
          title: stripped,
          lineOffset: lineOffset + line.indexOf(line.trim()),
        });
      } else if (
        /^(?:chapter|cap[ií]tulo)\s+\d{1,3}[.:]?$/i.test(stripped) &&
        lines[index + 1]?.trim()
      ) {
        const chapter = Number(stripped.match(/\d{1,3}/)![0]);
        const nextClean = lines[index + 1]!.trim().replace(/^#{1,6}\s+/, '');
        candidates.push({
          chapter,
          title: `${stripped} ${nextClean}`,
          lineOffset: lineOffset + line.indexOf(line.trim()),
        });
      }
      lineOffset += line.length + 1;
    }
    // A contents page normally lists several chapters; it is a guide, not the chapter body.
    if (candidates.length !== 1 || isTocPage(page)) continue;
    const candidate = candidates[0]!;
    if (candidate.chapter <= lastChapter) continue;
    headings.push({
      title: candidate.title,
      level: 1,
      startOffset: pageStarts[pageIndex]! + candidate.lineOffset,
      pageNumber: pageIndex + 1,
    });
    lastChapter = candidate.chapter;
  }
  return headings;
}

/** Recover chapter boundaries from stored PDF text when an older upload has no saved outline. */
export function derivePrintedChapterUnits(content: string): EditorialUnit[] {
  const tocRanges: Array<{ start: number; end: number }> = [];
  if (content.includes('\f')) {
    let offset = 0;
    for (const page of content.split('\f')) {
      const end = offset + page.length;
      if (isTocPage(page)) tocRanges.push({ start: offset, end });
      offset = end + 1;
    }
  }
  const inTocPage = (pos: number) => tocRanges.some((r) => pos >= r.start && pos <= r.end);

  const candidates = Array.from(
    content.matchAll(
      /^[ \t]*(?:#{1,6}[ \t]+)?((?:Chapter|Cap[ií]tulo)[ \t]+(\d{1,3})(?:[.: \t-]+([^\n]+)|[ \t]*\n[ \t]*(?:#{1,6}[ \t]+)?([^\n]+)))/gim,
    ),
  ).flatMap((match) => {
    const title = match[1]!.trim();
    const tail = (match[3] ?? match[4] ?? '').trim();
    const startOffset = match.index + match[0].indexOf(match[1]!);
    if (
      inTocPage(startOffset) ||
      !tail ||
      tail.length > 110 ||
      /\.{2,}|\s\d{1,4}$|[;{}_*<>]/.test(tail) ||
      isProseChapterMention(tail) ||
      /^ptg$/i.test(tail)
    )
      return [];
    return [
      {
        chapter: Number(match[2]),
        title,
        topic: tail,
        startOffset,
      },
    ];
  });
  // When a contents list exists, require a printed chapter to agree with it.
  // Code samples can contain plausible "Chapter N" lines with unrelated titles.
  const listed = candidates.filter((candidate) => {
    const words = candidate.topic
      .trim()
      .split(/\s+/)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('\\s+');
    return new RegExp(
      `\\b${candidate.chapter}\\s*[.:-]?\\s*${words}\\b`,
      'i',
    ).test(
      content.slice(0, Math.min(candidate.startOffset, CONTENTS_SCAN_CHARS)),
    );
  });
  const bodyHeadings = listed.length >= 2 ? listed : candidates;
  const minChapterGap = content.length > 20_000 ? 1_800 : 0;
  const runs: (typeof candidates)[] = [];
  for (const candidate of bodyHeadings) {
    const run = runs.at(-1);
    if (!run || candidate.chapter <= run.at(-1)!.chapter) {
      runs.push([candidate]);
    } else if (
      candidate.chapter > run.at(-1)!.chapter &&
      candidate.startOffset - run.at(-1)!.startOffset >= minChapterGap
    ) {
      run.push(candidate);
    }
  }
  const best = runs
    .filter((run) => run.length >= 2)
    .sort(
      (left, right) =>
        right.at(-1)!.startOffset -
        right[0]!.startOffset -
        (left.at(-1)!.startOffset - left[0]!.startOffset),
    )[0];
  if (!best) return [];
  return best.map((heading, index) => ({
    order: index,
    title: heading.title,
    level: 1,
    startOffset: heading.startOffset,
    endOffset: best[index + 1]?.startOffset ?? content.length,
    provenance: 'HEADING',
  }));
}

/** PDF bookmarks are trusted as titles only when the title is found on its own line in extracted page text. */
export function derivePdfOutlineUnits(
  pageTexts: string[],
  outline: Array<{ title: string; level: number; pageNumber?: number }>,
  tocSourcePages?: string[],
): EditorialUnit[] {
  const content = pageTexts.join('\n');
  const pageStarts: number[] = [];
  let offset = 0;
  for (const page of pageTexts) {
    pageStarts.push(offset);
    offset += page.length + 1;
  }
  const headings: Array<{
    title: string;
    level: number;
    startOffset: number;
    pageNumber: number;
  }> = [];
  let minimumPage = 0;
  let insideBackMatterIndex = false;
  let indexLevel = 99;
  const normalizeText = (value: string) =>
    value
      .toLocaleLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

  for (const item of outline.slice(0, 300)) {
    const title = cleanOutlineTitle(item.title);
    if (!title || item.level < 1 || item.level > 6) continue;
    if (INDEX_SECTION_PATTERN.test(title)) {
      insideBackMatterIndex = true;
      indexLevel = item.level;
    } else if (item.level <= indexLevel) {
      insideBackMatterIndex = false;
      indexLevel = 99;
    }
    // Skip single-letter alphabetical Index sub-entries (A, B, C, ..., Z)
    if (insideBackMatterIndex && item.level > indexLevel && /^[A-Z]$/i.test(title)) {
      continue;
    }
    let found = false;
    const fromPage = item.pageNumber ? Math.max(0, item.pageNumber - 1) : minimumPage;
    const throughPage = item.pageNumber
      ? Math.min(item.pageNumber, pageTexts.length)
      : pageTexts.length;
    for (
      let pageIndex = fromPage;
      pageIndex < throughPage && !found;
      pageIndex++
    ) {
      if (!pageTexts[pageIndex]) continue;
      // When the bookmark lacks a page number, skip TOC/Sumário pages so chapters anchor to body text.
      if (!item.pageNumber && isTocPage(pageTexts[pageIndex]!)) continue;
      const numbered = title.match(/^(?:(?:chapter|cap[ií]tulo)\s+)?(\d{1,3})(?:[.:]?\s+)(.+)$/i);
      const pageText = pageTexts[pageIndex]!;
      if (numbered && item.pageNumber) {
        const normalizedPage = normalizeText(pageText);
        const normalizedTitle = normalizeText(numbered[2]!);
        const marker = new RegExp(`(?:chapter|cap[ií]tulo)?\\s*${numbered[1]}\\b`, 'i').exec(
          pageText,
        );
        if (marker && normalizedTitle.length >= 3 && normalizedPage.includes(normalizedTitle)) {
          const startOffset = pageStarts[pageIndex]! + marker.index;
          if (!headings.length || startOffset > headings.at(-1)!.startOffset) {
            headings.push({
              title,
              level: item.level,
              startOffset,
              pageNumber: pageIndex + 1,
            });
            minimumPage = pageIndex;
            found = true;
            continue;
          }
        }
      }
      let lineOffset = 0;
      for (const line of pageTexts[pageIndex]!.split('\n')) {
        const cleanLine = line.trim().replace(/^#{1,6}\s+/, '');
        if (cleanLine.toLocaleLowerCase() === title.toLocaleLowerCase()) {
          const startOffset =
            pageStarts[pageIndex]! + lineOffset + line.indexOf(line.trim());
          if (
            !headings.length ||
            startOffset > headings[headings.length - 1]!.startOffset
          ) {
            headings.push({
              title,
              level: item.level,
              startOffset,
              pageNumber: pageIndex + 1,
            });
            minimumPage = pageIndex;
            found = true;
          }
          break;
        }
        lineOffset += line.length + 1;
      }
    }
    // Trust explicit PDF bookmark pageNumber even when the heading wraps across two lines
    // (e.g., "Chapter 10\nAggregates" for bookmark "Chapter 10: Aggregates").
    if (!found && item.pageNumber && item.pageNumber >= 1 && item.pageNumber <= pageTexts.length) {
      const targetIdx = item.pageNumber - 1;
      const targetText = pageTexts[targetIdx] ?? '';
      if (targetText.trim()) {
        const startOffset = pageStarts[targetIdx]!;
        if (!headings.length || startOffset > headings[headings.length - 1]!.startOffset) {
          headings.push({
            title,
            level: item.level,
            startOffset,
            pageNumber: targetIdx + 1,
          });
          minimumPage = targetIdx;
        }
      }
    }
  }
  const lastFrontMatterOffset = headings
    .filter((heading) => FRONT_MATTER_TITLE_PATTERN.test(heading.title))
    .reduce((max, heading) => Math.max(max, heading.startOffset), 0);
  const flatBookmarks =
    headings.length >= 2 &&
    new Set(headings.map((heading) => heading.level)).size === 1;
  const hasExplicitBookmarkPages = outline.some((item) => Boolean(item.pageNumber));
  const tocMapped =
    headings.length < MIN_RELIABLE_BOOK_OUTLINE_UNITS
      ? deriveTocMappedChapters(pageTexts, pageStarts, tocSourcePages)
      : [];
  const recovered =
    tocMapped.length >= 2
      ? []
      : headings.length < 2 ||
          (!hasExplicitBookmarkPages && flatBookmarks && headings.length < MIN_RELIABLE_BOOK_OUTLINE_UNITS)
        ? derivePrintedChapterUnits(content)
        : [];
  const printed =
    tocMapped.length >= 2
      ? tocMapped
      : recovered.length >= 2
        ? recovered.map((unit) => ({
            title: unit.title!,
            level: unit.level,
            startOffset: unit.startOffset,
            pageNumber:
              pageStarts.findLastIndex((start) => start <= unit.startOffset) + 1,
          }))
        : printedChapterHeadings(pageTexts, pageStarts);
  const reliable =
    tocMapped.length >= 2
      ? tocMapped
      : recovered.length >= 2
        ? printed
        : headings.length >= MIN_RELIABLE_BOOK_OUTLINE_UNITS
        ? hasExplicitBookmarkPages
          ? headings
          : [
            ...headings,
            ...derivePrintedChapterUnits(content)
              .filter(
                (unit) =>
                  unit.startOffset > lastFrontMatterOffset &&
                  (content.length <= 20_000 || unit.endOffset - unit.startOffset >= 3_000) &&
                  !headings.some(
                    (heading) =>
                      Math.abs(heading.startOffset - unit.startOffset) <
                      SAME_HEADING_OFFSET_TOLERANCE,
                  ),
              )
              .map((unit) => ({
                title: unit.title!,
                level: 1,
                startOffset: unit.startOffset,
                pageNumber:
                  pageStarts.findLastIndex(
                    (start) => start <= unit.startOffset,
                  ) + 1,
              })),
          ].sort((left, right) => left.startOffset - right.startOffset)
        : headings.length
          ? headings
          : printed;
  if (!reliable.length)
    return [
      {
        order: 0,
        title: null,
        level: 0,
        startOffset: 0,
        endOffset: content.length,
        provenance: 'UNSTRUCTURED',
      },
    ];
  const preface: EditorialUnit[] =
    reliable[0]!.startOffset > 0
      ? [
          {
            order: 0,
            title: null,
            level: 0,
            startOffset: 0,
            endOffset: reliable[0]!.startOffset,
            provenance: 'UNSTRUCTURED',
          },
        ]
      : [];
  return [
    ...preface,
    ...reliable.map((heading, index) => ({
      ...heading,
      order: index + preface.length,
      endOffset: reliable[index + 1]?.startOffset ?? content.length,
      provenance:
        recovered.length >= 2
          ? ('HEADING' as const)
          : headings.length
            ? ('PDF_OUTLINE' as const)
            : ('HEADING' as const),
    })),
  ];
}

/** Preserve author headings only when the source format actually marks them as headings. */
export function deriveEditorialUnits(
  content: string,
  sourceType: SourceType,
): EditorialUnit[] {
  if (sourceType === 'TEXT' || sourceType === 'TXT') {
    const chapters = derivePrintedChapterUnits(content);
    if (chapters.length >= 2) {
      const preface: EditorialUnit[] =
        chapters[0]!.startOffset > 0
          ? [
              {
                order: 0,
                title: null,
                level: 0,
                startOffset: 0,
                endOffset: chapters[0]!.startOffset,
                provenance: 'UNSTRUCTURED',
              },
            ]
          : [];
      return [
        ...preface,
        ...chapters.map((chapter, index) => ({
          ...chapter,
          order: index + preface.length,
        })),
      ];
    }
  }
  if (sourceType !== 'MARKDOWN')
    return [
      {
        order: 0,
        title: null,
        level: 0,
        startOffset: 0,
        endOffset: content.length,
        provenance: 'UNSTRUCTURED',
      },
    ];
  const tree = fromMarkdown(content);
  const headings = tree.children.flatMap((node) => {
    if (node.type !== 'heading' || node.position?.start.offset === undefined)
      return [];
    const title = content
      .slice(node.position.start.offset, node.position.end.offset)
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/\s+#+\s*$/, '')
      .trim();
    return title
      ? [{ title, level: node.depth, startOffset: node.position.start.offset }]
      : [];
  });
  if (!headings.length)
    return [
      {
        order: 0,
        title: null,
        level: 0,
        startOffset: 0,
        endOffset: content.length,
        provenance: 'UNSTRUCTURED',
      },
    ];
  const preface: EditorialUnit[] =
    headings[0]!.startOffset > 0
      ? [
          {
            order: 0,
            title: null,
            level: 0,
            startOffset: 0,
            endOffset: headings[0]!.startOffset,
            provenance: 'UNSTRUCTURED',
          },
        ]
      : [];
  return [
    ...preface,
    ...headings.map((heading, index) => ({
      order: index + preface.length,
      title: heading.title,
      level: heading.level,
      startOffset: heading.startOffset,
      endOffset: headings[index + 1]?.startOffset ?? content.length,
      provenance: 'HEADING' as const,
    })),
  ];
}
