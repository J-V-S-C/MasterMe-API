import type { AssessmentRevision, InstructionContext, InstructionQuestion, OriginalAssessment } from '../contracts/instruction.service';
import type { Evaluation } from '../domain/assessment';
import type { InstructionContent, InstructionDifficulty, InstructionPurpose } from '../domain/instruction';

export type InstructionGenerationClaim = { kind: 'REPLAY'; question: InstructionQuestion } | { kind: 'CLAIMED'; id: string; token: string };
export type ReassessmentClaim = { kind: 'REPLAY'; revision: AssessmentRevision } | { kind: 'CLAIMED'; id: string; token: string };

export interface InstructionRepository {
  context(ownerId: string, conceptId: string, comparisonConceptId?: string): Promise<InstructionContext>;
  claimGeneration(ownerId: string, requestId: string, inputHash: string, context: InstructionContext, purpose: InstructionPurpose, difficulty: InstructionDifficulty): Promise<InstructionGenerationClaim>;
  completeGeneration(ownerId: string, id: string, token: string, content: InstructionContent): Promise<InstructionQuestion>;
  releaseGeneration(ownerId: string, id: string, token: string): Promise<void>;
  question(ownerId: string, questionId: string): Promise<InstructionQuestion>;
  reveal(ownerId: string, questionId: string, level: number): Promise<InstructionQuestion>;
  claimAnswer(ownerId: string, questionId: string, token: string): Promise<InstructionQuestion>;
  releaseAnswer(ownerId: string, questionId: string, token: string): Promise<void>;
  saveAnswerMetadata(ownerId: string, questionId: string, evidenceId: string, confidence?: number): Promise<void>;
  originalAssessment(ownerId: string, evidenceId: string): Promise<OriginalAssessment>;
  revisions(ownerId: string, evidenceId: string): Promise<AssessmentRevision[]>;
  claimReassessment(ownerId: string, evidenceId: string, requestId: string, inputHash: string, reason: string): Promise<ReassessmentClaim>;
  completeReassessment(ownerId: string, id: string, token: string, evaluation: Evaluation): Promise<AssessmentRevision>;
  releaseReassessment(ownerId: string, id: string, token: string): Promise<void>;
}
