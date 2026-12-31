import type { ReflowBlock, ReflowPage } from '../domain/book-reflow';
import type { SupportedLocale } from '../domain/material';
import type {
  BlueprintMentalModel,
  BlueprintSectionItem,
  ChapterBlueprint,
  InlineMicroCheck,
  MicroCheckKind,
  PassageExplanation,
  SectionPriority,
} from '../domain/reader-companion';

export interface ChapterSourceRecord {
  materialId: string;
  materialTitle: string;
  sourceType: string;
  locale: SupportedLocale;
  unitId: string | null;
  unitTitle: string;
  pageNumber: number | null;
  startOffset: number;
  endOffset: number;
  chapterText: string;
  fullContent: string;
}

export interface ChapterReflowView {
  materialId: string;
  unitId: string | null;
  unitTitle: string;
  sourceType: string;
  pageNumber: number | null;
  startOffset: number;
  endOffset: number;
  wordCount: number;
  estimatedMinutes: number;
  totalBookPages: number;
  hasOriginalPages: boolean;
  pages: ReflowPage[];
  blocks: ReflowBlock[];
  blueprint: ChapterBlueprint | null;
}

export interface RawBlueprintOutput {
  coreThesis: string;
  mentalModels: BlueprintMentalModel[];
  sectionMap: Array<{
    heading: string;
    takeaway: string;
    priority: SectionPriority;
    anchorQuote: string;
  }>;
  microChecks: Array<{
    kind: MicroCheckKind;
    prompt: string;
    answer: string;
    sourceQuote: string;
  }>;
}

export interface RawPassageExplanationOutput {
  simpleExplanation: string;
  analogy: string | null;
  prerequisiteNote: string | null;
  suggestedCard: {
    prompt: string;
    answer: string;
  };
}

export interface ExplainPassageInput {
  unitId?: string;
  passage: string;
  passageOffset: number;
  question?: string;
  locale?: SupportedLocale;
}

export interface ChapterBlueprintInput {
  unitId?: string;
  readingGoal?: string;
  locale?: SupportedLocale;
}

export type AnchoredMicroCheck = InlineMicroCheck;
export type AnchoredSectionItem = BlueprintSectionItem;
export type ChapterBlueprintResult = ChapterBlueprint;
export type PassageExplanationResult = PassageExplanation;
