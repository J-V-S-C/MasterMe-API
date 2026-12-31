export type EvaluationStatus = 'PASSED' | 'LOGICAL_BREAK' | 'INCOMPLETE';
export interface MasterMeQuestion {
  text: string;
  bundleVariant?: number;
  promptVersion?: string;
  targetPremise: string;
  expectedReasoningSteps: string[];
  learningObjective?: string;
  requiredIdeas?: string[];
  commonMisconceptions?: string[];
}
export interface QuestionBundle {
  explanation: MasterMeQuestion & {
    learningObjective: string;
    requiredIdeas: string[];
    commonMisconceptions: string[];
  };
  reasoning: string;
  application: string;
  challenge: string;
  retention: string;
  practice: string;
}
export interface ConceptPerformance {
  conceptId: string;
  passedAttempts: number;
  logicalBreaks: number;
  incompleteAttempts: number;
  totalInitialAttempts: number;
  failedInitialAttempts: number;
  weakness: number | null;
  latestStatus: EvaluationStatus | null;
  performanceNeed: number | null;
}
export interface Evaluation {
  status: EvaluationStatus;
  missingPremises: string[];
  logicalBreak: string | null;
  feedback: string;
  strength?: string;
  gap?: string | null;
  nextAction?: string;
  evidenceQuote?: string | null;
}
export interface EdgeCaseChallenge {
  scenario: string;
  edgeCaseTested: string;
  question: string;
}
export type StressTest = EdgeCaseChallenge;
export type EdgeCaseStatus = 'NOT_REQUESTED' | 'READY' | 'REVIEW' | 'PASSED';
export type SessionState = 'QUESTION_READY' | 'RETRY_INITIAL' | 'EXPLANATION_PASSED';
export interface AnswerAssistance {
  assisted: boolean;
  assistanceLevel: number;
  hintsUsed: string[];
  solutionRevealed: boolean;
}

export interface GuidancePassage {
  text: string;
  sourceQuote: string;
}

export type GuidanceLevel = 1 | 2 | 3;

export interface StudyGuidance {
  hints: GuidancePassage[];
  workedExample: {
    steps: GuidancePassage[];
    conclusion: string;
  };
}

/** Assistance cannot become independent merely by omitting its boolean flag. */
export function mergeAnswerAssistance(...records: Partial<AnswerAssistance>[]): AnswerAssistance {
  const hintsUsed = [...new Set(records.flatMap((record) => record.hintsUsed ?? []))];
  const solutionRevealed = records.some((record) => record.solutionRevealed === true);
  const declaredLevel = Math.max(0, ...records.map((record) => record.assistanceLevel ?? 0));
  const assisted = solutionRevealed || declaredLevel > 0 || hintsUsed.length > 0 || records.some((record) => record.assisted === true);
  return {
    assisted,
    assistanceLevel: solutionRevealed ? 4 : Math.max(declaredLevel, assisted ? 1 : 0),
    hintsUsed,
    solutionRevealed,
  };
}

export function guidanceAssistance(level: GuidanceLevel): AnswerAssistance {
  return mergeAnswerAssistance({
    assisted: true,
    assistanceLevel: level === 3 ? 4 : level,
    hintsUsed: [
      'study-guidance-v1:hint-1',
      ...(level >= 2 ? ['study-guidance-v1:hint-2'] : []),
      ...(level === 3 ? ['study-guidance-v1:worked-answer'] : []),
    ],
    solutionRevealed: level === 3,
  });
}

export const independentAssistance: AnswerAssistance = Object.freeze({
  assisted: false,
  assistanceLevel: 0,
  hintsUsed: [],
  solutionRevealed: false,
});

export interface Attempt {
  stage: 'INITIAL' | 'EDGE_CASE_REPLY' | 'STRESS_REPLY';
  answer: string;
  evaluation: Evaluation;
  assisted?: boolean;
  assistanceLevel?: number;
  hintsUsed?: string[];
  solutionRevealed?: boolean;
  createdAt: string;
}
export interface StudySession {
  id: string;
  conceptId: string;
  version: number;
  state: SessionState;
  question: MasterMeQuestion;
  edgeCaseStatus: EdgeCaseStatus;
  edgeCaseChallenge: EdgeCaseChallenge | null;
  attempts: Attempt[];
  createdAt: string;
  updatedAt: string;
}
export interface IsomorphicProblem {
  title: string;
  scenario: string;
  constraints: string[];
  responseInstruction: string;
}
