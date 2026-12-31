import type { AnswerAssistance, Evaluation } from '../domain/assessment';
import type { InstructionContent, InstructionDifficulty, InstructionPurpose } from '../domain/instruction';
import type { SupportedLocale } from '../domain/material';

export interface InstructionContext {
  materialId: string;
  conceptId: string;
  conceptName: string;
  objectiveId: string;
  objective: string;
  sourceExcerpt: string;
  sourceOffset: number | null;
  extractionJobId: string | null;
  locale: SupportedLocale;
  comparisonConceptId: string | null;
  comparisonName: string | null;
  sourceParts: string[];
  previousPrompts: string[];
  previousGap: string | null;
  independentSuccesses: number;
}

export interface GenerateInstructionInput {
  requestId: string;
  purpose: InstructionPurpose;
  difficulty?: InstructionDifficulty;
  comparisonConceptId?: string;
  previousQuestionId?: string;
}

export interface InstructionQuestion {
  id: string;
  ownerId: string;
  context: InstructionContext;
  purpose: InstructionPurpose;
  difficulty: InstructionDifficulty;
  promptVersion: string;
  content: InstructionContent;
  guidanceLevel: number;
  createdAt: string;
}

export interface InstructionQuestionView {
  id: string;
  materialId: string;
  conceptId: string;
  purpose: InstructionPurpose;
  difficulty: InstructionDifficulty;
  prompt: string;
  objective: string;
  uncertainty: string;
  promptVersion: string;
  selfReported: boolean;
  sourceExcerpt: string;
  sourceOffset: number | null;
  sourceExtractionJobId: string | null;
  guidanceLevel: number;
  createdAt: string;
}

export interface InstructionAnswerInput extends Partial<AnswerAssistance> {
  requestId: string;
  answer: string;
  confidence?: number;
}

export interface InstructionGuidanceView {
  level: number;
  hints: string[];
  solution: string | null;
  sourceQuotes: string[];
  assistance: AnswerAssistance;
}

export interface AssessmentRevision {
  id: string;
  evidenceId: string;
  reason: string;
  evaluatorVersion: string;
  evaluation: Evaluation;
  createdAt: string;
}

export interface OriginalAssessment {
  id: string;
  materialId: string;
  conceptId: string | null;
  conceptName: string;
  locale: SupportedLocale;
  activityType: 'COMPREHENSION' | 'REASONING' | 'APPLICATION' | 'RETENTION';
  prompt: string;
  criteria: string[];
  sourceExcerpt: string;
  answer: string;
  evaluation: Evaluation;
  createdAt: string;
}
