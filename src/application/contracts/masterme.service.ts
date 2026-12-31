import type { Concept, ConceptConfidence } from '../domain/concept';
import type { ConceptPerformance, MasterMeQuestion, StudySession } from '../domain/assessment';
import type { QuestionBundle } from '../domain/assessment';
import type { AnswerAssistance, GuidanceLevel, GuidancePassage, StudyGuidance } from '../domain/assessment';

export interface StudyGuidanceView {
  level: GuidanceLevel;
  hints: GuidancePassage[];
  workedExample: StudyGuidance['workedExample'] | null;
  assistance: AnswerAssistance;
}

export interface QuestionBundleProvider {
  getQuestionBundle(conceptId: string, variant?: number, ownerId?: string, locale?: SupportedLocale): Promise<QuestionBundle>;
  getCachedQuestionBundle?(conceptId: string, variant?: number, ownerId?: string, locale?: SupportedLocale): Promise<QuestionBundle | undefined>;
}
import type { MaterialKind, SupportedLocale } from '../domain/material';
import type { PracticeFocusMode, PracticeProject } from '../domain/practice-project';

export interface CreateMaterialCommand {
  title: string;
  content: string;
  locale?: SupportedLocale;
  materialKind?: MaterialKind;
}



export interface PracticeFocusCommand {
  focusMode: PracticeFocusMode;
  conceptIds?: string[];
  excludedConceptIds?: string[];
  difficulty?: 'FOUNDATION' | 'INTERMEDIATE' | 'ADVANCED';
  size?: 'SMALL' | 'MEDIUM';
}

export interface KnowledgeMapConcept {
  concept: Concept;
  status: 'READY' | 'REVIEW' | 'EXPLAINED';
  edgeCaseStatus: StudySession['edgeCaseStatus'];
  lastAttempt: StudySession['attempts'][number] | null;
  question: MasterMeQuestion | null;
}

export interface PracticeContext {
  knowledgeMap: KnowledgeMapConcept[];
  confidences: ConceptConfidence[];
  performance: ConceptPerformance[];
  projects: PracticeProject[];
}
