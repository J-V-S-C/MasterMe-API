import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { CardHistory, CardReveal, CardReviewResult, CardRevisionInput, CardSourceContext, ReviewQueue, ReviewQueueItem, ReviewStats, StudyCard, StudyCardContent } from '../../../application/contracts/study-memory.service';
import type { StudyMemoryRepository } from '../../../application/repositories/study-memory.repository';
import { CARD_REVIEW_POLICY_VERSION, InvalidStudyCardError, canonicalCardText, cardFront, scheduleCardRating, validateStudyCard, type CardRating } from '../../../application/domain/study-memory';
import { ConflictError, NotFoundError, UnprocessableEntityError } from '../../../application/errors';
import { CardRatingSchema, StudyCardStateSchema, StudyCardTypeSchema } from '../../../schemas/study-memory.schema';

const CardRowSchema = z.object({
  id: z.uuid(), owner_id: z.uuid(), material_id: z.uuid(), unit_id: z.uuid().nullable(), unit_required: z.boolean(),
  state: StudyCardStateSchema, version: z.number().int(), type: StudyCardTypeSchema,
  prompt: z.string(), answer: z.string(), source_excerpt: z.string(), source_offset: z.number().int(), source_version: z.uuid().nullable(),
  due_at: z.coerce.date().nullable(), created_at: z.coerce.date(), updated_at: z.coerce.date(),
});
type CardRow = z.infer<typeof CardRowSchema>;
const ReviewRowSchema = z.object({ id: z.uuid(), card_id: z.uuid(), card_version: z.number().int(), rating: CardRatingSchema, interval_days: z.number().int(), due_at: z.coerce.date(), policy_version: z.string(), reveal_id: z.uuid(), request_id: z.uuid() });
type ReviewRow = z.infer<typeof ReviewRowSchema>;
const selectCard = `SELECT c.id,c.owner_id,c.material_id,c.unit_id,c.unit_required,c.state,c.version,c.created_at,c.updated_at,
  v.type,v.prompt,v.answer,v.source_excerpt,v.source_offset,v.source_version,s.due_at
  FROM study_cards c JOIN study_card_versions v ON v.card_id=c.id AND v.version=c.version
  LEFT JOIN study_card_schedules s ON s.card_id=c.id`;

export class PostgresStudyMemoryRepository implements StudyMemoryRepository {
  public constructor(private readonly pool: Pool, private readonly hiddenConceptIds: (ownerId: string) => Promise<Set<string>> = async () => new Set(), private readonly clock: () => Date = () => new Date()) {}

  public async source(ownerId: string, materialId: string, unitId?: string, maxChars = 20_000): Promise<CardSourceContext> {
    const result = await this.pool.query(`SELECT m.id,m.locale,m.active_extraction_job_id,
      COALESCE(u.start_offset,0) AS start_offset,u.end_offset,m.content
      FROM study_materials m LEFT JOIN material_units u ON u.id=$3::uuid AND u.material_id=m.id
      WHERE m.id=$1 AND m.owner_id=$2 AND ($3::uuid IS NULL OR u.id IS NOT NULL)`, [materialId, ownerId, unitId ?? null]);
    const raw = result.rows[0];
    if (!raw) throw new NotFoundError(unitId ? 'Seção' : 'Material');
    const row = z.object({ id: z.uuid(), locale: z.enum(['pt-BR', 'en-US']), active_extraction_job_id: z.uuid().nullable(), start_offset: z.number().int(), end_offset: z.number().int().nullable(), content: z.string() }).parse(raw);
    // Editorial anchors use JavaScript UTF-16 offsets, not PostgreSQL character indexes.
    const content = unitId ? row.content.slice(row.start_offset, row.end_offset ?? row.content.length) : row.content;
    if (content.length > maxChars) throw new UnprocessableEntityError('Escolha uma seção com até 20.000 caracteres para criar um pequeno conjunto de cartões.');
    if (content.trim().length < 40) throw new UnprocessableEntityError('A seção precisa de conteúdo suficiente para apoiar os cartões.');
    return { materialId, unitId: unitId ?? null, locale: row.locale, sourceVersion: row.active_extraction_job_id, content, startOffset: row.start_offset };
  }

