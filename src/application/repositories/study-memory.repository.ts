import type { CardHistory, CardReveal, CardReviewResult, CardRevisionInput, CardSourceContext, ReviewQueue, ReviewStats, StudyCard, StudyCardContent } from '../contracts/study-memory.service';
import type { CardRating } from '../domain/study-memory';

export interface StudyMemoryRepository {
  source(ownerId: string, materialId: string, unitId?: string, maxChars?: number): Promise<CardSourceContext>;
  list(ownerId: string, materialId: string, unitId?: string): Promise<StudyCard[]>;
  create(ownerId: string, source: CardSourceContext, content: StudyCardContent, generatorVersion: string, activate?: boolean): Promise<StudyCard>;
  claimGeneration(ownerId: string, requestId: string, inputHash: string): Promise<{ kind: 'CLAIMED'; leaseToken: string } | { kind: 'REPLAY'; cards: StudyCard[] }>;
  completeGeneration(ownerId: string, requestId: string, leaseToken: string, source: CardSourceContext, content: StudyCardContent[]): Promise<StudyCard[]>;
  releaseGeneration(ownerId: string, requestId: string, leaseToken: string): Promise<void>;
  revise(ownerId: string, cardId: string, input: CardRevisionInput): Promise<StudyCard>;
  history(ownerId: string, cardId: string): Promise<CardHistory>;
  reveal(ownerId: string, cardId: string, requestId: string, expectedVersion: number, answer?: string): Promise<CardReveal>;
  rate(ownerId: string, cardId: string, requestId: string, reviewId: string, rating: CardRating): Promise<CardReviewResult>;
  queue(ownerId: string, timezone: string, limit: number, dailyLimit: number, at: Date): Promise<ReviewQueue>;
  stats(ownerId: string, timezone: string, at: Date): Promise<ReviewStats>;
  reminder(ownerId: string, cardId: string, action: 'POSTPONE' | 'SKIP', days: number, at: Date): Promise<{ cardId: string; dueAt: string; status: string }>;
}
