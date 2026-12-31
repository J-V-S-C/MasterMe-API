import { createHash, randomUUID } from 'node:crypto';
import type { GenerateInstructionInput, InstructionAnswerInput, InstructionGuidanceView, InstructionQuestion, InstructionQuestionView } from '../contracts/instruction.service';
import { mergeAnswerAssistance } from '../domain/assessment';
import { instructionActivity, instructionIsSelfReported, repeatsInstruction, supportsDiagramReconstruction, supportsMnemonic } from '../domain/instruction';
import { ConflictError, UnprocessableEntityError } from '../errors';
import type { InstructionGateway } from '../ports/instruction.gateway';
import type { ActivityAssessmentGateway } from '../ports/activity-assessment.gateway';
import type { InstructionRepository } from '../repositories/instruction.repository';
import type { LearningWorkspaceRepository } from '../repositories/learning-workspace.repository';
import { suggestNextAction } from '../domain/learning-cycle';

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const view = (question: InstructionQuestion): InstructionQuestionView => ({
  id: question.id, materialId: question.context.materialId, conceptId: question.context.conceptId,
  purpose: question.purpose, difficulty: question.difficulty, prompt: question.content.prompt,
  objective: question.content.objective, uncertainty: question.content.uncertainty,
  promptVersion: question.promptVersion, selfReported: instructionIsSelfReported(question.purpose),
  sourceExcerpt: question.context.sourceExcerpt, sourceOffset: question.context.sourceOffset,
  sourceExtractionJobId: question.context.extractionJobId,
  guidanceLevel: question.guidanceLevel, createdAt: question.createdAt,
});

const assistanceFor = (level: number) => mergeAnswerAssistance({
  assistanceLevel: level, solutionRevealed: level === 4,
  hintsUsed: Array.from({ length: Math.min(level, 3) }, (_, index) => `instruction-v1:hint-${index + 1}`),
});

export class InstructionService {
  public constructor(
    private readonly repository: InstructionRepository,
    private readonly generation: InstructionGateway,
    private readonly assessment: ActivityAssessmentGateway,
    private readonly evidence: LearningWorkspaceRepository,
  ) {}

  public async generate(ownerId: string, conceptId: string, input: GenerateInstructionInput) {
    const context = await this.repository.context(ownerId, conceptId, input.comparisonConceptId);
    if (input.previousQuestionId) {
      const previous = await this.repository.question(ownerId, input.previousQuestionId);
      if (previous.context.conceptId !== conceptId || previous.purpose !== input.purpose)
        throw new ConflictError('A retry must retain its objective and question purpose.');
      if (!context.previousPrompts.includes(previous.content.prompt)) context.previousPrompts.push(previous.content.prompt);
    }
    if (input.purpose === 'DIAGRAM' && !supportsDiagramReconstruction(context.sourceExcerpt))
      throw new UnprocessableEntityError('This source has no explicit diagram structure to reconstruct.');
    if (input.purpose === 'MNEMONIC' && !supportsMnemonic(context.sourceExcerpt))
      throw new UnprocessableEntityError('Choose a source with an explicit list of associations for a mnemonic.');
    const difficulty = input.difficulty ?? (context.independentSuccesses >= 2 ? 'INTERMEDIATE' : 'FOUNDATION');
    const inputHash = hash({ conceptId, purpose: input.purpose, difficulty: input.difficulty, comparisonConceptId: input.comparisonConceptId, previousQuestionId: input.previousQuestionId });
    const claim = await this.repository.claimGeneration(ownerId, input.requestId, inputHash, context, input.purpose, difficulty);
    if (claim.kind === 'REPLAY') return view(claim.question);
    try {
      const content = await this.generation.generateInstruction(context, input.purpose, difficulty);
      if (!content.applicable) throw new UnprocessableEntityError(content.reason || 'This activity is not supported by the source.');
      if (content.sourceQuotes.some((quote) => !context.sourceParts.some((part) => part.includes(quote))))
        throw new UnprocessableEntityError('The generated activity does not cite its original source.');
      if (input.purpose === 'COMPARE' && context.sourceParts.some((part) => !content.sourceQuotes.some((quote) => part.includes(quote))))
        throw new UnprocessableEntityError('A comparison must cite both studied concepts.');
      if (repeatsInstruction(content.prompt, context.previousPrompts))
        throw new UnprocessableEntityError('The generated question repeats an earlier item. Request another question.');
      if (['PREDICT', 'APPLY', 'EDGE_CASE', 'FADED_EXAMPLE', 'COMPARE'].includes(input.purpose) && !content.scenarioChange.trim())
        throw new UnprocessableEntityError('This question needs an explicit changed circumstance, not a wording change.');
      return view(await this.repository.completeGeneration(ownerId, claim.id, claim.token, content));
    } catch (error: unknown) {
      await this.repository.releaseGeneration(ownerId, claim.id, claim.token);
      throw error;
    }
  }

