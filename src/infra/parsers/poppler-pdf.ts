import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SaxesParser } from 'saxes';
import { AppError } from '../../application/errors';
import { derivePdfOutlineUnits, type EditorialUnit } from './editorial-structure';

const execFileAsync = promisify(execFile);
const PDF_PARSE_TIMEOUT_MS = 60_000;
const MAX_XML_BYTES = 32 * 1024 * 1024;
const MAX_PROCESS_ADDRESS_SPACE_BYTES = 192 * 1024 * 1024;
export const MAX_PDF_PAGES = 800;

interface FontSpec {
  id: string;
  size: number;
  family: string;
  isMono: boolean;
}

interface RawTextItem {
  top: number;
  left: number;
  width: number;
  height: number;
  fontId: string;
  text: string;
  bold: boolean;
}

interface RawPage {
  number: number;
  height: number;
  items: RawTextItem[];
}

interface VisualRow {
  top: number;
  left: number;
  height: number;
  fontSize: number;
  isMono: boolean;
  isBold: boolean;
  text: string;
}

const MONO_FONT_PATTERN = /courier|mono|consola|menlo|inconsolata|fira\s*code|source\s*code|fixed|typewriter|cmtt|txtt/i;

function normalizeMarginKey(text: string): string {
  return text
    .trim()
    .replace(/\b\d+\b/g, '#')
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase();
}

function isBarePageMarker(text: string): boolean {
  const trimmed = text.trim();
  return (
    /^(?:page\s+|p[aá]gina\s+|p\.\s*)?\d{1,4}$/i.test(trimmed) ||
    /^[-–—]\s*\d{1,4}\s*[-–—]$/.test(trimmed) ||
    /^[ivxlcdm]{1,7}$/i.test(trimmed)
  );
}

function groupPageRows(items: RawTextItem[], fonts: Map<string, FontSpec>): VisualRow[] {
  const valid = items
    .map((item) => ({
      ...item,
      text: item.text.replace(/\bptg\d{5,}\b/gi, '').replace(/\s+/g, ' '),
    }))
    .filter((item) => item.text.trim().length > 0);
  if (!valid.length) return [];

  const centerY = (item: RawTextItem) => item.top + (item.height || 12) / 2;
  valid.sort((a, b) => {
    const tol = Math.max(4, Math.min(a.height || 12, b.height || 12) * 0.55);
    return Math.abs(centerY(a) - centerY(b)) <= tol ? a.left - b.left : a.top - b.top;
  });

  const clusters: RawTextItem[][] = [];
  for (const item of valid) {
    const last = clusters[clusters.length - 1];
    if (last) {
      const anchor = last[0]!;
      const tol = Math.max(4, Math.min(anchor.height || 12, item.height || 12) * 0.55);
      if (Math.abs(centerY(anchor) - centerY(item)) <= tol) {
        last.push(item);
        continue;
      }
    }
    clusters.push([item]);
  }

  return clusters.map((cluster) => {
    cluster.sort((a, b) => a.left - b.left);
    let combined = '';
    let maxSize = 0;
    let totalChars = 0;
    let boldChars = 0;
    let monoChars = 0;
    let maxHeight = 0;

    for (let i = 0; i < cluster.length; i++) {
      const span = cluster[i]!;
      const font = fonts.get(span.fontId);
      const size = font?.size || span.height || 12;
      const piece = span.text.trim();
      if (!piece) continue;
      if (combined) {
        const prev = cluster[i - 1]!;
        const gap = span.left - (prev.left + prev.width);
        const needsSpace = gap > Math.max(1.5, size * 0.22) && !combined.endsWith(' ') && !/^[,.;:!?)\]}]/.test(piece);
        combined += needsSpace ? ` ${piece}` : piece;
      } else {
        combined = piece;
      }
      const len = piece.length;
      totalChars += len;
      if (span.bold) boldChars += len;
      if (font?.isMono) monoChars += len;
      if (size > maxSize) maxSize = size;
      if (span.height > maxHeight) maxHeight = span.height;
    }

    return {
      top: cluster[0]!.top,
      left: cluster[0]!.left,
      height: maxHeight || maxSize || 12,
      fontSize: maxSize || 12,
      isMono: totalChars > 0 && monoChars / totalChars >= 0.7,
      isBold: totalChars > 0 && boldChars / totalChars >= 0.75,
      text: combined.trim(),
    };
  }).filter((row) => row.text.length > 0);
}