  public async list(ownerId: string, materialId: string, unitId?: string): Promise<StudyCard[]> {
    await this.requireMaterial(ownerId, materialId);
    if (unitId && !(await this.pool.query('SELECT 1 FROM material_units WHERE id=$1 AND material_id=$2', [unitId, materialId])).rowCount) throw new NotFoundError('Seção');
    const result = await this.pool.query(`${selectCard} WHERE c.owner_id=$1 AND c.material_id=$2 AND c.state<>'DELETED' AND ($3::uuid IS NULL OR c.unit_id=$3) ORDER BY c.created_at,c.id LIMIT 500`, [ownerId, materialId, unitId ?? null]);
    return result.rows.map((row) => this.card(CardRowSchema.parse(row)));
  }

  public async create(ownerId: string, source: CardSourceContext, content: StudyCardContent, generatorVersion: string, activate = false): Promise<StudyCard> {
    return this.transaction(async (client) => {
      await this.assertSource(client, ownerId, source);
      return this.insertCard(client, ownerId, source, content, generatorVersion, activate);
    });
  }

  public async claimGeneration(ownerId: string, requestId: string, inputHash: string): Promise<{ kind: 'CLAIMED'; leaseToken: string } | { kind: 'REPLAY'; cards: StudyCard[] }> {
    const token = randomUUID();
    const result = await this.pool.query(`INSERT INTO study_card_generations(owner_id,request_id,input_hash,status,lease_token,lease_expires_at)
      VALUES ($1,$2,$3,'PENDING',$4,now()+interval '10 minutes')
      ON CONFLICT(owner_id,request_id) DO UPDATE SET lease_token=CASE WHEN study_card_generations.status='PENDING' AND study_card_generations.lease_expires_at<now() THEN $4 ELSE study_card_generations.lease_token END,
      lease_expires_at=CASE WHEN study_card_generations.status='PENDING' AND study_card_generations.lease_expires_at<now() THEN now()+interval '10 minutes' ELSE study_card_generations.lease_expires_at END
      RETURNING input_hash,status,lease_token,card_ids`, [ownerId, requestId, inputHash, token]);
    const row = z.object({ input_hash: z.string(), status: z.enum(['PENDING', 'DONE']), lease_token: z.uuid(), card_ids: z.array(z.uuid()) }).parse(result.rows[0]);
    if (row.input_hash !== inputHash) throw new ConflictError('Identificador de geração reutilizado com outra seção ou quantidade.');
    if (row.status === 'DONE') {
      const cards = await this.pool.query(`${selectCard} WHERE c.owner_id=$1 AND c.id=ANY($2::uuid[]) ORDER BY array_position($2::uuid[],c.id)`, [ownerId, row.card_ids]);
      return { kind: 'REPLAY', cards: cards.rows.map((card) => this.card(CardRowSchema.parse(card))) };
    }
    if (row.lease_token !== token) throw new ConflictError('Estes cartões estão sendo gerados em outra solicitação.');
    return { kind: 'CLAIMED', leaseToken: token };
  }

  public async completeGeneration(ownerId: string, requestId: string, leaseToken: string, source: CardSourceContext, content: StudyCardContent[]): Promise<StudyCard[]> {
    return this.transaction(async (client) => {
      const claim = await client.query("SELECT 1 FROM study_card_generations WHERE owner_id=$1 AND request_id=$2 AND lease_token=$3 AND status='PENDING' AND lease_expires_at>now() FOR UPDATE", [ownerId, requestId, leaseToken]);
      if (!claim.rowCount) throw new ConflictError('A geração expirou ou já foi concluída.');
      await this.assertSource(client, ownerId, source);
      const cards: StudyCard[] = [];
      for (const item of content) cards.push(await this.insertCard(client, ownerId, source, item, 'study-cards-v1'));
      await client.query("UPDATE study_card_generations SET status='DONE',card_ids=$4::uuid[],material_id=$5 WHERE owner_id=$1 AND request_id=$2 AND lease_token=$3", [ownerId, requestId, leaseToken, cards.map((card) => card.id), source.materialId]);
      return cards;
    });
  }

