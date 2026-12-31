import { expect, test } from 'bun:test';
import { cardFront, scheduleCardRating, validateStudyCard } from './study-memory';

test('cloze has one exact retrievable target and its review front withholds the answer', () => {
  validateStudyCard('CLOZE', '{{c1::Atomicity}} makes a transaction all or nothing.', 'Atomicity');
  expect(cardFront('CLOZE', '{{c1::Atomicity}} makes a transaction all or nothing.')).toBe('[…] makes a transaction all or nothing.');
  for (const prompt of ['{{c1::Atomicity}}', '{{c1::Atomicity}} and {{c1::Isolation}}', '{{c2::Atomicity}} is a property.'])
    expect(() => validateStudyCard('CLOZE', prompt, 'Atomicity')).toThrow();
  expect(() => validateStudyCard('CLOZE', '{{c1::Isolation}} separates transactions.', 'Atomicity')).toThrow();
});

test('self-ratings use documented bounded intervals and failure returns to one day', () => {
  const at = new Date('2026-11-23T12:00:00.000Z');
  expect(scheduleCardRating('GOOD', 0, at)).toMatchObject({ intervalDays: 1, reviewCount: 1 });
  expect(scheduleCardRating('GOOD', 1, at)).toMatchObject({ intervalDays: 3, reviewCount: 2 });
  expect(scheduleCardRating('EASY', 0, at)).toMatchObject({ intervalDays: 3 });
  expect(scheduleCardRating('HARD', 5, at)).toMatchObject({ intervalDays: 2 });
  expect(scheduleCardRating('AGAIN', 5, at)).toMatchObject({ intervalDays: 1, reviewCount: 0 });
  expect(scheduleCardRating('EASY', 100, at).intervalDays).toBeLessThanOrEqual(365);
});
