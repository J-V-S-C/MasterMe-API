import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AssessmentRevision, InstructionContext, InstructionQuestion, OriginalAssessment } from '../../../application/contracts/instruction.service';
import type { InstructionRepository, InstructionGenerationClaim, ReassessmentClaim } from '../../../application/repositories/instruction.repository';
import type { InstructionContent, InstructionDifficulty, InstructionPurpose } from '../../../application/domain/instruction';
import type { Evaluation } from '../../../application/domain/assessment';
import { ConflictError, NotFoundError } from '../../../application/errors';
import { InstructionContentSchema, InstructionContextSchema, InstructionPurposeSchema } from '../../../schemas/instruction.schema';
import { EvaluationSchema, SupportedLocaleSchema } from '../../../schemas/masterme.schema';

const QuestionRowSchema = z.object({
  id: z.uuid(), owner_id: z.uuid(), context: InstructionContextSchema, purpose: InstructionPurposeSchema,
  difficulty: z.enum(['FOUNDATION', 'INTERMEDIATE', 'ADVANCED']), prompt_version: z.string(),
  content: InstructionContentSchema, guidance_level: z.number().int().min(0).max(4), created_at: z.date(),
});
const questionFrom = (input: unknown): InstructionQuestion => {
  const row = QuestionRowSchema.parse(input);
  return { id: row.id, ownerId: row.owner_id, context: row.context, purpose: row.purpose, difficulty: row.difficulty, promptVersion: row.prompt_version, content: row.content, guidanceLevel: row.guidance_level, createdAt: row.created_at.toISOString() };
};
const RevisionRowSchema = z.object({ id: z.uuid(), evidence_id: z.uuid(), reason: z.string(), evaluator_version: z.string(), evaluation: EvaluationSchema, created_at: z.date() });
const revisionFrom = (input: unknown): AssessmentRevision => {
  const row = RevisionRowSchema.parse(input);
  return { id: row.id, evidenceId: row.evidence_id, reason: row.reason, evaluatorVersion: row.evaluator_version, evaluation: row.evaluation, createdAt: row.created_at.toISOString() };
};

export class PostgresInstructionRepository implements InstructionRepository {
  public constructor(private readonly pool: Pool) {}

