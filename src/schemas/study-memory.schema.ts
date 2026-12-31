import { z } from 'zod';
import { Timezone } from './learning-workspace.schema';

export const StudyCardTypeSchema = z.enum(['BASIC', 'CLOZE']);
export const StudyCardStateSchema = z.enum(['DRAFT', 'ACTIVE', 'ARCHIVED', 'DELETED']);
export const CardRatingSchema = z.enum(['AGAIN', 'HARD', 'GOOD', 'EASY']);
export const MemoryMaterialParams = z.object({ materialId: z.uuid() });
export const MemoryCardParams = z.object({ id: z.uuid() });
export const MemoryListQuery = z.object({ unitId: z.uuid().optional() });
export const MemoryGenerationBody = z.object({ requestId: z.uuid(), unitId: z.uuid().optional(), count: z.number().int().min(5).max(10).default(5) });
export const MemoryCardBody = z.object({
  unitId: z.uuid().optional(), type: StudyCardTypeSchema,
  prompt: z.string().trim().min(1).max(1000), answer: z.string().trim().min(1).max(1000),
  sourceExcerpt: z.string().min(1).max(3000), sourceOffset: z.number().int().nonnegative().optional(),
  activate: z.boolean().optional(),
});
export const MemoryRevisionBody = z.object({
  expectedVersion: z.number().int().positive(), prompt: z.string().trim().min(1).max(1000).optional(),
  answer: z.string().trim().min(1).max(1000).optional(), state: StudyCardStateSchema.optional(),
}).refine((value) => value.prompt !== undefined || value.answer !== undefined || value.state !== undefined);
export const MemoryRevealBody = z.object({ requestId: z.uuid(), expectedVersion: z.number().int().positive(), answer: z.string().trim().max(1000).optional() });
export const MemoryRatingBody = z.object({ requestId: z.uuid(), reviewId: z.uuid(), rating: CardRatingSchema });
export const MemoryQueueQuery = z.object({ timezone: Timezone.default('UTC'), limit: z.coerce.number().int().min(1).max(50).default(20) });
export const MemoryReminderBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('POSTPONE'), days: z.number().int().min(1).max(30).default(1) }),
  z.object({ action: z.literal('SKIP') }),
]);
export const MemoryStatsQuery = z.object({ timezone: Timezone.default('UTC') });
export const GeneratedStudyCardsSchema = z.object({ cards: z.array(MemoryCardBody.omit({ unitId: true, activate: true })).min(5).max(10) });
