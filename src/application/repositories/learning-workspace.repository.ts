import type { suggestNextAction } from '../domain/learning-cycle';
import type { SupportedLocale } from '../domain/material';
import type { TodayAction } from '../domain/today-policy';
import type { ActivityInput, ConceptVisibility, ConceptVisibilityDecision, EvidenceInput, FocusedDrillContext, GoalInput, GoalUpdate, ObjectiveQuestionRecord, OutlineEdit, PlanInput, PlanUpdate, RelationInput, SuggestionDecision, TaskInput, TaskUpdate } from '../contracts/learning-workspace.service';

export interface ActivityOutcome {
  event: { id: string; request_id: string | null };
  suggestion: unknown;
}

export type EvidenceSuggestion = ReturnType<typeof suggestNextAction>;

export type DueReview = {
  id: string;
  materialId: string;
  materialTitle: string;
  conceptId: string;
  conceptName: string;
  dueAt: string;
  intervalDays: number;
  reviewCount: number;
  lastStatus: string | null;
  lastDiagnosis: string | null;
};

export interface ActivityContext {
  materialId: string;
  conceptId?: string;
  conceptName: string;
  sourceExcerpt: string;
  sourceOffset?: number;
  criteria: string[];
  studyQuestion?: string;
  relation?: { sourceName: string; targetName: string };
  locale: SupportedLocale;
}

export type ActivityClaim =
  | { kind: 'REPLAY'; outcome: ActivityOutcome }
  | { kind: 'CLAIMED'; leaseToken: string };

export interface LearningWorkspaceRepository {
  conceptVisibility(ownerId: string, materialId: string): Promise<ConceptVisibility>;
  hiddenConceptIds(ownerId: string): Promise<Set<string>>;
  setConceptVisibility(ownerId: string, conceptId: string, hidden: boolean): Promise<ConceptVisibilityDecision>;
  outline(ownerId: string, materialId: string): Promise<unknown>;
  questionBank(ownerId: string, materialId: string): Promise<ObjectiveQuestionRecord[]>;
  focusedDrillContext(ownerId: string, materialId: string, conceptId?: string): Promise<FocusedDrillContext>;
  outlineState(ownerId: string, materialId: string): Promise<unknown>;
  updateOutline(ownerId: string, materialId: string, input: OutlineEdit): Promise<unknown>;
  readingPosition(ownerId: string, materialId: string): Promise<{ offset: number }>;
  setReadingPosition(ownerId: string, materialId: string, offset: number): Promise<{ offset: number }>;
  relations(ownerId: string, materialId: string): Promise<unknown>;
  createRelation(ownerId: string, input: RelationInput): Promise<unknown>;
  shelves(ownerId: string): Promise<unknown>;
  createShelf(ownerId: string, name: string): Promise<unknown>;
  deleteShelf(ownerId: string, id: string): Promise<void>;
  setShelfMaterial(ownerId: string, shelfId: string, materialId: string, included: boolean): Promise<void>;
  cards(ownerId: string): Promise<unknown>;
  saveCard(ownerId: string, conceptId: string, note: string): Promise<unknown>;
  deleteCard(ownerId: string, conceptId: string): Promise<void>;
  goals(ownerId: string): Promise<unknown>;
  createGoal(ownerId: string, input: GoalInput): Promise<unknown>;
  updateGoal(ownerId: string, id: string, input: GoalUpdate): Promise<unknown>;
  plans(ownerId: string): Promise<unknown>;
  createPlan(ownerId: string, input: PlanInput): Promise<unknown>;
  updatePlan(ownerId: string, id: string, input: PlanUpdate): Promise<unknown>;
  reorderPlanTasks(ownerId: string, planId: string, taskIds: string[]): Promise<unknown>;
  reorderTasks(ownerId: string, taskIds: string[], statuses?: Record<string, 'PENDING' | 'IN_PROGRESS' | 'DONE'>): Promise<unknown>;
  tasks(ownerId: string): Promise<unknown>;
  createTask(ownerId: string, input: TaskInput): Promise<unknown>;
  updateTask(ownerId: string, id: string, input: TaskUpdate): Promise<unknown>;
  availability(ownerId: string): Promise<unknown>;
  setAvailability(ownerId: string, weekday: number, minutes: number, timezone: string): Promise<unknown>;
  desk(ownerId: string, localDate: string, timezone: string): Promise<unknown>;
  todayCandidates(ownerId: string, localDate: string, timezone: string): Promise<{ availableMinutes: number; candidates: TodayAction[] }>;
  evidence(ownerId: string, materialId: string): Promise<unknown>;
  dueReviews(ownerId: string, now: Date): Promise<DueReview[]>;
  decideReviewReminder(ownerId: string, reviewId: string, action: 'POSTPONE' | 'SKIP', now: Date, days?: number): Promise<unknown>;
  contestEvidence(ownerId: string, evidenceId: string, reason: string): Promise<unknown>;
  evidenceConceptName(ownerId: string, materialId: string, conceptId?: string): Promise<string>;
  recordEvidence(ownerId: string, input: EvidenceInput, suggestion: EvidenceSuggestion): Promise<ActivityOutcome>;
  loadActivityContext(ownerId: string, input: Pick<ActivityInput, 'conceptId' | 'relationId' | 'taskId'> & Partial<Pick<ActivityInput, 'previousEvidenceId' | 'activityType'>>): Promise<ActivityContext>;
  claimActivity(ownerId: string, requestId: string, inputHash: string, legacyHash?: string): Promise<ActivityClaim>;
  releaseActivity(ownerId: string, requestId: string, leaseToken: string): Promise<void>;
  suggestions(ownerId: string): Promise<unknown>;
  requestRevisit(ownerId: string, evidenceId: string): Promise<unknown>;
  decideSuggestion(ownerId: string, id: string, decision: SuggestionDecision): Promise<unknown>;
}