  public async context(ownerId: string, conceptId: string, comparisonConceptId?: string): Promise<InstructionContext> {
    const result = await this.pool.query<{
      id: string; material_id: string; name: string; description: string; source_excerpt: string; source_offset: number | null;
      extraction_job_id: string | null; generated_locale: string; locale: string; objective_id: string | null; objective_text: string | null;
      independent_successes: number;
    }>(`SELECT c.id,c.material_id,c.name,c.description,c.source_excerpt,c.source_offset,c.extraction_job_id,c.generated_locale,m.locale,
        o.id AS objective_id,o.objective_text,
        (SELECT count(*)::integer FROM learning_evidence e WHERE e.concept_id=c.id AND e.owner_id=$2 AND e.status='PASSED' AND NOT e.assisted AND NOT e.solution_revealed) AS independent_successes
       FROM concepts c JOIN study_materials m ON m.id=c.material_id LEFT JOIN learning_objectives o ON o.concept_id=c.id
       WHERE c.id=$1 AND m.owner_id=$2 AND (m.active_extraction_job_id IS NULL OR c.extraction_job_id=m.active_extraction_job_id)
       AND NOT EXISTS (SELECT 1 FROM concept_visibility_preferences p WHERE p.material_id=c.material_id AND p.owner_id=$2 AND p.visibility_key=c.visibility_key AND p.hidden)`, [conceptId, ownerId]);
    const concept = result.rows[0];
    if (!concept) throw new NotFoundError('Concept');
    const objective = await this.pool.query<{ id: string }>(`INSERT INTO learning_objectives(id,material_id,concept_id,objective_text,source_excerpt,source_offset,extraction_job_id,generator_version)
      VALUES($1,$2,$3,$4,$5,$6,$7,'instruction-v1-legacy-bridge') ON CONFLICT(concept_id) DO UPDATE SET concept_id=EXCLUDED.concept_id RETURNING id`,
    [randomUUID(), concept.material_id, concept.id, concept.objective_text ?? concept.description, concept.source_excerpt, concept.source_offset, concept.extraction_job_id]);
    const objectiveId = objective.rows[0]?.id;
    if (!objectiveId) throw new ConflictError('Could not load the source objective.');
    const previous = await this.pool.query<{ prompt: string }>(`SELECT content->>'prompt' AS prompt FROM instruction_questions WHERE owner_id=$1 AND concept_id=$2 AND content IS NOT NULL ORDER BY created_at DESC LIMIT 30`, [ownerId, conceptId]);
    const gaps = await this.pool.query<{ gap: string | null }>(`SELECT COALESCE(gap,logical_break,diagnosis) AS gap FROM learning_evidence e WHERE owner_id=$1 AND concept_id=$2 AND status IN ('INCOMPLETE','LOGICAL_BREAK') AND NOT EXISTS(SELECT 1 FROM evidence_contestations c WHERE c.evidence_id=e.id) ORDER BY created_at DESC LIMIT 1`, [ownerId, conceptId]);
    let comparisonName: string | null = null;
    const sourceParts = [concept.source_excerpt];
    if (comparisonConceptId) {
      if (comparisonConceptId === conceptId) throw new ConflictError('Choose two different studied concepts.');
      const comparison = await this.pool.query<{ name: string; source_excerpt: string }>(`SELECT c.name,c.source_excerpt FROM concepts c WHERE c.id=$1 AND c.material_id=$2
        AND NOT EXISTS(SELECT 1 FROM concept_visibility_preferences p WHERE p.material_id=c.material_id AND p.owner_id=$3 AND p.visibility_key=c.visibility_key AND p.hidden)
        AND EXISTS(SELECT 1 FROM study_sessions s WHERE s.concept_id=c.id AND jsonb_array_length(s.attempts)>0 UNION ALL SELECT 1 FROM learning_evidence e WHERE e.owner_id=$3 AND e.concept_id=c.id AND e.status<>'SELF_REPORTED')`, [comparisonConceptId, concept.material_id, ownerId]);
      const encountered = await this.pool.query(`SELECT 1 FROM study_sessions WHERE concept_id=$1 AND jsonb_array_length(attempts)>0 UNION ALL SELECT 1 FROM learning_evidence WHERE owner_id=$2 AND concept_id=$1 AND status<>'SELF_REPORTED' LIMIT 1`, [conceptId, ownerId]);
      if (!comparison.rows[0] || !encountered.rows.length) throw new ConflictError('Compare only two concepts you have already attempted in this material.');
      comparisonName = comparison.rows[0].name;
      sourceParts.push(comparison.rows[0].source_excerpt);
    }
    return {
      materialId: concept.material_id, conceptId, conceptName: concept.name, objectiveId,
      objective: concept.objective_text ?? concept.description, sourceExcerpt: concept.source_excerpt,
      sourceOffset: concept.source_offset, extractionJobId: concept.extraction_job_id,
      locale: SupportedLocaleSchema.parse(concept.generated_locale === 'und' ? concept.locale : concept.generated_locale),
      comparisonConceptId: comparisonConceptId ?? null, comparisonName, sourceParts,
      previousPrompts: previous.rows.map((row) => row.prompt), previousGap: gaps.rows[0]?.gap ?? null, independentSuccesses: concept.independent_successes,
    };
  }

  public async claimGeneration(ownerId: string, requestId: string, inputHash: string, context: InstructionContext, purpose: InstructionPurpose, difficulty: InstructionDifficulty): Promise<InstructionGenerationClaim> {
    const token = randomUUID();
    const inserted = await this.pool.query<{ id: string }>(`INSERT INTO instruction_questions(id,owner_id,material_id,concept_id,request_id,input_hash,context,purpose,difficulty,generation_token,generation_expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,now()+interval '10 minutes') ON CONFLICT(owner_id,request_id) DO NOTHING RETURNING id`,
    [randomUUID(), ownerId, context.materialId, context.conceptId, requestId, inputHash, JSON.stringify(context), purpose, difficulty, token]);
    if (inserted.rows[0]) return { kind: 'CLAIMED', id: inserted.rows[0].id, token };
    const existing = await this.pool.query<{ id: string; input_hash: string; content: unknown }>('SELECT * FROM instruction_questions WHERE owner_id=$1 AND request_id=$2', [ownerId, requestId]);
    const row = existing.rows[0];
    if (!row || row.input_hash !== inputHash) throw new ConflictError('This request ID already belongs to another activity.');
    if (row.content) return { kind: 'REPLAY', question: questionFrom(row) };
    const reclaimed = await this.pool.query(`UPDATE instruction_questions SET generation_token=$3,generation_expires_at=now()+interval '10 minutes' WHERE id=$1 AND owner_id=$2 AND content IS NULL AND (generation_token IS NULL OR generation_expires_at<now()) RETURNING id`, [row.id, ownerId, token]);
    if (!reclaimed.rows.length) throw new ConflictError('This question is being prepared in another request.');
    return { kind: 'CLAIMED', id: row.id, token };
  }

