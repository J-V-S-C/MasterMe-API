import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { extractPdfDocument } from '../src/infra/parsers/poppler-pdf';
import type { EditorialUnit } from '../src/infra/parsers/editorial-structure';

const FRONT_MATTER_RE =
  /^(?:cover|contents|table of contents|brief contents|sum[aá]rio|[ií]ndice|foreword|pref[aá]cio|preface|acknowledgments|agradecimentos|about the author|sobre o autor|guide to (?:this book|readers)|guia do leitor|how to use this book)/i;
const CHAPTER_RE = /^(?:(?:chapter|cap[ií]tulo|topic)\s+\d+|(\d{1,2})\.\s+\S|(\d{1,2})\s+[A-Z])/i;

interface AnchorExpectation {
  titleContains: string;
  expectedPage: number;
  tolerance: number;
}

interface ManifestBookEntry {
  book: string;
  expectedChapters: number;
  minRecall: number;
  anchors?: AnchorExpectation[];
}

interface CorpusManifest {
  corpusDir: string;
  books: ManifestBookEntry[];
}

interface PdfInvariantResult {
  book: string;
  durationMs: number;
  totalPages: number;
  totalChars: number;
  unitsCount: number;
  numberedChapters: number;
  expectedChapters: number | null;
  chapterRecall: number | null;
  chapterPrecision: number;
  boundaryAccuracy: number | null;
  watermarksRemaining: number;
  brokenKerningRatePct: number;
  frontMatterInversions: string[];
  nonMonotonicOffsets: string[];
  samePageChapterCollisions: string[];
  tinyNumberedChapters: string[];
  entityLeaks: string[];
  passed: boolean;
  sampleChapters: Array<{ title: string; page: number | null; chars: number; provenance: string }>;
}

interface BenchmarkReport {
  generatedAt: string;
  corpusDir: string;
  summary: {
    totalBooks: number;
    passedBooks: number;
    avgChapterRecall: number | null;
    avgChapterPrecision: number;
    avgBoundaryAccuracy: number | null;
    avgKerningNoisePct: number;
    totalDurationMs: number;
  };
  books: PdfInvariantResult[];
}

