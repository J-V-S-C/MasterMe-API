import type { SupportedLocale } from '../domain/material';
import type { CardRating, StudyCardState, StudyCardType } from '../domain/study-memory';

export interface StudyCardContent {
  type: StudyCardType;
  prompt: string;
  answer: string;
  sourceExcerpt: string;
  sourceOffset: number;
}

export interface StudyCard extends StudyCardContent {
  id: string;
  materialId: string;
  unitId: string | null;
  front: string;
  state: StudyCardState;
  version: number;
  sourceVersion: string | null;
  sourceAvailable: boolean;
  dueAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CardSourceContext {
  materialId: string;
  unitId: string | null;
  sourceVersion: string | null;
  locale: SupportedLocale;
  content: string;
  startOffset: number;
}

export interface ManualCardInput {
  unitId?: string;
  type: StudyCardType;
  prompt: string;
  answer: string;
  sourceExcerpt: string;
  sourceOffset?: number;
  activate?: boolean;
}

export interface CardRevisionInput {
  expectedVersion: number;
  prompt?: string;
  answer?: string;
  state?: StudyCardState;
}

export interface CardReveal {
  reviewId: string;
  cardId: string;
  cardVersion: number;
  answer: string;
  sourceExcerpt: string;
  sourceOffset: number;
  front: string;
}

export interface CardReviewResult {
  id: string;
  cardId: string;
  cardVersion: number;
  rating: CardRating;
  selfReported: true;
  intervalDays: number;
  dueAt: string;
  policyVersion: string;
}

export type ReviewQueueItem = {
  kind: 'CARD';
  id: string;
  materialId: string;
  materialTitle: string;
  unitId: string | null;
  cardVersion: number;
  cardType: StudyCardType;
  front: string;
  dueAt: string;
} | {
  kind: 'OBJECTIVE';
  id: string;
  materialId: string;
  materialTitle: string;
  conceptId: string;
  conceptName: string;
  objectiveId: string | null;
  dueAt: string;
};

export interface ReviewQueue {
  items: ReviewQueueItem[];
  totalDue: number;
  remainingToday: number;
  policyVersion: string;
}

export interface ReviewStats {
  activeCards: number;
  dueNow: number;
  reviewedToday: number;
  longTermCards: number;
  booksWithCards: number;
}

export interface CardHistory {
  versions: Array<StudyCardContent & { version: number; state: StudyCardState; createdAt: string }>;
  reveals: Array<{ id: string; cardVersion: number; answer: string | null; createdAt: string }>;
  reviews: CardReviewResult[];
}
