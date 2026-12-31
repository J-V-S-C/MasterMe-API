import { z } from 'zod';
import { MAX_MATERIAL_LENGTH, MAX_MATERIAL_TITLE_LENGTH } from '../application/material-limits';
import { MAX_STUDY_ANSWER_LENGTH, MIN_EXPLANATION_LENGTH } from '../application/study-limits';
import {
  ConfidenceValueSchema,
  PracticeFocusModeSchema,
  MaterialKindSchema,
  SupportedLocaleSchema,
} from './masterme.schema';

export const CreateMaterialBodySchema = z.object({
  title: z.string().trim().min(1).max(MAX_MATERIAL_TITLE_LENGTH),
  content: z.string().trim().min(1).max(MAX_MATERIAL_LENGTH),
  locale: SupportedLocaleSchema.optional(),
  materialKind: MaterialKindSchema.optional(),
});
export type CreateMaterialBody = z.infer<typeof CreateMaterialBodySchema>;

export const UploadMaterialBodySchema = z.object({
  title: z.string().trim().min(1).max(MAX_MATERIAL_TITLE_LENGTH).optional(),
  locale: SupportedLocaleSchema.default('pt-BR'),
  materialKind: MaterialKindSchema.optional(),
}).strict();
export type UploadMaterialBody = z.infer<typeof UploadMaterialBodySchema>;

export const MaterialKindBodySchema = z.object({ materialKind: MaterialKindSchema });

export const IdParamsSchema = z.object({ id: z.string().uuid() });
export type IdParams = z.infer<typeof IdParamsSchema>;

export const AnswerBodySchema = z.object({
  answer: z.string().trim().min(MIN_EXPLANATION_LENGTH).max(MAX_STUDY_ANSWER_LENGTH),
  assisted: z.boolean().default(false),
  assistanceLevel: z.number().int().min(0).max(4).default(0),
  hintsUsed: z.array(z.string().trim().min(1).max(200)).max(12).default([]),
  solutionRevealed: z.boolean().default(false),
});
export type AnswerBody = z.infer<typeof AnswerBodySchema>;

export const StudyGuidanceBodySchema = z.object({
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
}).strict();

export const ConfidenceBodySchema = z.object({ value: ConfidenceValueSchema });
export type ConfidenceBody = z.infer<typeof ConfidenceBodySchema>;

export const LocaleBodySchema = z.object({ locale: SupportedLocaleSchema });
export type LocaleBody = z.infer<typeof LocaleBodySchema>;

export const CreatePracticeProjectBodySchema = z
  .object({
    focusMode: PracticeFocusModeSchema,
    conceptIds: z.array(z.string().uuid()).max(5).optional(),
    excludedConceptIds: z.array(z.string().uuid()).max(500).optional(),
    difficulty: z.enum(['FOUNDATION', 'INTERMEDIATE', 'ADVANCED']).optional(),
    size: z.enum(['SMALL', 'MEDIUM']).optional(),
  })
  .superRefine((value, context) => {
    const ids = value.conceptIds ?? [];
    if (new Set(ids).size !== ids.length)
      context.addIssue({
        code: 'custom',
        message: 'conceptIds não pode conter IDs repetidos.',
        path: ['conceptIds'],
      });
    if (new Set(value.excludedConceptIds ?? []).size !== (value.excludedConceptIds ?? []).length)
      context.addIssue({ code: 'custom', message: 'excludedConceptIds não pode conter IDs repetidos.', path: ['excludedConceptIds'] });
    if (value.focusMode === 'OVERVIEW' && value.conceptIds !== undefined)
      context.addIssue({
        code: 'custom',
        message: 'OVERVIEW não aceita conceptIds.',
        path: ['conceptIds'],
      });
    if (value.focusMode === 'MANUAL' && ids.length < 1)
      context.addIssue({
        code: 'custom',
        message: 'MANUAL exige de 1 a 5 conceptIds distintos.',
        path: ['conceptIds'],
      });
  });
export type CreatePracticeProjectBody = z.infer<
  typeof CreatePracticeProjectBodySchema
>;