  public async question(ownerId: string, questionId: string) { return view(await this.repository.question(ownerId, questionId)); }

  public async guidance(ownerId: string, questionId: string, level?: number): Promise<InstructionGuidanceView | null> {
    const question = level === undefined ? await this.repository.question(ownerId, questionId) : await this.repository.reveal(ownerId, questionId, level);
    if (question.guidanceLevel === 0) return null;
    return {
      level: question.guidanceLevel, hints: question.content.hints.slice(0, Math.min(question.guidanceLevel, 3)),
      solution: question.guidanceLevel === 4 ? question.content.solution : null,
      sourceQuotes: question.content.sourceQuotes, assistance: assistanceFor(question.guidanceLevel),
    };
  }

  public async answer(ownerId: string, questionId: string, input: InstructionAnswerInput) {
    const initial = await this.repository.question(ownerId, questionId);
    const inputHash = hash({ questionId, ...input, requestId: undefined });
    const claim = await this.evidence.claimActivity(ownerId, input.requestId, inputHash);
    if (claim.kind === 'REPLAY') {
      await this.repository.saveAnswerMetadata(ownerId, questionId, claim.outcome.event.id, input.confidence);
      return claim.outcome;
    }
    const token = randomUUID();
    try {
      const question = await this.repository.claimAnswer(ownerId, initial.id, token);
      const assistance = mergeAnswerAssistance(input, assistanceFor(question.guidanceLevel), question.purpose === 'FADED_EXAMPLE' ? { assistanceLevel: 2, hintsUsed: ['instruction-v1:faded-first-step'] } : {});
      const selfReported = instructionIsSelfReported(question.purpose);
      const evaluation = selfReported ? {
        status: 'INCOMPLETE' as const, missingPremises: [], logicalBreak: null,
        feedback: question.context.locale === 'pt-BR' ? 'Registro sem nota. Leia o trecho e compare sua resposta antes de uma atividade avaliada.' : 'Unscored record. Read the passage and compare your answer before an assessed activity.',
      } : await this.assessment.evaluateActivity({
        locale: question.context.locale, activityType: instructionActivity(question.purpose),
        conceptName: question.context.conceptName, sourceExcerpt: question.context.sourceParts.join('\n\n'),
        criteria: question.content.criteria, prompt: question.content.prompt, answer: input.answer,
      });
      const outcome = await this.evidence.recordEvidence(ownerId, {
        materialId: question.context.materialId, conceptId: question.context.conceptId,
        activityType: instructionActivity(question.purpose), attemptContext: 'STUDY',
        prompt: question.content.prompt, promptVersion: question.promptVersion,
        criteria: question.content.criteria, answer: input.answer,
        status: selfReported ? 'SELF_REPORTED' : evaluation.status,
        ...assistance, diagnosis: evaluation.feedback, strength: evaluation.strength, gap: evaluation.gap,
        nextAction: evaluation.nextAction, evidenceQuote: evaluation.evidenceQuote,
        missingPremises: evaluation.missingPremises, logicalBreak: evaluation.logicalBreak,
        sourceExcerpt: question.context.sourceExcerpt, sourceOffset: question.context.sourceOffset ?? undefined,
        requestId: input.requestId, leaseToken: claim.leaseToken,
      }, selfReported ? null : suggestNextAction({ status: evaluation.status, activityType: instructionActivity(question.purpose), assisted: assistance.assisted, conceptName: question.context.conceptName }));
      await this.repository.saveAnswerMetadata(ownerId, questionId, outcome.event.id, input.confidence);
      return outcome;
    } catch (error: unknown) {
      await this.evidence.releaseActivity(ownerId, input.requestId, claim.leaseToken);
      throw error;
    } finally { await this.repository.releaseAnswer(ownerId, questionId, token); }
  }

  public async assessments(ownerId: string, evidenceId: string) {
    return { original: await this.repository.originalAssessment(ownerId, evidenceId), revisions: await this.repository.revisions(ownerId, evidenceId) };
  }

  public async reassess(ownerId: string, evidenceId: string, requestId: string, reason: string) {
    const original = await this.repository.originalAssessment(ownerId, evidenceId);
    const claim = await this.repository.claimReassessment(ownerId, evidenceId, requestId, hash({ evidenceId, reason }), reason);
    if (claim.kind === 'REPLAY') return claim.revision;
    try {
      const evaluation = await this.generation.reassess(original, reason);
      return await this.repository.completeReassessment(ownerId, claim.id, claim.token, evaluation);
    } catch (error: unknown) {
      await this.repository.releaseReassessment(ownerId, claim.id, claim.token);
      throw error;
    }
  }
}
