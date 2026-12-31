import type { SupportedLocale } from '../domain/material';
import type { RawBlueprintOutput, RawPassageExplanationOutput } from '../contracts/reader-companion.service';

export interface ReaderCompanionGateway {
  generateChapterBlueprint(input: {
    materialTitle: string;
    unitTitle: string;
    chapterText: string;
    locale: SupportedLocale;
    readingGoal: string | null;
  }): Promise<RawBlueprintOutput>;

  explainPassage(input: {
    materialTitle: string;
    unitTitle: string;
    priorContext: string;
    passage: string;
    question: string | null;
    locale: SupportedLocale;
  }): Promise<RawPassageExplanationOutput>;
}