  public async releaseGeneration(ownerId: string, requestId: string, leaseToken: string): Promise<void> {
    await this.pool.query("DELETE FROM study_card_generations WHERE owner_id=$1 AND request_id=$2 AND lease_token=$3 AND status='PENDING'", [ownerId, requestId, leaseToken]);
  }

  public async revise(ownerId: string, cardId: string, input: CardRevisionInput): Promise<StudyCard> {
    return this.transaction(async (client) => {
      const row = await this.ownedCard(client, ownerId, cardId, true);
      if (row.version !== input.expectedVersion) throw new ConflictError('O cartão mudou. Recarregue antes de editar.');
      if (row.state === 'DELETED') throw new ConflictError('O cartão foi removido. O histórico continua disponível.');
      const prompt = input.prompt ?? row.prompt;
      const answer = input.answer ?? row.answer;
      const state = input.state ?? row.state;
      this.validateContent(row.type, prompt, answer, row.source_excerpt);
      if (state === 'ACTIVE' && row.unit_required && !row.unit_id) throw new ConflictError('A seção de origem foi removida.');
      if (prompt === row.prompt && answer === row.answer && state === row.state) return this.card(row);
      const version = row.version + 1;
      const hash = this.contentHash(row.type, prompt, answer, row.source_version);
      await this.ensureUnique(client, ownerId, row.material_id, row.unit_id, hash, cardId);
      await client.query(`INSERT INTO study_card_versions(card_id,owner_id,material_id,version,state,type,prompt,answer,source_excerpt,source_offset,source_version,content_hash,generator_version)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'student-edit-v1')`, [cardId, ownerId, row.material_id, version, state, row.type, prompt, answer, row.source_excerpt, row.source_offset, row.source_version, hash]);
      await client.query('UPDATE study_cards SET version=$3,state=$4,updated_at=now() WHERE id=$1 AND owner_id=$2', [cardId, ownerId, version, state]);
      if (state === 'ACTIVE') {
        await client.query(`INSERT INTO study_card_schedules(card_id,owner_id,due_at,status) VALUES ($1,$2,$3,'SCHEDULED')
          ON CONFLICT(card_id) DO UPDATE SET due_at=$3,interval_days=1,review_count=0,status='SCHEDULED',updated_at=$3`, [cardId, ownerId, this.clock()]);
      } else await client.query("UPDATE study_card_schedules SET status='CANCELLED',updated_at=now() WHERE card_id=$1 AND owner_id=$2", [cardId, ownerId]);
      return this.card(await this.ownedCard(client, ownerId, cardId));
    });
  }