  public async completeGeneration(ownerId: string, id: string, token: string, content: InstructionContent) {
    const result = await this.pool.query(`UPDATE instruction_questions SET content=$4::jsonb,generation_token=NULL,generation_expires_at=NULL WHERE id=$1 AND owner_id=$2 AND generation_token=$3 AND generation_expires_at>now() AND content IS NULL RETURNING *`, [id, ownerId, token, JSON.stringify(content)]);
    if (!result.rows[0]) throw new ConflictError('Question generation changed. Reload before retrying.');
    return questionFrom(result.rows[0]);
  }
  public async releaseGeneration(ownerId: string, id: string, token: string): Promise<void> {
    await this.pool.query('UPDATE instruction_questions SET generation_token=NULL,generation_expires_at=NULL WHERE id=$1 AND owner_id=$2 AND generation_token=$3 AND content IS NULL', [id, ownerId, token]);
  }
  public async question(ownerId: string, questionId: string): Promise<InstructionQuestion> {
    const result = await this.pool.query('SELECT * FROM instruction_questions WHERE id=$1 AND owner_id=$2 AND content IS NOT NULL', [questionId, ownerId]);
    if (!result.rows[0]) throw new NotFoundError('Question');
    return questionFrom(result.rows[0]);
  }
  public async reveal(ownerId: string, questionId: string, level: number) {
    await this.question(ownerId, questionId);
    const result = await this.pool.query(`UPDATE instruction_questions SET guidance_level=GREATEST(guidance_level,$3::smallint) WHERE id=$1 AND owner_id=$2 AND (answer_token IS NULL OR answer_expires_at<now()) RETURNING *`, [questionId, ownerId, level]);
    if (!result.rows[0]) throw new ConflictError('An answer is being evaluated. Try opening guidance after it finishes.');
    return questionFrom(result.rows[0]);
  }
  public async claimAnswer(ownerId: string, questionId: string, token: string) {
    const result = await this.pool.query(`UPDATE instruction_questions SET answer_token=$3,answer_expires_at=now()+interval '10 minutes' WHERE id=$1 AND owner_id=$2 AND content IS NOT NULL AND (answer_token IS NULL OR answer_expires_at<now()) RETURNING *`, [questionId, ownerId, token]);
    if (!result.rows[0]) throw new ConflictError('Another answer is being evaluated for this question.');
    return questionFrom(result.rows[0]);
  }
  public async releaseAnswer(ownerId: string, questionId: string, token: string): Promise<void> {
    await this.pool.query('UPDATE instruction_questions SET answer_token=NULL,answer_expires_at=NULL WHERE id=$1 AND owner_id=$2 AND answer_token=$3', [questionId, ownerId, token]);
  }
  public async saveAnswerMetadata(ownerId: string, questionId: string, evidenceId: string, confidence?: number): Promise<void> {
    const result = await this.pool.query(`INSERT INTO instruction_answer_metadata(evidence_id,owner_id,material_id,question_id,confidence)
      SELECT e.id,e.owner_id,e.material_id,q.id,$4 FROM learning_evidence e JOIN instruction_questions q ON q.owner_id=e.owner_id AND q.material_id=e.material_id AND q.concept_id=e.concept_id
      WHERE e.id=$1 AND e.owner_id=$2 AND q.id=$3 ON CONFLICT(evidence_id) DO NOTHING RETURNING evidence_id`, [evidenceId, ownerId, questionId, confidence ?? null]);
    if (!result.rowCount) {
      const existing = await this.pool.query('SELECT 1 FROM instruction_answer_metadata WHERE evidence_id=$1 AND owner_id=$2 AND question_id=$3', [evidenceId, ownerId, questionId]);
      if (!existing.rows.length) throw new NotFoundError('Answer');
    }
  }

