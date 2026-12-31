export type StudyCardType = 'BASIC' | 'CLOZE';
export type StudyCardState = 'DRAFT' | 'ACTIVE' | 'ARCHIVED' | 'DELETED';
export type CardRating = 'AGAIN' | 'HARD' | 'GOOD' | 'EASY';
export const CARD_REVIEW_POLICY_VERSION = 'card-self-rating-v1';
export const CARD_REVIEW_INTERVALS = [1, 3, 7, 14, 30, 60, 120, 240, 365];

export class InvalidStudyCardError extends Error {}

export function cardFront(type: StudyCardType, prompt: string): string {
  return type === 'CLOZE' ? prompt.replace(/\{\{c1::([^{}]+)\}\}/u, '[…]') : prompt;
}

export function validateStudyCard(type: StudyCardType, prompt: string, answer: string): void {
  if (!prompt.trim() || prompt.length > 1000 || !answer.trim() || answer.length > 1000)
    throw new InvalidStudyCardError('O cartão precisa de uma pergunta e resposta curtas.');
  const tokens = [...prompt.matchAll(/\{\{c1::([^{}]+)\}\}/gu)];
  if (type === 'CLOZE') {
    if (tokens.length !== 1 || tokens[0]?.[1]?.trim() !== answer.trim() ||
      /\{\{|\}\}/u.test(prompt.replace(/\{\{c1::([^{}]+)\}\}/u, '')) || cardFront(type, prompt).trim() === '[…]')
      throw new InvalidStudyCardError('Um cartão cloze exige exatamente uma lacuna {{c1::resposta}} e contexto ao redor.');
  } else if (/\{\{|\}\}/u.test(prompt)) {
    throw new InvalidStudyCardError('Use CLOZE para cartões com lacuna.');
  }
}

export function canonicalCardText(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Self-ratings schedule recall opportunities; they never create graded evidence. */
export function scheduleCardRating(rating: CardRating, previousCount: number, at: Date): { intervalDays: number; reviewCount: number; dueAt: Date } {
  const reviewCount = rating === 'AGAIN' ? 0 : Math.min(previousCount + 1, CARD_REVIEW_INTERVALS.length - 1);
  const intervalDays = rating === 'AGAIN' ? 1 : rating === 'HARD' ? (previousCount === 0 ? 1 : 2)
    : CARD_REVIEW_INTERVALS[Math.min(Math.max(0, reviewCount - 1) + (rating === 'EASY' ? 1 : 0), CARD_REVIEW_INTERVALS.length - 1)] ?? 1;
  return { intervalDays, reviewCount, dueAt: new Date(at.getTime() + intervalDays * 86_400_000) };
}