function detectBodyFontSize(allPageRows: VisualRow[][]): number {
  const counts = new Map<number, number>();
  for (const rows of allPageRows) {
    for (const row of rows) {
      if (row.isMono) continue;
      const bucket = Math.round(row.fontSize);
      counts.set(bucket, (counts.get(bucket) ?? 0) + row.text.length);
    }
  }
  let bestSize = 12;
  let bestCount = -1;
  for (const [size, count] of counts) {
    if (count > bestCount) {
      bestCount = count;
      bestSize = size;
    }
  }
  return bestSize;
}

function detectRepeatingMargins(pages: RawPage[], allPageRows: VisualRow[][]): Set<string> {
  if (pages.length < 3) return new Set();
  const marginCounts = new Map<string, number>();
  for (let i = 0; i < pages.length; i++) {
    const pageHeight = pages[i]!.height || 1000;
    const seenOnPage = new Set<string>();
    for (const row of allPageRows[i]!) {
      const inTopMargin = row.top <= pageHeight * 0.095;
      const inBottomMargin = row.top >= pageHeight * 0.905;
      if (!inTopMargin && !inBottomMargin) continue;
      if (row.text.length > 100) continue;
      const key = normalizeMarginKey(row.text);
      if (!key || seenOnPage.has(key)) continue;
      seenOnPage.add(key);
      marginCounts.set(key, (marginCounts.get(key) ?? 0) + 1);
    }
  }
  const repeating = new Set<string>();
  for (const [key, count] of marginCounts) {
    if (count >= 2) repeating.add(key);
  }
  return repeating;
}

