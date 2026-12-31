import { describe, expect, test } from 'bun:test';
import { paginateChapterText, reflowChapterText } from './book-reflow';

describe('reflowChapterText', () => {
  test('merges wrapped PDF lines, repairs end-of-line hyphenation, skips bare page numbers, and preserves exact verbatim source offsets', () => {
    const raw = [
      'Chapter 1: Foundations',
      '',
      'Active reading improves long-term reten-',
      'tion when the reader pauses to retrieve',
      'core mental models from memory.',
      '42',
      '',
      '- Retrieve before re-reading',
      '- Space repetitions over days',
      '',
      '```',
      'func main() { println("ok") }',
      '```',
    ].join('\n');

    const baseOffset = 500;
    const result = reflowChapterText(raw, baseOffset);
    expect(result.blocks.map((block) => block.kind)).toEqual([
      'heading',
      'paragraph',
      'list_item',
      'list_item',
      'code',
    ]);
    expect(result.blocks[0]!.text).toBe('Chapter 1: Foundations');
    expect(result.blocks[1]!.text).toBe(
      'Active reading improves long-term retention when the reader pauses to retrieve core mental models from memory.',
    );
    expect(result.blocks[1]!.startOffset).toBe(baseOffset + raw.indexOf('Active reading'));
    expect(raw.slice(result.blocks[1]!.startOffset - baseOffset, result.blocks[1]!.endOffset - baseOffset)).toBe(
      result.blocks[1]!.sourceExcerpt,
    );
    expect(result.wordCount).toBeGreaterThan(20);
    expect(result.estimatedMinutes).toBeGreaterThanOrEqual(1);
  });

  test('separates adjacent PDF paragraphs when a short terminal line ends a thought', () => {
    const raw = [
      'This first line introduces the problem and carries across a full printed line width cleanly.',
      'Then it ends short.',
      'A new thought begins immediately on the next line without a blank separator in the PDF.',
    ].join('\n');

    const result = reflowChapterText(raw, 0);
    expect(result.blocks).toHaveLength(2);
    expect(result.blocks[0]!.text).toContain('ends short.');
    expect(result.blocks[1]!.text).toStartWith('A new thought begins');
  });

  test('paginateChapterText preserves exact 1-to-1 PDF page numbers separated by form feed', () => {
    const page1 = '# Preface\n\nIntroductory page text.';
    const page2 = '# Chapter 1\n\nFirst page of chapter one.';
    const page3 = '## 1.1 Subtitle\n\nSecond page of chapter one.';
    const full = [page1, page2, page3].join('\f');
    const chapterStart = full.indexOf(page2);
    const result = paginateChapterText(full, chapterStart, full.length);

    expect(result.hasOriginalPages).toBe(true);
    expect(result.totalBookPages).toBe(3);
    expect(result.pages.map((p) => p.pageNumber)).toEqual([2, 3]);
    expect(result.pages[0]!.blocks[0]).toMatchObject({ kind: 'heading', level: 1, text: 'Chapter 1' });
    expect(result.pages[1]!.blocks[0]).toMatchObject({ kind: 'heading', level: 2, text: '1.1 Subtitle' });
  });
});