function evaluateBookExtraction(
  book: string,
  text: string,
  units: EditorialUnit[],
  durationMs: number,
  manifestEntry?: ManifestBookEntry,
): PdfInvariantResult {
  const pages = text.split('\f');
  const watermarksRemaining = (text.match(/\bptg\d{5,}\b/gi) ?? []).length;

  const tokens = text.split(/\s+/).filter((t) => /^[A-Za-z]+$/.test(t));
  let suspiciousPairs = 0;
  for (let i = 0; i < tokens.length - 1; i++) {
    const a = tokens[i]!;
    const b = tokens[i + 1]!;
    if (
      a.length >= 2 &&
      a.length <= 4 &&
      b.length >= 2 &&
      b.length <= 5 &&
      /^(?:des|crib|pro|str|tut|compi|var|decl|assig|oper|conc|it|er|al|st|ch|apt)$/i.test(a) &&
      /^[a-z]{2,}$/.test(b)
    ) {
      suspiciousPairs++;
    }
  }
  const brokenKerningRatePct = tokens.length > 0 ? Number(((suspiciousPairs / tokens.length) * 100).toFixed(3)) : 0;

  const frontMatterUnits = units.filter((u) => u.title && FRONT_MATTER_RE.test(u.title));
  const lastFrontMatterPage = frontMatterUnits.reduce((max, u) => Math.max(max, u.pageNumber ?? 0), 0);

  const numberedUnits = units.filter((u) => u.title && CHAPTER_RE.test(u.title));
  const frontMatterInversions: string[] = [];
  const nonMonotonicOffsets: string[] = [];
  const tinyNumberedChapters: string[] = [];
  const samePageChapterCollisions: string[] = [];
  const entityLeaks: string[] = [];

  for (let i = 0; i < units.length; i++) {
    const u = units[i]!;
    if (u.title && /&(?:#\d+|#x[0-9a-f]+|amp|nbsp|quot);/i.test(u.title)) {
      entityLeaks.push(u.title);
    }
    if (i > 0 && u.startOffset < units[i - 1]!.startOffset) {
      nonMonotonicOffsets.push(`${u.title ?? 'untitled'} (${u.startOffset} < ${units[i - 1]!.startOffset})`);
    }
  }

  const pageToTopChapter = new Map<number, string>();
  for (let i = 0; i < numberedUnits.length; i++) {
    const u = numberedUnits[i]!;
    const unitIdx = units.indexOf(u);
    const nextSibling = units.slice(unitIdx + 1).find((candidate) => candidate.level <= u.level);
    const fullChapterSpan = (nextSibling?.startOffset ?? text.length) - u.startOffset;
    if (u.pageNumber && lastFrontMatterPage > 0 && u.pageNumber < lastFrontMatterPage) {
      frontMatterInversions.push(`${u.title} (p.${u.pageNumber} < front-matter p.${lastFrontMatterPage})`);
    }
    if (u.level === 1 && text.length > 80_000 && fullChapterSpan < 2_500) {
      tinyNumberedChapters.push(`${u.title} (${fullChapterSpan} chars, p.${u.pageNumber ?? '?'})`);
    }
    if (u.level === 1 && u.pageNumber) {
      const existing = pageToTopChapter.get(u.pageNumber);
      if (existing) {
        samePageChapterCollisions.push(`p.${u.pageNumber}: "${existing}" & "${u.title}"`);
      } else {
        pageToTopChapter.set(u.pageNumber, u.title ?? '');
      }
    }
  }

  const expectedChapters = manifestEntry?.expectedChapters ?? null;
  const chapterRecall =
    expectedChapters && expectedChapters > 0
      ? Number(Math.min(1, numberedUnits.length / expectedChapters).toFixed(3))
      : null;

  const invalidChapters = new Set([...frontMatterInversions, ...tinyNumberedChapters]).size;
  const chapterPrecision =
    numberedUnits.length > 0
      ? Number(Math.max(0, (numberedUnits.length - invalidChapters) / numberedUnits.length).toFixed(3))
      : 0;

  let boundaryAccuracy: number | null = null;
  if (manifestEntry?.anchors?.length) {
    let matchedAnchors = 0;
    for (const anchor of manifestEntry.anchors) {
      const found = units.find(
        (u) =>
          u.title &&
          u.title.toLowerCase().includes(anchor.titleContains.toLowerCase()) &&
          u.pageNumber !== undefined &&
          Math.abs(u.pageNumber - anchor.expectedPage) <= anchor.tolerance,
      );
      if (found) matchedAnchors++;
    }
    boundaryAccuracy = Number((matchedAnchors / manifestEntry.anchors.length).toFixed(3));
  }

  const recallOk =
    manifestEntry === undefined || chapterRecall === null || chapterRecall >= manifestEntry.minRecall;
  const boundaryOk = boundaryAccuracy === null || boundaryAccuracy >= 0.5;

  const passed =
    numberedUnits.length >= 1 &&
    watermarksRemaining === 0 &&
    frontMatterInversions.length === 0 &&
    nonMonotonicOffsets.length === 0 &&
    samePageChapterCollisions.length === 0 &&
    tinyNumberedChapters.length === 0 &&
    entityLeaks.length === 0 &&
    recallOk &&
    boundaryOk;

  return {
    book,
    durationMs,
    totalPages: pages.length,
    totalChars: text.length,
    unitsCount: units.length,
    numberedChapters: numberedUnits.length,
    expectedChapters,
    chapterRecall,
    chapterPrecision,
    boundaryAccuracy,
    watermarksRemaining,
    brokenKerningRatePct,
    frontMatterInversions,
    nonMonotonicOffsets,
    samePageChapterCollisions,
    tinyNumberedChapters,
    entityLeaks,
    passed,
    sampleChapters: units
      .filter((u) => u.title)
      .slice(0, 10)
      .map((u) => ({
        title: u.title!,
        page: u.pageNumber ?? null,
        chars: u.endOffset - u.startOffset,
        provenance: u.provenance,
      })),
  };
}

async function main() {
  const manifestPath = resolve(import.meta.dir, '../evals/pdf-corpus-manifest.json');
  const manifest: CorpusManifest | null = existsSync(manifestPath)
    ? (JSON.parse(await readFile(manifestPath, 'utf8')) as CorpusManifest)
    : null;
  const manifestByBook = new Map((manifest?.books ?? []).map((b) => [b.book, b]));

  const defaultDir = existsSync('/app/data/materials')
    ? '/app/data/materials'
    : manifest?.corpusDir ?? '/home/joao/Studies/Books';
  const dir = process.argv[2] ?? process.env.PDF_BENCHMARK_DIR ?? defaultDir;
  const files = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith('.pdf')).sort();
  if (!files.length) {
    console.error(`No PDF files found in ${dir}`);
    process.exit(1);
  }

  const resultsPath = resolve(import.meta.dir, '../evals/results/pdf-benchmark.json');
  const previousReport: BenchmarkReport | null = existsSync(resultsPath)
    ? (JSON.parse(await readFile(resultsPath, 'utf8')) as BenchmarkReport)
    : null;
  const prevByBook = new Map((previousReport?.books ?? []).map((b) => [b.book, b]));

  const results: PdfInvariantResult[] = [];
  let failed = 0;
  for (const file of files) {
    const buffer = await readFile(join(dir, file));
    const started = Date.now();
    const { text, units } = await extractPdfDocument(buffer);
    const ms = Date.now() - started;
    const report = evaluateBookExtraction(file, text, units, ms, manifestByBook.get(file));
    results.push(report);

    const icon = report.passed ? 'PASS' : 'FAIL';
    const recallStr =
      report.chapterRecall !== null ? `${Math.round(report.chapterRecall * 100)}%` : 'n/a';
    const boundaryStr =
      report.boundaryAccuracy !== null ? `${Math.round(report.boundaryAccuracy * 100)}%` : 'n/a';
    const prev = prevByBook.get(file);
    const deltaUnits = prev ? ` (Δunits: ${report.unitsCount - prev.unitsCount >= 0 ? '+' : ''}${report.unitsCount - prev.unitsCount})` : '';

    console.log(`\n[${icon}] ${file} (${ms}ms)${deltaUnits}`);
    console.log(
      `  Pages: ${report.totalPages} | Units: ${report.unitsCount} | Chapters: ${report.numberedChapters}/${report.expectedChapters ?? '?'} | Recall: ${recallStr} | Precision: ${Math.round(report.chapterPrecision * 100)}% | Boundary: ${boundaryStr} | Kerning: ${report.brokenKerningRatePct}%`,
    );
    if (report.frontMatterInversions.length) console.log('  ! Front-matter inversions:', report.frontMatterInversions);
    if (report.nonMonotonicOffsets.length) console.log('  ! Non-monotonic offsets:', report.nonMonotonicOffsets);
    if (report.samePageChapterCollisions.length) console.log('  ! Same-page collisions:', report.samePageChapterCollisions);
    if (report.tinyNumberedChapters.length) console.log('  ! Tiny chapters:', report.tinyNumberedChapters);
    if (report.entityLeaks.length) console.log('  ! HTML entity leaks:', report.entityLeaks);
    if (!report.passed) failed++;
  }

  const recalls = results.map((r) => r.chapterRecall).filter((v): v is number => v !== null);
  const boundaries = results.map((r) => r.boundaryAccuracy).filter((v): v is number => v !== null);
  const avg = (arr: number[]) => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(3)) : null);

  const summaryReport: BenchmarkReport = {
    generatedAt: new Date().toISOString(),
    corpusDir: dir,
    summary: {
      totalBooks: results.length,
      passedBooks: results.length - failed,
      avgChapterRecall: avg(recalls),
      avgChapterPrecision: avg(results.map((r) => r.chapterPrecision)) ?? 0,
      avgBoundaryAccuracy: avg(boundaries),
      avgKerningNoisePct: avg(results.map((r) => r.brokenKerningRatePct)) ?? 0,
      totalDurationMs: results.reduce((sum, r) => sum + r.durationMs, 0),
    },
    books: results,
  };

  await mkdir(dirname(resultsPath), { recursive: true });
  await writeFile(resultsPath, JSON.stringify(summaryReport, null, 2) + '\n', 'utf8');

  console.log('\n=== BENCHMARK SUMMARY ===');
  console.log(
    `Passed: ${summaryReport.summary.passedBooks}/${summaryReport.summary.totalBooks} | Avg Recall: ${summaryReport.summary.avgChapterRecall !== null ? `${Math.round(summaryReport.summary.avgChapterRecall * 100)}%` : 'n/a'} | Avg Precision: ${Math.round(summaryReport.summary.avgChapterPrecision * 100)}% | Avg Boundary: ${summaryReport.summary.avgBoundaryAccuracy !== null ? `${Math.round(summaryReport.summary.avgBoundaryAccuracy * 100)}%` : 'n/a'} | Avg Kerning: ${summaryReport.summary.avgKerningNoisePct}% | Time: ${summaryReport.summary.totalDurationMs}ms`,
  );
  console.log(`Report saved to: ${resultsPath}`);
  if (failed > 0) process.exit(1);
}

await main();
