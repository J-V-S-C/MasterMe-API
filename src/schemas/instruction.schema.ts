import { z } from 'zod';
import { instructionPurposes } from '../application/domain/instruction';
import { MAX_STUDY_ANSWER_LENGTH, MIN_EXPLANATION_LENGTH } from '../application/study-limits';

export const InstructionPurposeSchema = z.enum(instructionPurposes);
export const InstructionContextSchema = z.object({
  materialId: z.uuid(), conceptId: z.uuid(), conceptName: z.string(), objectiveId: z.uuid(), objective: z.string(),
  sourceExcerpt: z.string(), sourceOffset: z.number().int().nullable(), extractionJobId: z.uuid().nullable(),
  locale: z.enum(['pt-BR', 'en-US']), comparisonConceptId: z.uuid().nullable(), comparisonName: z.string().nullable(),
  sourceParts: z.array(z.string()).min(1).max(2), previousPrompts: z.array(z.string()), previousGap: z.string().nullable(),
  independentSuccesses: z.number().int().nonnegative(),
});
export const InstructionContentSchema = z.object({
  applicable: z.boolean(),
  reason: z.string().max(500),
  prompt: z.string().min(1).max(2400),
  objective: z.string().min(1).max(600),
  criteria: z.array(z.string().min(1).max(600)).min(1).max(5),
  expectedReasoning: z.array(z.string().min(1).max(800)).min(1).max(5),
  sourceQuotes: z.array(z.string().min(8).max(1600)).min(1).max(5),
  scenarioChange: z.string().max(800),
  hints: z.array(z.string().min(1).max(800)).length(3),
  solution: z.string().min(1).max(5000),
  uncertainty: z.string().max(600),
}).strict();

export const GenerateInstructionBodySchema = z.object({
  requestId: z.uuid(),
  purpose: InstructionPurposeSchema,
  difficulty: z.enum(['FOUNDATION', 'INTERMEDIATE', 'ADVANCED']).optional(),
  comparisonConceptId: z.uuid().optional(),
  previousQuestionId: z.uuid().optional(),
}).strict().superRefine((value, context) => {
  if ((value.purpose === 'COMPARE') !== Boolean(value.comparisonConceptId)) {
    context.addIssue({ code: 'custom', path: ['comparisonConceptId'], message: 'COMPARE requires exactly one comparison concept; other purposes do not accept it.' });
  }
});

export const InstructionAnswerBodySchema = z.object({
  requestId: z.uuid(),
  answer: z.string().trim().min(MIN_EXPLANATION_LENGTH).max(MAX_STUDY_ANSWER_LENGTH),
  confidence: z.number().int().min(1).max(5).optional(),
  assisted: z.boolean().default(false),
  assistanceLevel: z.number().int().min(0).max(4).default(0),
  hintsUsed: z.array(z.string().min(1).max(200)).max(12).default([]),
  solutionRevealed: z.boolean().default(false),
}).strict();
export const InstructionGuidanceBodySchema = z.object({ level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]) }).strict();
export const ReassessmentBodySchema = z.object({ requestId: z.uuid(), reason: z.string().trim().min(5).max(2000) }).strict();