function formatPageRows(
  page: RawPage,
  rows: VisualRow[],
  bodySize: number,
  repeatingMargins: Set<string>,
): string {
  const pageHeight = page.height || 1000;
  const filtered = rows.filter((row) => {
    const inMargin = row.top <= pageHeight * 0.095 || row.top >= pageHeight * 0.905;
    if (!inMargin) return true;
    if (isBarePageMarker(row.text)) return false;
    if (repeatingMargins.has(normalizeMarginKey(row.text))) return false;
    return true;
  });

  if (!filtered.length) return '';

  const output: string[] = [];
  let inCodeBlock = false;

  for (let i = 0; i < filtered.length; i++) {
    const row = filtered[i]!;
    const prev = i > 0 ? filtered[i - 1]! : null;
    const verticalGap = prev ? row.top - (prev.top + prev.height) : 0;
    const paragraphBreak = prev !== null && verticalGap > Math.max(prev.height, row.height) * 0.65;

    if (row.isMono) {
      if (!inCodeBlock) {
        if (output.length) output.push('');
        output.push('```');
        inCodeBlock = true;
      }
      output.push(row.text);
      continue;
    }

    if (inCodeBlock) {
      output.push('```');
      output.push('');
      inCodeBlock = false;
    }

    const ratio = row.fontSize / Math.max(1, bodySize);
    const shortHeadingCandidate = row.text.length <= 130 && !/[.;,]$/.test(row.text);

    let headingLevel = 0;
    if (shortHeadingCandidate) {
      if (ratio >= 1.45) headingLevel = 1;
      else if (ratio >= 1.18) headingLevel = 2;
      else if (row.isBold && ratio >= 1.04 && row.text.length <= 95 && (prev === null || paragraphBreak || verticalGap > row.height * 0.35)) {
        headingLevel = 3;
      }
    }

    if (headingLevel > 0) {
      if (output.length && output[output.length - 1] !== '') output.push('');
      output.push(`${'#'.repeat(headingLevel)} ${row.text}`);
      output.push('');
    } else {
      if (paragraphBreak && output.length && output[output.length - 1] !== '') {
        output.push('');
      }
      output.push(row.text);
    }
  }

  if (inCodeBlock) output.push('```');

  return output.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export const parsePopplerXml = (xml: string): { text: string; units: EditorialUnit[] } => {
  const rawPages: RawPage[] = [];
  const fonts = new Map<string, FontSpec>();
  const outline: Array<{ title: string; level: number; pageNumber?: number }> = [];
  const outlineStack: Array<{ index: number; text: string }> = [];

  let currentPage: RawPage | null = null;
  let currentItem: RawTextItem | null = null;
  let boldDepth = 0;
  let outlineDepth = 0;

  const parser = new SaxesParser();
  parser.on('opentag', (tag) => {
    if (tag.name === 'fontspec') {
      const id = String(tag.attributes.id ?? '');
      const size = Number(tag.attributes.size) || 12;
      const family = String(tag.attributes.family ?? '');
      if (id) {
        fonts.set(id, { id, size, family, isMono: MONO_FONT_PATTERN.test(family) });
      }
    } else if (tag.name === 'page') {
      const number = Number(tag.attributes.number) || rawPages.length + 1;
      const height = Number(tag.attributes.height) || 1000;
      currentPage = { number, height, items: [] };
    } else if (tag.name === 'text' && currentPage) {
      currentItem = {
        top: Number(tag.attributes.top) || 0,
        left: Number(tag.attributes.left) || 0,
        width: Number(tag.attributes.width) || 0,
        height: Number(tag.attributes.height) || 12,
        fontId: String(tag.attributes.font ?? ''),
        text: '',
        bold: false,
      };
      boldDepth = 0;
    } else if ((tag.name === 'b' || tag.name === 'strong') && currentItem) {
      boldDepth++;
      currentItem.bold = true;
    } else if (tag.name === 'outline') {
      outlineDepth++;
    } else if (tag.name === 'item' && outlineDepth) {
      const page = Number(tag.attributes.page);
      outline.push({
        title: '',
        level: outlineDepth,
        ...(Number.isInteger(page) && page > 0 ? { pageNumber: page } : {}),
      });
      outlineStack.push({ index: outline.length - 1, text: '' });
    }
  });

  parser.on('text', (value) => {
    if (currentItem !== null) {
      currentItem.text += value;
      if (boldDepth > 0) currentItem.bold = true;
    }
    if (outlineStack.length) outlineStack[outlineStack.length - 1]!.text += value;
  });

  parser.on('closetag', (tag) => {
    if ((tag.name === 'b' || tag.name === 'strong') && currentItem) {
      boldDepth = Math.max(0, boldDepth - 1);
    } else if (tag.name === 'text' && currentItem !== null && currentPage) {
      if (currentItem.text.trim()) currentPage.items.push(currentItem);
      currentItem = null;
      boldDepth = 0;
    } else if (tag.name === 'page' && currentPage) {
      rawPages.push(currentPage);
      if (rawPages.length > MAX_PDF_PAGES) {
        throw new AppError('PDF_TOO_MANY_PAGES', `O PDF excede o limite de ${MAX_PDF_PAGES} páginas.`);
      }
      currentPage = null;
    } else if (tag.name === 'item' && outlineStack.length) {
      const item = outlineStack.pop()!;
      outline[item.index]!.title = item.text.trim();
    } else if (tag.name === 'outline') {
      outlineDepth--;
    }
  });

  parser.write(xml).close();
  if (!rawPages.length) throw new AppError('INVALID_FILE', 'Não foi possível ler o PDF.');

  const allPageRows = rawPages.map((page) => groupPageRows(page.items, fonts));
  const bodySize = detectBodyFontSize(allPageRows);
  const repeatingMargins = detectRepeatingMargins(rawPages, allPageRows);
  const formattedPages = rawPages.map((page, index) =>
    formatPageRows(page, allPageRows[index]!, bodySize, repeatingMargins),
  );

  // Preserve exact 1-to-1 PDF page boundaries with '\f' (form feed) so page numbers
  // in Clean Text mode always match the real PDF page numbers.
  const text = formattedPages.join('\f');
  if (!text.replace(/\f/g, '').trim()) {
    throw new AppError('INVALID_FILE', 'PDFs escaneados sem texto não são suportados.');
  }

  return {
    text,
    units: derivePdfOutlineUnits(formattedPages, outline.filter((item) => item.title)),
  };
};

export function parsePopplerOutlineXml(
  xml: string,
): Array<{ title: string; level: number; pageNumber?: number }> {
  const outline: Array<{ title: string; level: number; pageNumber?: number }> = [];
  const outlineStack: Array<{ index: number; text: string }> = [];
  let outlineDepth = 0;

  const parser = new SaxesParser();
  parser.on('opentag', (tag) => {
    if (tag.name === 'outline') {
      outlineDepth++;
    } else if (tag.name === 'item' && outlineDepth) {
      const page = Number(tag.attributes.page);
      outline.push({
        title: '',
        level: outlineDepth,
        ...(Number.isInteger(page) && page > 0 ? { pageNumber: page } : {}),
      });
      outlineStack.push({ index: outline.length - 1, text: '' });
    }
  });
  parser.on('text', (value) => {
    if (outlineStack.length) outlineStack[outlineStack.length - 1]!.text += value;
  });
  parser.on('closetag', (tag) => {
    if (tag.name === 'item' && outlineStack.length) {
      const item = outlineStack.pop()!;
      outline[item.index]!.title = item.text.trim();
    } else if (tag.name === 'outline') {
      outlineDepth--;
    }
  });
  parser.write(xml).close();
  return outline.filter((item) => item.title);
}

/**
 * Cleans raw pdftotext pages: strips publisher watermarks (e.g. ptg16105617),
 * repeating top/bottom running headers & footers, and bare page numbers while
 * preserving exact 1-to-1 PDF page boundaries.
 */
function cleanPdfTextPages(rawPages: string[]): string[] {
  const cleanedLinesPerPage = rawPages.map((page) =>
    page
      .replace(/\r/g, '')
      .replace(/\bptg\d{5,}\b/gi, '')
      .split('\n')
      .map((line) => line.replace(/[ \t]+$/g, '')),
  );

  // Detect repeating running headers/footers in the first 2 or last 2 non-empty lines of each page.
  const marginCounts = new Map<string, number>();
  if (cleanedLinesPerPage.length >= 3) {
    for (const lines of cleanedLinesPerPage) {
      const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
      const edgeLines = [...nonEmpty.slice(0, 2), ...nonEmpty.slice(-2)];
      const seen = new Set<string>();
      for (const edge of edgeLines) {
        if (edge.length > 100) continue;
        const key = normalizeMarginKey(edge);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        marginCounts.set(key, (marginCounts.get(key) ?? 0) + 1);
      }
    }
  }
  const repeating = new Set<string>();
  for (const [key, count] of marginCounts) {
    if (count >= 3) repeating.add(key);
  }

  return cleanedLinesPerPage.map((lines) => {
    const firstNonEmpty = lines.findIndex((l) => l.trim().length > 0);
    let lastNonEmpty = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i]!.trim().length > 0) {
        lastNonEmpty = i;
        break;
      }
    }
    const kept = lines.filter((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      const isEdge = idx <= firstNonEmpty + 1 || (lastNonEmpty >= 0 && idx >= lastNonEmpty - 1);
      if (isEdge && (isBarePageMarker(trimmed) || repeating.has(normalizeMarginKey(trimmed)))) {
        return false;
      }
      return true;
    });
    return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  });
}