  public async history(ownerId: string, cardId: string): Promise<CardHistory> {
    await this.ownedCard(this.pool, ownerId, cardId);
    const [versions, reveals, reviews] = await Promise.all([
      this.pool.query('SELECT version,state,type,prompt,answer,source_excerpt,source_offset,created_at FROM study_card_versions WHERE card_id=$1 AND owner_id=$2 ORDER BY version', [cardId, ownerId]),
      this.pool.query('SELECT id,card_version,typed_answer,created_at FROM study_card_reveals WHERE card_id=$1 AND owner_id=$2 ORDER BY created_at,id', [cardId, ownerId]),
      this.pool.query('SELECT * FROM study_card_reviews WHERE card_id=$1 AND owner_id=$2 ORDER BY created_at,id', [cardId, ownerId]),
    ]);
    return {
      versions: versions.rows.map((raw) => {
        const row = z.object({ version: z.number().int(), state: StudyCardStateSchema, type: StudyCardTypeSchema, prompt: z.string(), answer: z.string(), source_excerpt: z.string(), source_offset: z.number().int(), created_at: z.coerce.date() }).parse(raw);
        return { version: row.version, state: row.state, type: row.type, prompt: row.prompt, answer: row.answer, sourceExcerpt: row.source_excerpt, sourceOffset: row.source_offset, createdAt: row.created_at.toISOString() };
      }),
      reveals: reveals.rows.map((raw) => {
        const row = z.object({ id: z.uuid(), card_version: z.number().int(), typed_answer: z.string().nullable(), created_at: z.coerce.date() }).parse(raw);
        return { id: row.id, cardVersion: row.card_version, answer: row.typed_answer, createdAt: row.created_at.toISOString() };
      }),
      reviews: reviews.rows.map((row) => this.review(ReviewRowSchema.parse(row))),
    };
  }

  public async reveal(ownerId: string, cardId: string, requestId: string, expectedVersion: number, answer?: string): Promise<CardReveal> {
    return this.transaction(async (client) => {
      const card = await this.ownedCard(client, ownerId, cardId, true);
      const previous = await client.query('SELECT * FROM study_card_reveals WHERE owner_id=$1 AND request_id=$2', [ownerId, requestId]);
      if (previous.rows[0]) {
        const row = z.object({ id: z.uuid(), card_id: z.uuid(), card_version: z.number().int(), typed_answer: z.string().nullable() }).parse(previous.rows[0]);
        if (row.card_id !== cardId || row.card_version !== expectedVersion || row.typed_answer !== (answer ?? null)) throw new ConflictError('Identificador de revelação reutilizado com outra tentativa.');
        return this.revealView(client, ownerId, cardId, row.id, row.card_version);
      }
      if (card.version !== expectedVersion) throw new ConflictError('O cartão mudou. Abra a versão atual antes de revelar.');
      if (card.state !== 'ACTIVE' || (card.unit_required && !card.unit_id)) throw new ConflictError('Ative um cartão com fonte disponível antes de revisar.');
      const reviewId = randomUUID();
      await client.query('INSERT INTO study_card_reveals(id,owner_id,card_id,card_version,request_id,typed_answer) VALUES ($1,$2,$3,$4,$5,$6)', [reviewId, ownerId, cardId, card.version, requestId, answer ?? null]);
      return this.revealView(client, ownerId, cardId, reviewId, card.version);
    });
  }

  public async rate(ownerId: string, cardId: string, requestId: string, reviewId: string, rating: CardRating): Promise<CardReviewResult> {
    return this.transaction(async (client) => {
      const card = await this.ownedCard(client, ownerId, cardId, true);
      const replay = await client.query('SELECT * FROM study_card_reviews WHERE owner_id=$1 AND (request_id=$2 OR reveal_id=$3) ORDER BY created_at LIMIT 1', [ownerId, requestId, reviewId]);
      if (replay.rows[0]) {
        const previous = ReviewRowSchema.parse(replay.rows[0]);
        if (previous.card_id !== cardId || previous.reveal_id !== reviewId || previous.rating !== rating) throw new ConflictError('Esta revelação já recebeu outra avaliação.');
        return this.review(previous);
      }
      const reveals = await client.query('SELECT card_version FROM study_card_reveals WHERE id=$1 AND owner_id=$2 AND card_id=$3', [reviewId, ownerId, cardId]);
      if (!reveals.rows[0]) throw new NotFoundError('Revelação');
      const revealedVersion = z.object({ card_version: z.number().int() }).parse(reveals.rows[0]).card_version;
      if (revealedVersion !== card.version) throw new ConflictError('O cartão foi editado. Revele a nova versão antes de avaliar.');
      if (card.state !== 'ACTIVE' || (card.unit_required && !card.unit_id)) throw new ConflictError('Este cartão não está disponível para revisão.');
      const schedules = await client.query('SELECT review_count FROM study_card_schedules WHERE card_id=$1 AND owner_id=$2 FOR UPDATE', [cardId, ownerId]);
      const count = schedules.rows[0] ? z.object({ review_count: z.number().int() }).parse(schedules.rows[0]).review_count : 0;
      const at = this.clock();
      const next = scheduleCardRating(rating, count, at);
      const id = randomUUID();
      const saved = await client.query(`INSERT INTO study_card_reviews(id,owner_id,card_id,card_version,reveal_id,request_id,rating,interval_days,due_at,policy_version,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`, [id, ownerId, cardId, card.version, reviewId, requestId, rating, next.intervalDays, next.dueAt, CARD_REVIEW_POLICY_VERSION, at]);
      await client.query(`INSERT INTO study_card_schedules(card_id,owner_id,due_at,interval_days,review_count,status,policy_version)
        VALUES ($1,$2,$3,$4,$5,'SCHEDULED',$6) ON CONFLICT(card_id) DO UPDATE SET due_at=$3,interval_days=$4,review_count=$5,status='SCHEDULED',policy_version=$6,updated_at=now()`, [cardId, ownerId, next.dueAt, next.intervalDays, next.reviewCount, CARD_REVIEW_POLICY_VERSION]);
      return this.review(ReviewRowSchema.parse(saved.rows[0]));
    });
  }