  public async originalAssessment(ownerId: string, evidenceId: string): Promise<OriginalAssessment> {
    const result = await this.pool.query<{
      id: string; material_id: string; concept_id: string | null; concept_name: string; locale: unknown; activity_type: unknown; prompt: string; criteria: unknown; source_excerpt: string; answer: string;
      status: unknown; missing_premises: unknown; logical_break: string | null; diagnosis: string; strength: string | null; gap: string | null; next_action: string | null; evidence_quote: string | null; created_at: Date;
    }>(`SELECT e.*,COALESCE(c.name,m.title) AS concept_name,m.locale,
      CASE WHEN q.context IS NOT NULL THEN array_to_string(ARRAY(SELECT jsonb_array_elements_text(q.context->'sourceParts')),E'\\n\\n') ELSE e.source_excerpt END AS source_excerpt
      FROM learning_evidence e JOIN study_materials m ON m.id=e.material_id LEFT JOIN concepts c ON c.id=e.concept_id
      LEFT JOIN instruction_answer_metadata a ON a.evidence_id=e.id AND a.owner_id=e.owner_id
      LEFT JOIN instruction_questions q ON q.id=a.question_id AND q.owner_id=e.owner_id
      WHERE e.id=$1 AND e.owner_id=$2 AND e.status IN ('PASSED','INCOMPLETE','LOGICAL_BREAK') AND e.activity_type<>'RELATION'`, [evidenceId, ownerId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundError('Assessment');
    return {
      id: row.id, materialId: row.material_id, conceptId: row.concept_id, conceptName: row.concept_name,
      locale: SupportedLocaleSchema.parse(row.locale), activityType: z.enum(['COMPREHENSION','REASONING','APPLICATION','RETENTION']).parse(row.activity_type),
      prompt: row.prompt, criteria: z.array(z.string()).parse(row.criteria), sourceExcerpt: row.source_excerpt, answer: row.answer,
      evaluation: EvaluationSchema.parse({ status: row.status, missingPremises: row.missing_premises, logicalBreak: row.logical_break, feedback: row.diagnosis, strength: row.strength ?? undefined, gap: row.gap, nextAction: row.next_action ?? undefined, evidenceQuote: row.evidence_quote }),
      createdAt: row.created_at.toISOString(),
    };
  }
  public async revisions(ownerId: string, evidenceId: string) {
    await this.originalAssessment(ownerId, evidenceId);
    const result = await this.pool.query('SELECT * FROM assessment_revisions WHERE owner_id=$1 AND evidence_id=$2 AND evaluation IS NOT NULL ORDER BY created_at,id', [ownerId, evidenceId]);
    return result.rows.map(revisionFrom);
  }
  public async claimReassessment(ownerId: string, evidenceId: string, requestId: string, inputHash: string, reason: string): Promise<ReassessmentClaim> {
    const original = await this.originalAssessment(ownerId, evidenceId);
    const token = randomUUID();
    const result = await this.pool.query<{ id: string }>(`INSERT INTO assessment_revisions(id,owner_id,material_id,evidence_id,request_id,input_hash,reason,lease_token,lease_expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '10 minutes') ON CONFLICT(owner_id,request_id) DO NOTHING RETURNING id`, [randomUUID(), ownerId, original.materialId, evidenceId, requestId, inputHash, reason, token]);
    if (result.rows[0]) return { kind: 'CLAIMED', id: result.rows[0].id, token };
    const existing = await this.pool.query<{ id: string; input_hash: string; evaluation: unknown }>('SELECT * FROM assessment_revisions WHERE owner_id=$1 AND request_id=$2', [ownerId, requestId]);
    const row = existing.rows[0];
    if (!row || row.input_hash !== inputHash) throw new ConflictError('This reassessment request ID has different content.');
    if (row.evaluation) return { kind: 'REPLAY', revision: revisionFrom(row) };
    const updated = await this.pool.query(`UPDATE assessment_revisions SET lease_token=$3,lease_expires_at=now()+interval '10 minutes' WHERE id=$1 AND owner_id=$2 AND evaluation IS NULL AND (lease_token IS NULL OR lease_expires_at<now()) RETURNING id`, [row.id, ownerId, token]);
    if (!updated.rows.length) throw new ConflictError('This answer is being reassessed in another request.');
    return { kind: 'CLAIMED', id: row.id, token };
  }
  public async completeReassessment(ownerId: string, id: string, token: string, evaluation: Evaluation) {
    const result = await this.pool.query(`UPDATE assessment_revisions SET evaluation=$4::jsonb,lease_token=NULL,lease_expires_at=NULL WHERE id=$1 AND owner_id=$2 AND lease_token=$3 AND lease_expires_at>now() AND evaluation IS NULL RETURNING *`, [id, ownerId, token, JSON.stringify(evaluation)]);
    if (!result.rows[0]) throw new ConflictError('The reassessment lease changed. Reload before retrying.');
    return revisionFrom(result.rows[0]);
  }
  public async releaseReassessment(ownerId: string, id: string, token: string): Promise<void> {
    await this.pool.query('UPDATE assessment_revisions SET lease_token=NULL,lease_expires_at=NULL WHERE id=$1 AND owner_id=$2 AND lease_token=$3 AND evaluation IS NULL', [id, ownerId, token]);
  }
}
