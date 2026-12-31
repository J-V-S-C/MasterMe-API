import { z } from 'zod';

export const FeedbackTargetTypeSchema = z.enum([
  'GENERAL',
  'QUESTION',
  'SUMMARY',
  'EXPLANATION',
  'EXTRACTION',
]);

export const FeedbackReasonTagSchema = z.enum([
  'IRRELEVANT_QUESTION',
  'TOO_LONG',
  'BROKEN_TEXT',
  'WRONG_LANGUAGE',
  'UX_ISSUE',
  'BUG',
  'IDEA',
  'OTHER',
]);

export const CreateFeedbackBodySchema = z.object({
  targetType: FeedbackTargetTypeSchema,
  rating: z
    .number()
    .int()
    .refine((value) => [-1, 1, 2, 3, 4, 5].includes(value), {
      message: 'Rating must be -1 (thumbs down) or 1..5.',
    }),
  reasonTag: FeedbackReasonTagSchema.optional().nullable(),
  comment: z.string().trim().max(1000).optional().nullable(),
  materialId: z.uuid().optional().nullable(),
  unitId: z.uuid().optional().nullable(),
  targetSnippet: z.string().trim().max(400).optional().nullable(),
  routePath: z.string().trim().max(120).optional().nullable(),
});

export type CreateFeedbackBody = z.infer<typeof CreateFeedbackBodySchema>;
