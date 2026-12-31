import { expect, test } from 'bun:test';
import { conceptVisibilityKey, hiddenConceptIds } from './concept-visibility';
import type { VisibilitySection } from './concept-visibility';

const chapter = (title: string, startOffset: number, level = 1, originalTitle: string | null = null): VisibilitySection => ({ title, originalTitle, startOffset, level });

test('re-extracted IDs and shifted offsets inherit the same original editorial identity', () => {
  const original = { id: 'old', name: '  Atomicity ', sourceOffset: 100 };
  const key = conceptVisibilityKey(original, [chapter('Transactions', 0)]);
  expect(hiddenConceptIds([{ id: 'new', name: 'ATOMICITY', sourceOffset: 400 }], [chapter('Renamed chapter', 250, 1, 'Transactions')], new Set([key]))).toEqual(['new']);
});

test('identical names in different chapters and repeated sibling headings remain distinct', () => {
  const sections = [chapter('Transactions', 0), chapter('Overview', 10, 2), chapter('Overview', 200, 2), chapter('Concurrency', 400)];
  const concepts = [{ id: 'first', name: 'Guarantees', sourceOffset: 100 }, { id: 'second', name: 'Guarantees', sourceOffset: 300 }, { id: 'third', name: 'Guarantees', sourceOffset: 500 }];
  expect(hiddenConceptIds(concepts, sections, new Set([conceptVisibilityKey(concepts[0]!, sections)]))).toEqual(['first']);
});

test('unknown source positions are scoped separately from chapter-grounded concepts', () => {
  const sections = [chapter('Transactions', 0)];
  const unknown = { name: 'Atomicity', sourceOffset: null };
  expect(conceptVisibilityKey(unknown, sections)).not.toBe(conceptVisibilityKey({ ...unknown, sourceOffset: 100 }, sections));
  expect(conceptVisibilityKey(unknown, [])).toBe(conceptVisibilityKey(unknown, sections));
});

test('an archived preference identity survives replacement outlines without broad name matching', () => {
  const old = { id: 'old', name: 'Atomicity', sourceOffset: 10 };
  const key = conceptVisibilityKey(old, [chapter('Transactions', 0)]);
  const rows = [{ ...old, visibilityKey: key }, { id: 'unrelated', name: 'Atomicity', sourceOffset: 50 }];
  expect(hiddenConceptIds(rows, [chapter('Unrelated section', 0)], new Set([key]))).toEqual(['old']);
});