  public async queue(ownerId: string, timezone: string, limit: number, dailyLimit: number, at: Date): Promise<ReviewQueue> {
    const hidden = [...await this.hiddenConceptIds(ownerId)];
    const [cards, objectives, done] = await Promise.all([
      this.pool.query(`SELECT c.id,c.material_id,c.unit_id,c.version,v.type,v.prompt,s.due_at,m.title,count(*) OVER() AS total
        FROM study_card_schedules s JOIN study_cards c ON c.id=s.card_id AND c.owner_id=s.owner_id
        JOIN study_card_versions v ON v.card_id=c.id AND v.version=c.version JOIN study_materials m ON m.id=c.material_id AND m.owner_id=c.owner_id
        WHERE s.owner_id=$1 AND s.status='SCHEDULED' AND c.state='ACTIVE' AND s.due_at<=$2 AND (NOT c.unit_required OR c.unit_id IS NOT NULL)
        ORDER BY s.due_at,c.id LIMIT $3`, [ownerId, at, limit]),
      this.pool.query(`SELECT r.id,r.material_id,r.concept_id,r.due_at,m.title,c.name,o.id AS objective_id,count(*) OVER() AS total
        FROM review_schedules r JOIN study_materials m ON m.id=r.material_id AND m.owner_id=r.owner_id
        JOIN concepts c ON c.id=r.concept_id AND c.material_id=m.id LEFT JOIN learning_objectives o ON o.concept_id=c.id
        WHERE r.owner_id=$1 AND r.status='SCHEDULED' AND r.due_at<=$2 AND NOT(r.concept_id=ANY($3::uuid[]))
        ORDER BY r.due_at,r.id LIMIT $4`, [ownerId, at, hidden, limit]),
      this.pool.query(`SELECT
        (SELECT count(*) FROM study_card_reviews WHERE owner_id=$1 AND created_at >= (($2::timestamptz AT TIME ZONE $3)::date AT TIME ZONE $3) AND created_at < ((($2::timestamptz AT TIME ZONE $3)::date+1) AT TIME ZONE $3)) +
        (SELECT count(*) FROM learning_evidence WHERE owner_id=$1 AND attempt_context='REVIEW' AND status NOT IN ('SELF_REPORTED','CONTESTED') AND created_at >= (($2::timestamptz AT TIME ZONE $3)::date AT TIME ZONE $3) AND created_at < ((($2::timestamptz AT TIME ZONE $3)::date+1) AT TIME ZONE $3)) AS total`, [ownerId, at, timezone]),
    ]);
    const remainingToday = Math.max(0, dailyLimit - z.coerce.number().int().parse(done.rows[0]?.total));
    const cardRows = cards.rows.map((row) => z.object({ id: z.uuid(), material_id: z.uuid(), unit_id: z.uuid().nullable(), version: z.number().int(), type: StudyCardTypeSchema, prompt: z.string(), due_at: z.coerce.date(), title: z.string(), total: z.coerce.number().int() }).parse(row));
    const objectiveRows = objectives.rows.map((row) => z.object({ id: z.uuid(), material_id: z.uuid(), concept_id: z.uuid(), due_at: z.coerce.date(), title: z.string(), name: z.string(), objective_id: z.uuid().nullable(), total: z.coerce.number().int() }).parse(row));
    const items: ReviewQueueItem[] = [
      ...cardRows.map((row): ReviewQueueItem => ({ kind: 'CARD', id: row.id, materialId: row.material_id, materialTitle: row.title, unitId: row.unit_id, cardVersion: row.version, cardType: row.type, front: cardFront(row.type, row.prompt), dueAt: row.due_at.toISOString() })),
      ...objectiveRows.map((row): ReviewQueueItem => ({ kind: 'OBJECTIVE', id: row.id, materialId: row.material_id, materialTitle: row.title, conceptId: row.concept_id, conceptName: row.name, objectiveId: row.objective_id, dueAt: row.due_at.toISOString() })),
    ];
    items.sort((left, right) => left.dueAt.localeCompare(right.dueAt) || left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id));
    return { items: items.slice(0, Math.min(limit, remainingToday)), totalDue: (cardRows[0]?.total ?? 0) + (objectiveRows[0]?.total ?? 0), remainingToday, policyVersion: CARD_REVIEW_POLICY_VERSION };
  }

  public async stats(ownerId: string, timezone: string, at: Date): Promise<ReviewStats> {
    const result = await this.pool.query(
      `SELECT
        (SELECT count(*) FROM study_cards WHERE owner_id=$1 AND state='ACTIVE') AS active_cards,
        (SELECT count(*) FROM study_card_schedules s JOIN study_cards c ON c.id=s.card_id AND c.owner_id=s.owner_id
          WHERE s.owner_id=$1 AND s.status='SCHEDULED' AND c.state='ACTIVE' AND s.due_at<=$2) AS due_now,
        (SELECT count(*) FROM study_card_reviews
          WHERE owner_id=$1 AND created_at >= (($2::timestamptz AT TIME ZONE $3)::date AT TIME ZONE $3)
            AND created_at < ((($2::timestamptz AT TIME ZONE $3)::date+1) AT TIME ZONE $3)) AS reviewed_today,
        (SELECT count(*) FROM study_card_schedules s JOIN study_cards c ON c.id=s.card_id AND c.owner_id=s.owner_id
          WHERE s.owner_id=$1 AND s.status='SCHEDULED' AND c.state='ACTIVE' AND s.interval_days>=14) AS long_term_cards,
        (SELECT count(DISTINCT material_id) FROM study_cards WHERE owner_id=$1 AND state='ACTIVE') AS books_with_cards`,
      [ownerId, at, timezone],
    );
    const row = z.object({
      active_cards: z.coerce.number().int(),
      due_now: z.coerce.number().int(),
      reviewed_today: z.coerce.number().int(),
      long_term_cards: z.coerce.number().int(),
      books_with_cards: z.coerce.number().int(),
    }).parse(result.rows[0]);
    return {
      activeCards: row.active_cards,
      dueNow: row.due_now,
      reviewedToday: row.reviewed_today,
      longTermCards: row.long_term_cards,
      booksWithCards: row.books_with_cards,
    };
  }

  public async reminder(ownerId: string, cardId: string, action: 'POSTPONE' | 'SKIP', days: number, at: Date): Promise<{ cardId: string; dueAt: string; status: string }> {
    return this.transaction(async (client) => {
      await this.ownedCard(client, ownerId, cardId, true);
      const result = await client.query('SELECT due_at,status FROM study_card_schedules WHERE card_id=$1 AND owner_id=$2 FOR UPDATE', [cardId, ownerId]);
      if (!result.rows[0]) throw new NotFoundError('Revisão');
      const schedule = z.object({ due_at: z.coerce.date(), status: z.enum(['SCHEDULED', 'CANCELLED']) }).parse(result.rows[0]);
      if (schedule.status === 'CANCELLED' || (action === 'POSTPONE' && schedule.due_at > at)) return { cardId, dueAt: schedule.due_at.toISOString(), status: schedule.status };
      const dueAt = action === 'POSTPONE' ? new Date(at.getTime() + days * 86_400_000) : schedule.due_at;
      const status = action === 'SKIP' ? 'CANCELLED' : 'SCHEDULED';
      await client.query('UPDATE study_card_schedules SET due_at=$3,status=$4,updated_at=now() WHERE card_id=$1 AND owner_id=$2', [cardId, ownerId, dueAt, status]);
      return { cardId, dueAt: dueAt.toISOString(), status };
    });
  }

  private async assertSource(client: PoolClient, ownerId: string, source: CardSourceContext): Promise<void> {
    const result = await client.query('SELECT content,active_extraction_job_id FROM study_materials WHERE id=$1 AND owner_id=$2 FOR SHARE', [source.materialId, ownerId]);
    if (!result.rows[0]) throw new NotFoundError('Material');
    const material = z.object({ content: z.string(), active_extraction_job_id: z.uuid().nullable() }).parse(result.rows[0]);
    if (material.active_extraction_job_id !== source.sourceVersion || material.content.slice(source.startOffset, source.startOffset + source.content.length) !== source.content)
      throw new ConflictError('A fonte mudou durante a geração. Abra a seção atual e tente novamente.');
    if (source.unitId && !(await client.query('SELECT 1 FROM material_units WHERE id=$1 AND material_id=$2', [source.unitId, source.materialId])).rowCount) throw new NotFoundError('Seção');
  }

  private async requireMaterial(ownerId: string, materialId: string): Promise<void> {
    if (!(await this.pool.query('SELECT 1 FROM study_materials WHERE id=$1 AND owner_id=$2', [materialId, ownerId])).rowCount) throw new NotFoundError('Material');
  }

  private async insertCard(client: PoolClient, ownerId: string, source: CardSourceContext, content: StudyCardContent, generatorVersion: string, activate = false): Promise<StudyCard> {
    const id = randomUUID();
    const state = activate ? 'ACTIVE' : 'DRAFT';
    const hash = this.contentHash(content.type, content.prompt, content.answer, source.sourceVersion);
    await this.ensureUnique(client, ownerId, source.materialId, source.unitId, hash);
    await client.query('INSERT INTO study_cards(id,owner_id,material_id,unit_id,unit_required,state,version) VALUES ($1,$2,$3,$4,$5,$6,1)', [id, ownerId, source.materialId, source.unitId, source.unitId !== null, state]);
    await client.query(`INSERT INTO study_card_versions(card_id,owner_id,material_id,version,state,type,prompt,answer,source_excerpt,source_offset,source_version,content_hash,generator_version)
      VALUES ($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [id, ownerId, source.materialId, state, content.type, content.prompt, content.answer, content.sourceExcerpt, content.sourceOffset, source.sourceVersion, hash, generatorVersion]);
    if (activate) {
      await client.query(`INSERT INTO study_card_schedules(card_id,owner_id,due_at,interval_days,review_count,status,policy_version)
        VALUES ($1,$2,$3,1,0,'SCHEDULED',$4)
        ON CONFLICT(card_id) DO UPDATE SET due_at=$3,interval_days=1,review_count=0,status='SCHEDULED',policy_version=$4,updated_at=now()`, [id, ownerId, this.clock(), CARD_REVIEW_POLICY_VERSION]);
    }
    return this.card(await this.ownedCard(client, ownerId, id));
  }

  private async ensureUnique(client: PoolClient, ownerId: string, materialId: string, unitId: string | null, hash: string, excludedCardId?: string): Promise<void> {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`study-cards:${ownerId}:${materialId}:${unitId ?? 'material'}`]);
    const duplicates = await client.query(`SELECT 1 FROM study_cards c JOIN study_card_versions v ON v.card_id=c.id AND v.version=c.version
      WHERE c.owner_id=$1 AND c.material_id=$2 AND c.unit_id IS NOT DISTINCT FROM $3::uuid AND v.content_hash=$4
      AND c.state<>'DELETED' AND ($5::uuid IS NULL OR c.id<>$5) LIMIT 1`, [ownerId, materialId, unitId, hash, excludedCardId ?? null]);
    if (duplicates.rowCount) throw new UnprocessableEntityError('Este cartão já existe nesta seção e versão da fonte.');
  }

  private contentHash(type: string, prompt: string, answer: string, sourceVersion: string | null): string {
    return createHash('sha256').update(JSON.stringify([type, canonicalCardText(prompt), canonicalCardText(answer), sourceVersion])).digest('hex');
  }

  private async ownedCard(database: Pool | PoolClient, ownerId: string, cardId: string, lock = false): Promise<CardRow> {
    const result = await database.query(`${selectCard} WHERE c.id=$1 AND c.owner_id=$2${lock ? ' FOR UPDATE OF c' : ''}`, [cardId, ownerId]);
    if (!result.rows[0]) throw new NotFoundError('Cartão');
    return CardRowSchema.parse(result.rows[0]);
  }

  private card(row: CardRow): StudyCard {
    return { id: row.id, materialId: row.material_id, unitId: row.unit_id, type: row.type, prompt: row.prompt, answer: row.answer, front: cardFront(row.type, row.prompt), state: row.unit_required && !row.unit_id && row.state === 'ACTIVE' ? 'ARCHIVED' : row.state,
      version: row.version, sourceExcerpt: row.source_excerpt, sourceOffset: row.source_offset, sourceVersion: row.source_version, sourceAvailable: !(row.unit_required && !row.unit_id), dueAt: row.due_at?.toISOString() ?? null, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
  }

  private async revealView(client: PoolClient, ownerId: string, cardId: string, reviewId: string, version: number): Promise<CardReveal> {
    const result = await client.query('SELECT type,prompt,answer,source_excerpt,source_offset FROM study_card_versions WHERE card_id=$1 AND owner_id=$2 AND version=$3', [cardId, ownerId, version]);
    const row = z.object({ type: StudyCardTypeSchema, prompt: z.string(), answer: z.string(), source_excerpt: z.string(), source_offset: z.number().int() }).parse(result.rows[0]);
    return { reviewId, cardId, cardVersion: version, answer: row.answer, sourceExcerpt: row.source_excerpt, sourceOffset: row.source_offset, front: cardFront(row.type, row.prompt) };
  }

  private review(row: ReviewRow): CardReviewResult {
    return { id: row.id, cardId: row.card_id, cardVersion: row.card_version, rating: row.rating, selfReported: true, intervalDays: row.interval_days, dueAt: row.due_at.toISOString(), policyVersion: row.policy_version };
  }

  private validateContent(type: StudyCard['type'], prompt: string, answer: string, excerpt: string): void {
    try { validateStudyCard(type, prompt, answer); }
    catch (error: unknown) { if (error instanceof InvalidStudyCardError) throw new UnprocessableEntityError(error.message); throw error; }
    if (type === 'CLOZE' && !excerpt.includes(answer.trim())) throw new UnprocessableEntityError('A resposta cloze precisa aparecer no trecho citado.');
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const result = await work(client); await client.query('COMMIT'); return result; }
    catch (error: unknown) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
}
