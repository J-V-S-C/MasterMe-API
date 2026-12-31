import { z } from 'zod';

const SupportedLocaleSchema = z.enum(['pt-BR', 'en-US']);

export const ReaderMaterialParams = z.object({
  materialId: z.uuid(),
});

export const ReaderChapterQuery = z.object({
  unitId: z.uuid().optional(),
});

export const ReaderBlueprintBody = z.object({
  unitId: z.uuid().optional(),
  readingGoal: z.string().trim().max(240).optional(),
  locale: SupportedLocaleSchema.optional(),
});

export const ReaderExplainPassageBody = z.object({
  unitId: z.uuid().optional(),
  passage: z.string().trim().min(15).max(3_000),
  passageOffset: z.number().int().nonnegative(),
  question: z.string().trim().max(300).optional(),
  locale: SupportedLocaleSchema.optional(),
});

export const RawBlueprintOutputSchema = z.object({
  coreThesis: z.string().min(10).max(600),
  mentalModels: z
    .array(
      z.object({
        title: z.string().min(2).max(120),
        summary: z.string().min(10).max(400),
        whyItMatters: z.string().min(8).max(300),
      }),
    )
    .min(2)
    .max(5),
  sectionMap: z
    .array(
      z.object({
        heading: z.string().min(2).max(140),
        takeaway: z.string().min(10).max(350),
        priority: z.enum(['CORE', 'SUPPORTING', 'SKIM']),
        anchorQuote: z.string().min(12).max(260),
      }),
    )
    .min(1)
    .max(8),
  microChecks: z
    .array(
      z.object({
        kind: z.enum(['RECALL', 'PREDICT', 'MECHANISM']),
        prompt: z.string().min(10).max(360),
        answer: z.string().min(4).max(420),
        sourceQuote: z.string().min(12).max(260),
      }),
    )
    .min(2)
    .max(5),
});

export const RawPassageExplanationOutputSchema = z.object({
  simpleExplanation: z.string().min(15).max(900),
  analogy: z.string().max(500).nullable(),
  prerequisiteNote: z.string().max(400).nullable(),
  suggestedCard: z.object({
    prompt: z.string().min(8).max(360),
    answer: z.string().min(4).max(420),
  }),
});