export const extractPdfDocument = async (data: Buffer): Promise<{ text: string; units: EditorialUnit[] }> => {
  if (!data.subarray(0, 5).equals(Buffer.from('%PDF-')))
    throw new AppError('INVALID_FILE', 'O arquivo PDF é inválido.');
  const directory = await mkdtemp(join(tmpdir(), 'masterme-pdf-'));
  try {
    const path = join(directory, 'upload.pdf');
    await writeFile(path, data, { mode: 0o600 });

    // 1. Extract clean reading text with exact '\f' page boundaries via pdftotext (zero kerning splits).
    const { stdout: rawTextStdout } = await execFileAsync(
      'prlimit',
      [`--as=${MAX_PROCESS_ADDRESS_SPACE_BYTES}`, '--', 'pdftotext', '-f', '1', '-l', String(MAX_PDF_PAGES + 1), path, '-'],
      { encoding: 'utf8', timeout: PDF_PARSE_TIMEOUT_MS, maxBuffer: MAX_XML_BYTES },
    );

    const rawPages = rawTextStdout.split('\f');
    // pdftotext appends a trailing '\f' after the final page.
    if (rawPages.length > 1 && rawPages[rawPages.length - 1]!.trim() === '') {
      rawPages.pop();
    }
    if (!rawPages.length) {
      throw new AppError('INVALID_FILE', 'Não foi possível ler o PDF.');
    }
    if (rawPages.length > MAX_PDF_PAGES) {
      throw new AppError('PDF_TOO_MANY_PAGES', `O PDF excede o limite de ${MAX_PDF_PAGES} páginas.`);
    }

    const formattedPages = cleanPdfTextPages(rawPages);
    const text = formattedPages.join('\f');
    if (!text.replace(/\f/g, '').trim()) {
      throw new AppError('INVALID_FILE', 'PDFs escaneados sem texto não são suportados.');
    }

    // 2. Fast 1-page XML call (<50ms) to read embedded PDF <outline> bookmarks with exact page numbers.
    let outline: Array<{ title: string; level: number; pageNumber?: number }> = [];
    try {
      const { stdout: outlineXml } = await execFileAsync(
        'prlimit',
        [`--as=${MAX_PROCESS_ADDRESS_SPACE_BYTES}`, '--', 'pdftohtml', '-xml', '-stdout', '-i', '-hidden', '-f', '1', '-l', '1', path],
        { encoding: 'utf8', timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
      );
      outline = parsePopplerOutlineXml(outlineXml);
    } catch {
      outline = [];
    }

    // 3. When PDF lacks embedded bookmarks, extract layout-preserved front pages (1..25)
    //    so TOC entries ("1. Tutorial .... 1") keep titles and page numbers on the same line.
    let tocLayoutPages: string[] | undefined;
    if (!outline.some((item) => Boolean(item.pageNumber))) {
      try {
        const { stdout: layoutStdout } = await execFileAsync(
          'prlimit',
          [`--as=${MAX_PROCESS_ADDRESS_SPACE_BYTES}`, '--', 'pdftotext', '-layout', '-f', '1', '-l', String(Math.min(25, formattedPages.length)), path, '-'],
          { encoding: 'utf8', timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
        );
        tocLayoutPages = layoutStdout.split('\f').map((p) => p.replace(/\bptg\d{5,}\b/gi, ''));
      } catch {
        tocLayoutPages = undefined;
      }
    }

    return {
      text,
      units: derivePdfOutlineUnits(formattedPages, outline, tocLayoutPages),
    };
  } catch (error: unknown) {
    if (error instanceof AppError) throw error;
    if (error instanceof Error && 'killed' in error && error.killed)
      throw new AppError('PDF_PARSE_TIMEOUT', 'O PDF demorou demais para ser processado. Divida o arquivo e tente novamente.');
    throw new AppError('INVALID_FILE', 'Não foi possível ler o PDF com segurança.');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};
