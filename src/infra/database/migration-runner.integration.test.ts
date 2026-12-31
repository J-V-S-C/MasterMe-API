import { afterAll, expect, spyOn, test } from 'bun:test';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import {
  checksumMigration,
  runMigrations,
} from './migration-runner';
import { projectMigrations } from './migration-catalog';
import { PostgresMasterMeRepository } from '../repositories/postgres/postgres-masterme.repository';
import { PostgresBillingRepository } from '../repositories/postgres/postgres-billing.repository';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../generated/prisma/client';
import { PrismaLearningWorkspaceRepository } from '../repositories/prisma/prisma-learning-workspace.repository';
import { LearningWorkspaceService } from '../../application/services/learning-workspace.service';
import { MasterMeService } from '../../application/services/masterme.service';
import type { MasterMeLlmGateway } from '../../application/ports/llm.gateway';
import type { StudyGuidance, StudySession } from '../../application/domain/assessment';
import { PostgresStudyMemoryRepository } from '../repositories/postgres/postgres-study-memory.repository';
import { StudyMemoryService } from '../../application/services/study-memory.service';
import type { StudyMemoryGateway } from '../../application/ports/study-memory.gateway';
import { IngestionService, LocalMaterialStorage } from '../ingestion/ingestion.service';
import express from 'express';
import { z } from 'zod';
import { createLearningWorkspaceRouter } from '../http/routes/learning-workspace.routes';
import { LearningWorkspaceController } from '../controllers/learning-workspace.controller';
import { errorHandler } from '../../middleware/error-handler';

const generatedQuestions = {
  explanation: {
    text: 'How does the cited passage explain this concept?',
    targetPremise: 'The source describes the mechanism.',
    expectedReasoningSteps: ['Identify the mechanism', 'Explain the consequence'],
    learningObjective: 'Explain the cited concept.',
    requiredIdeas: ['Mechanism', 'Consequence'],
    commonMisconceptions: [],
  },
  reasoning: 'What follows from the mechanism in the source?',
  application: 'How would this mechanism apply to the cited case?',
  challenge: 'What changes when a stated condition does not hold?',
  retention: 'What can you recall about the cited mechanism?',
  practice: 'Use the cited mechanism in a small example.',
};
const questionProvider = { getQuestionBundle: async () => generatedQuestions };

const databaseUrl = process.env.MIGRATION_TEST_DATABASE_URL;
if (process.env.MIGRATION_TEST_REQUIRED === 'true' && !databaseUrl) {
  throw new Error(
    'MIGRATION_TEST_DATABASE_URL is required when MIGRATION_TEST_REQUIRED=true. Run local tests with bun run test and the dedicated test-db, or configure an isolated PostgreSQL URL in CI.',
  );
}
const integrationTest = databaseUrl ? test : test.skip;
const pool = databaseUrl
  ? new Pool({ connectionString: databaseUrl, max: 4 })
  : undefined;

afterAll(async () => {
  await pool?.end();
});

integrationTest('concept visibility survives re-extraction and isolates account and chapter preferences in PostgreSQL', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const repository = new PrismaLearningWorkspaceRepository(prisma);
  const study = new PostgresMasterMeRepository(pool);
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const foreignOwnerId = '22222222-2222-4222-8222-222222222222';
  const materialId = '33333333-3333-4333-8333-333333333333';
  const oldId = '44444444-4444-4444-8444-444444444444';
  const newId = '55555555-5555-4555-8555-555555555555';
  const otherChapterId = '66666666-6666-4666-8666-666666666666';
  const source = 'A failed transaction rolls back all writes.';
  const concept = { id: oldId, materialId, name: 'Atomicity', sourceOffset: 50, description: source, kind: 'NODE' as const, sourceExcerpt: source, fundamentalPremises: [source], edgeCases: [], prerequisiteIds: [], nextIds: [], generatedLocale: 'en-US' as const };
  try {
    await resetDatabase(client);
    await runMigrations(client, await projectMigrations());
    await client.query('INSERT INTO auth.users(id) VALUES ($1),($2)', [ownerId, foreignOwnerId]);
    await study.saveMaterial({ id: materialId, title: 'Transactions', content: `${' '.repeat(50)}${source}${' '.repeat(500)}`, locale: 'en-US', createdAt: '2026-11-23T12:00:00.000Z' }, ownerId);
    await client.query("INSERT INTO material_units(id,material_id,ordinal,title,original_title,level,start_offset,end_offset,provenance) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',$1,0,'Transactions','Transactions',1,0,300,'HEADING')", [materialId]);
    await study.saveConcepts([concept]);
    await study.saveSession({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', conceptId: oldId, version: 1, state: 'QUESTION_READY', question: generatedQuestions.explanation, edgeCaseStatus: 'NOT_REQUESTED', edgeCaseChallenge: null, attempts: [], createdAt: '2026-11-23T12:00:00.000Z', updatedAt: '2026-11-23T12:00:00.000Z' });
    expect(await repository.setConceptVisibility(ownerId, oldId, true)).toEqual({ conceptId: oldId, hidden: true });
    expect(await repository.setConceptVisibility(ownerId, oldId, true)).toEqual({ conceptId: oldId, hidden: true });
    await expect(repository.setConceptVisibility(foreignOwnerId, oldId, false)).rejects.toThrow('não encontrado');
    await expect(repository.conceptVisibility(foreignOwnerId, materialId)).rejects.toThrow('não encontrado');
    await expect(repository.setConceptVisibility(ownerId, 'ffffffff-ffff-4fff-8fff-ffffffffffff', true)).rejects.toThrow('não encontrado');

    // A repaired index replaces unit UUIDs and shifts offsets, retaining headings.
    await client.query('DELETE FROM material_units WHERE material_id=$1', [materialId]);
    await client.query("INSERT INTO material_units(id,material_id,ordinal,title,original_title,level,start_offset,end_offset,provenance) VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc',$1,0,'Renamed Transactions','Transactions',1,100,300,'STUDENT'),('dddddddd-dddd-4ddd-8ddd-dddddddddddd',$1,1,'Concurrency','Concurrency',1,300,550,'HEADING')", [materialId]);
    const jobId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    await client.query("INSERT INTO processing_jobs(id,material_id,type,status) VALUES($1,$2,'EXTRACT','PROCESSING')", [jobId, materialId]);
    await study.saveConcepts([{ ...concept, id: newId, name: 'ATOMICITY', sourceOffset: 150 }, { ...concept, id: otherChapterId, sourceOffset: 350 }], [], jobId);
    expect(new Set((await repository.conceptVisibility(ownerId, materialId)).hiddenConceptIds)).toEqual(new Set([oldId, newId]));
    expect(await study.findHiddenConceptIds(materialId)).toEqual(new Set([oldId, newId]));
    expect((await repository.focusedDrillContext(ownerId, materialId)).conceptId).toBe(otherChapterId);
    expect((await repository.focusedDrillContext(ownerId, materialId, newId)).conceptId).toBe(newId);
    expect((await study.findSession('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'))?.conceptId).toBe(oldId);
    await client.query("INSERT INTO review_schedules(id,owner_id,material_id,concept_id,due_at,interval_days) VALUES('ffffffff-ffff-4fff-8fff-ffffffffffff',$1,$2,$3,'2026-11-22',1)", [ownerId, materialId, oldId]);
    expect(await repository.dueReviews(ownerId, new Date('2026-11-23T12:00:00.000Z'))).toEqual([]);

    // Different concept rows sharing an identity serialize through one preference.
    await Promise.all([repository.setConceptVisibility(ownerId, oldId, true), repository.setConceptVisibility(ownerId, newId, false)]);
    expect((await client.query('SELECT hidden FROM concept_visibility_preferences WHERE material_id=$1', [materialId])).rows).toHaveLength(1);
    await repository.setConceptVisibility(ownerId, newId, false);
    expect(await repository.conceptVisibility(ownerId, materialId)).toEqual({ hiddenConceptIds: [] });
    expect(await repository.dueReviews(ownerId, new Date('2026-11-23T12:00:00.000Z'))).toHaveLength(1);
    await client.query('DELETE FROM study_materials WHERE id=$1', [materialId]);
    expect((await client.query('SELECT 1 FROM concept_visibility_preferences WHERE material_id=$1', [materialId])).rows).toEqual([]);
  } finally {
    await prisma.$disconnect();
    client.release();
  }
});

integrationTest('saved guidance exposure is monotonic and serializes with answers across PostgreSQL connections', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const foreignOwnerId = '22222222-2222-4222-8222-222222222222';
  const materialId = '33333333-3333-4333-8333-333333333333';
  const conceptId = '44444444-4444-4444-8444-444444444444';
  const sourceExcerpt = 'The caller provides a dependency to the component.';
  const guidance: StudyGuidance = {
    hints: [
      { text: 'Identify who supplies the dependency.', sourceQuote: 'The caller' },
      { text: 'Connect the caller to the receiving component.', sourceQuote: 'provides a dependency to the component' },
    ],
    workedExample: { steps: [{ text: 'The caller supplies the dependency externally.', sourceQuote: sourceExcerpt }], conclusion: 'The component receives its dependency from its caller.' },
  };
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let generations = 0;
  const unused = async (): Promise<never> => { throw new Error('Unexpected provider operation'); };
  const gateway: MasterMeLlmGateway = {
    generateStudyGuidance: async () => { generations++; started.resolve(); await finish.promise; return guidance; },
    generateQuestionBundle: async () => generatedQuestions,
    evaluateAnswer: async () => ({ status: 'PASSED', missingPremises: [], logicalBreak: null, feedback: 'Correct.' }),
    extractKnowledge: unused, localizeKnowledge: unused, generateEdgeCaseChallenge: unused,
    evaluateEdgeCaseAnswer: unused, generatePracticeProject: unused, generateIsomorphicProblem: unused,
  };
  try {
    await resetDatabase(client);
    await runMigrations(client, await projectMigrations());
    await client.query('INSERT INTO auth.users(id) VALUES ($1),($2)', [ownerId, foreignOwnerId]);
    const repository = new PostgresMasterMeRepository(pool);
    await repository.saveMaterial({ id: materialId, title: 'Dependencies', content: sourceExcerpt, locale: 'en-US', createdAt: '2026-11-23T12:00:00.000Z' }, ownerId);
    await repository.saveConcepts([{
      id: conceptId, materialId, name: 'Dependency provision', description: sourceExcerpt, kind: 'NODE', sourceExcerpt,
      fundamentalPremises: ['The caller supplies the dependency.'], edgeCases: [], prerequisiteIds: [], nextIds: [], generatedLocale: 'en-US',
    }]);
    const session: StudySession = {
      id: '55555555-5555-4555-8555-555555555555', conceptId, version: 1, state: 'QUESTION_READY',
      question: generatedQuestions.explanation, edgeCaseStatus: 'NOT_REQUESTED', edgeCaseChallenge: null, attempts: [],
      createdAt: '2026-11-23T12:00:00.000Z', updatedAt: '2026-11-23T12:00:00.000Z',
    };
    await repository.saveSession(session);
    const service = new MasterMeService(repository, gateway);
    const otherConnection = new MasterMeService(new PostgresMasterMeRepository(pool), gateway);
    await expect(service.revealStudyGuidance(session.id, foreignOwnerId, 1)).rejects.toThrow('Sessão');
    expect(await service.getStudyGuidance(session.id, ownerId)).toBeNull();
    const revealing = service.revealStudyGuidance(session.id, ownerId, 1);
    await started.promise;
    try {
      await expect(otherConnection.evaluateInitialAnswer(session.id, 'The caller supplies the dependency.')).rejects.toThrow('sessão foi atualizada');
      expect((await repository.findSession(session.id))?.attempts).toHaveLength(0);
    } finally {
      finish.resolve();
    }
    const first = await revealing;
    expect(first.hints).toHaveLength(1);
    expect(first.workedExample).toBeNull();
    const worked = await otherConnection.revealStudyGuidance(session.id, ownerId, 3);
    expect(worked.assistance.solutionRevealed).toBe(true);
    expect(await service.revealStudyGuidance(session.id, ownerId, 1)).toEqual(worked);
    expect(generations).toBe(1);
    const exposure = await client.query("SELECT input_hash FROM generated_artifacts WHERE kind='STUDY_GUIDANCE_USE' AND material_id=$1", [materialId]);
    const inputHash = z.string().parse(exposure.rows[0]?.input_hash);
    await Promise.all([repository.recordStudyGuidanceUse(materialId, inputHash, 1), repository.recordStudyGuidanceUse(materialId, inputHash, 2)]);
    expect(await repository.findStudyGuidanceUse(inputHash)).toBe(3);
    await expect(otherConnection.getStudyGuidance(session.id, foreignOwnerId)).rejects.toThrow('Sessão');
    const answered = await otherConnection.evaluateInitialAnswer(session.id, 'The caller supplies the dependency externally.', { assisted: false, assistanceLevel: 0, hintsUsed: [], solutionRevealed: false });
    expect(answered.attempts[0]).toMatchObject({ assisted: true, assistanceLevel: 4, solutionRevealed: true });
    expect((await repository.findSession(session.id))?.question).toEqual(session.question);
    expect((await repository.findSession(session.id))?.attempts).toHaveLength(1);
    const review = await client.query('SELECT interval_days,review_count FROM review_schedules WHERE concept_id=$1', [conceptId]);
    expect(review.rows).toEqual([{ interval_days: 1, review_count: 0 }]);
  } finally {
    finish.resolve();
    client.release();
  }
});

integrationTest('memory cards preserve versions and private reveal/rating history without producing graded evidence', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const otherOwner = '22222222-2222-4222-8222-222222222222';
  const materialId = '33333333-3333-4333-8333-333333333333';
  const unitId = '44444444-4444-4444-8444-444444444444';
  const conceptId = '55555555-5555-4555-8555-555555555555';
  const at = new Date('2026-11-23T12:00:00.000Z');
  const prefix = '📚 Study notes\n';
  const body = 'Atomicity makes a transaction all or nothing. Isolation separates concurrent transactions. Durability preserves committed changes. Consistency preserves declared invariants. A rollback discards the transaction changes.';
  let generationCalls = 0;
  const gateway: StudyMemoryGateway = { generateStudyCards: async (source) => {
    generationCalls++;
    return Array.from({ length: 5 }, (_, index) => ({ type: 'BASIC', prompt: `Which guarantee is described by source statement ${index + 1}?`, answer: ['Atomicity', 'Isolation', 'Durability', 'Consistency', 'Rollback'][index] ?? 'Atomicity', sourceExcerpt: source.content, sourceOffset: source.startOffset }));
  } };
  try {
    await resetDatabase(client);
    await runMigrations(client, await projectMigrations());
    await client.query('INSERT INTO auth.users(id) VALUES ($1),($2)', [ownerId, otherOwner]);
    const master = new PostgresMasterMeRepository(pool);
    await master.saveMaterial({ id: materialId, title: 'Transactions', content: prefix + body, locale: 'en-US', createdAt: at.toISOString() }, ownerId);
    await client.query("INSERT INTO material_units(id,material_id,ordinal,title,level,start_offset,end_offset,provenance) VALUES ($1,$2,0,'Transactions',1,$3,$4,'HEADING')", [unitId, materialId, prefix.length, prefix.length + body.length]);
    await master.saveConcepts([{ id: conceptId, materialId, name: 'Atomicity', description: 'Transactions are all or nothing.', kind: 'NODE', sourceExcerpt: body, sourceOffset: prefix.length, fundamentalPremises: ['All changes commit together.'], edgeCases: [], prerequisiteIds: [], nextIds: [], generatedLocale: 'en-US' }]);
    await master.scheduleReview({ conceptId, activityType: 'COMPREHENSION', status: 'PASSED', assistance: { assisted: false, assistanceLevel: 0, hintsUsed: [], solutionRevealed: false }, at: new Date(at.getTime() - 86_400_000) });
    const repository = new PostgresStudyMemoryRepository(pool, async () => new Set(), () => at);
    const service = new StudyMemoryService(repository, gateway);
    expect((await repository.source(ownerId, materialId, unitId)).content).toBe(body);
    await expect(service.list(otherOwner, materialId)).rejects.toThrow('Material');
    const card = await service.create(ownerId, materialId, { unitId, type: 'CLOZE', prompt: '{{c1::Atomicity}} makes a transaction all or nothing.', answer: 'Atomicity', sourceExcerpt: body });
    expect(card.sourceOffset).toBe(prefix.length);
    expect(card.state).toBe('DRAFT');
    const active = await service.revise(ownerId, card.id, { expectedVersion: 1, state: 'ACTIVE' });
    expect(active.version).toBe(2);
    const due = await repository.queue(ownerId, 'America/Sao_Paulo', 20, 50, at);
    expect(due.totalDue).toBe(2);
    expect(due.items.find((item) => item.kind === 'CARD')).toMatchObject({ front: '[…] makes a transaction all or nothing.', cardVersion: 2 });
    expect(due.items.find((item) => item.kind === 'OBJECTIVE')).toMatchObject({ conceptId });
    expect(JSON.stringify(due.items.find((item) => item.kind === 'CARD'))).not.toContain('Atomicity');
    expect((await new PostgresStudyMemoryRepository(pool, async () => new Set([conceptId]), () => at).queue(ownerId, 'UTC', 20, 50, at)).totalDue).toBe(1);
    await expect(service.reveal(otherOwner, card.id, '66666666-6666-4666-8666-666666666666', 2)).rejects.toThrow('Cartão');
    await expect(service.rate(ownerId, card.id, '77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888', 'GOOD')).rejects.toThrow('Revelação');
    const reveal = await service.reveal(ownerId, card.id, '66666666-6666-4666-8666-666666666666', 2, 'I remembered atomicity.');
    expect(await service.reveal(ownerId, card.id, '66666666-6666-4666-8666-666666666666', 2, 'I remembered atomicity.')).toEqual(reveal);
    const staleReveal = await service.reveal(ownerId, card.id, '99999999-9999-4999-8999-999999999999', 2);
    const ratings = await Promise.all([
      service.rate(ownerId, card.id, '77777777-7777-4777-8777-777777777777', reveal.reviewId, 'GOOD'),
      service.rate(ownerId, card.id, '77777777-7777-4777-8777-777777777777', reveal.reviewId, 'GOOD'),
    ]);
    expect(ratings[0]).toEqual(ratings[1]);
    expect(ratings[0]).toMatchObject({ selfReported: true, intervalDays: 1, cardVersion: 2 });
    const capped = await repository.queue(ownerId, 'America/Sao_Paulo', 20, 1, at);
    expect(capped).toMatchObject({ items: [], totalDue: 1, remainingToday: 0 });
    const revised = await service.revise(ownerId, card.id, { expectedVersion: 2, prompt: 'A transaction is all or nothing because of {{c1::Atomicity}}.' });
    expect(revised.version).toBe(3);
    await expect(service.rate(ownerId, card.id, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', staleReveal.reviewId, 'GOOD')).rejects.toThrow('editado');
    await expect(service.revise(ownerId, card.id, { expectedVersion: 2, state: 'ARCHIVED' })).rejects.toThrow('mudou');
    const history = await service.history(ownerId, card.id);
    expect(history.versions).toHaveLength(3);
    expect(history.versions[1]?.prompt).toBe(active.prompt);
    expect(history.reveals).toHaveLength(2);
    expect(history.reviews).toHaveLength(1);
    expect((await client.query('SELECT count(*) AS count FROM learning_evidence')).rows[0]?.count).toBe('0');
    const requestId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const generated = await service.generate(ownerId, materialId, requestId, unitId, 5);
    expect(generated.cards).toHaveLength(5);
    expect(generated.cards.every((item) => item.state === 'DRAFT')).toBe(true);
    expect((await service.generate(ownerId, materialId, requestId, unitId, 5)).cached).toBe(true);
    expect(generationCalls).toBe(1);
    await expect(service.generate(ownerId, materialId, requestId, unitId, 6)).rejects.toThrow('reutilizado');
    await expect(service.generate(ownerId, materialId, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', unitId, 5)).rejects.toThrow('já existe');
    expect((await service.list(ownerId, materialId)).length).toBe(6);
    await client.query('DELETE FROM material_units WHERE id=$1', [unitId]);
    const orphaned = (await service.list(ownerId, materialId)).find((item) => item.id === card.id);
    expect(orphaned).toMatchObject({ sourceAvailable: false, state: 'ARCHIVED' });
    expect((await repository.queue(ownerId, 'UTC', 20, 50, at)).items.every((item) => item.kind !== 'CARD')).toBe(true);
    await expect(service.revise(ownerId, card.id, { expectedVersion: 3, state: 'ACTIVE' })).rejects.toThrow('removida');
  } finally { client.release(); }
});

integrationTest('outline corrections preserve anchors and reject stale or foreign edits', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const repository = new PrismaLearningWorkspaceRepository(prisma);
  const ownerA = '11111111-1111-4111-8111-111111111111';
  const ownerB = '22222222-2222-4222-8222-222222222222';
  const materialId = '33333333-3333-4333-8333-333333333333';
  const firstId = '44444444-4444-4444-8444-444444444444';
  const secondId = '55555555-5555-4555-8555-555555555555';
  try {
    await resetDatabase(client);
    await runMigrations(client, await projectMigrations());
    await client.query('INSERT INTO auth.users(id) VALUES ($1),($2)', [ownerA, ownerB]);
    await client.query("INSERT INTO study_materials(id,title,content,created_at,owner_id,source_type) VALUES ($1,'Book','Chapter 1. Start\\nFirst body.\\nChapter 2. Next\\nSecond body.',now(),$2,'PDF')", [materialId, ownerA]);
    await client.query("INSERT INTO material_units(id,material_id,ordinal,title,level,start_offset,end_offset,provenance) VALUES ($1,$3,0,'Chapter 1. Start',1,0,29,'HEADING'),($2,$3,1,'Chapter 2. Next',1,29,57,'HEADING')", [firstId, secondId, materialId]);
    const state = await repository.outlineState(ownerA, materialId);
    expect(state.revision).toBe(0);
    await expect(repository.updateOutline(ownerB, materialId, { expectedRevision: 0, units: [{ id: secondId, title: 'Next' }, { id: firstId, title: 'Start' }] })).rejects.toThrow('Material');
    const changed = await repository.updateOutline(ownerA, materialId, { expectedRevision: 0, units: [{ id: secondId, title: 'Next' }, { id: firstId, title: 'Start' }] });
    expect(changed.revision).toBe(1);
    expect(changed.units.map((unit) => [unit.id, unit.title, unit.originalTitle, unit.startOffset])).toEqual([
      [secondId, 'Next', 'Chapter 2. Next', 29],
      [firstId, 'Start', 'Chapter 1. Start', 0],
    ]);
    await expect(repository.updateOutline(ownerA, materialId, { expectedRevision: 0, units: [{ id: firstId, title: 'Wrong' }, { id: secondId, title: 'Wrong' }] })).rejects.toThrow('índice mudou');
    expect((await repository.outlineState(ownerA, materialId)).revision).toBe(1);
    const extended = await repository.updateOutline(ownerA, materialId, { expectedRevision: 1, units: [
      { id: firstId, title: 'Start' },
      { title: 'Preface', startOffset: 0, endOffset: 10 },
    ] });
    expect(extended.revision).toBe(2);
    expect(extended.units.map((unit) => unit.title)).toEqual(['Start', 'Preface']);
    expect(extended.units[1]?.startOffset).toBe(0);
    expect(extended.units[1]?.provenance).toBe('STUDENT');
    await expect(repository.updateOutline(ownerA, materialId, { expectedRevision: 2, units: [
      { id: firstId, title: 'Start' }, { title: 'Invalid', startOffset: 0, endOffset: 9999 },
    ] })).rejects.toThrow('fora do texto');
    expect((await repository.outlineState(ownerA, materialId)).revision).toBe(2);
  } finally {
    await prisma.$disconnect();
    client.release();
  }
});

integrationTest('book chapter checkpoints survive failure and retry without duplicating completed chapters', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  const repository = new PostgresMasterMeRepository(pool);
  const ingestion = new IngestionService(pool, new LocalMaterialStorage(tmpdir()));
  const owner = '11111111-1111-4111-8111-111111111111';
  const stranger = '22222222-2222-4222-8222-222222222222';
  const materialId = '33333333-3333-4333-8333-333333333333';
  const jobId = '44444444-4444-4444-8444-444444444444';
  const firstUnit = '55555555-5555-4555-8555-555555555555';
  const secondUnit = '66666666-6666-4666-8666-666666666666';
  const content = 'Chapter 1. Cause\nCause produces effect.\nChapter 2. Consequence\nEffect follows cause.';
  const split = content.indexOf('Chapter 2.');
  const concept = (id: string, name: string, sourceExcerpt: string, sourceOffset: number) => ({
    id, materialId, name, description: name, kind: 'NODE' as const,
    sourceExcerpt, sourceOffset, fundamentalPremises: [sourceExcerpt], edgeCases: [sourceExcerpt],
    generatedLocale: 'en-US' as const, prerequisiteIds: [], nextIds: [],
  });
  try {
    await resetDatabase(client);
    await runMigrations(client, await projectMigrations());
    await client.query('INSERT INTO auth.users(id) VALUES ($1),($2)', [owner, stranger]);
    await client.query("INSERT INTO study_materials(id,title,content,created_at,owner_id,source_type,material_kind,processing_status) VALUES ($1,'Book',$2,now(),$3,'TEXT','BOOK','PROCESSING')", [materialId, content, owner]);
    await client.query("INSERT INTO material_units(id,material_id,ordinal,title,level,start_offset,end_offset,provenance) VALUES ($1,$3,0,'Chapter 1',1,0,$4,'HEADING'),($2,$3,1,'Chapter 2',1,$4,$5,'HEADING')", [firstUnit, secondUnit, materialId, split, content.length]);
    await client.query("INSERT INTO processing_jobs(id,material_id,type,status,stage) VALUES ($1,$2,'EXTRACT','PROCESSING','EXTRACTING')", [jobId, materialId]);
    await repository.saveConcepts([concept('77777777-7777-4777-8777-777777777777', 'Cause', 'Cause produces effect.', content.indexOf('Cause produces effect.'))], [], jobId, firstUnit);
    expect((await repository.findConceptsByMaterial(materialId)).map((item) => item.name)).toEqual([]);
    expect((await client.query('SELECT status FROM processing_jobs WHERE id=$1', [jobId])).rows[0].status).toBe('PROCESSING');
    await expect(ingestion.status(materialId, stranger)).rejects.toThrow('Material');
    await expect(ingestion.enqueue(materialId, stranger)).rejects.toThrow('Material');
    await expect(ingestion.cancel(materialId, stranger)).rejects.toThrow('Material');
    await client.query("UPDATE processing_jobs SET status='FAILED' WHERE id=$1", [jobId]);
    const resumed = await ingestion.enqueue(materialId, owner);
    expect(resumed).toMatchObject({ id: jobId, stage: 'RETRYING' });
    expect((await client.query('SELECT count(*)::int AS count FROM processing_job_units WHERE job_id=$1', [jobId])).rows[0].count).toBe(1);
    await client.query("UPDATE processing_jobs SET status='PROCESSING' WHERE id=$1", [jobId]);
    await repository.saveConcepts([concept('88888888-8888-4888-8888-888888888888', 'Consequence', 'Effect follows cause.', content.indexOf('Effect follows cause.'))], [], jobId, secondUnit);
    expect((await repository.findConceptsByMaterial(materialId)).map((item) => item.name)).toEqual([]);
    expect((await client.query('SELECT count(*)::int AS count FROM processing_job_units WHERE job_id=$1', [jobId])).rows[0].count).toBe(2);
    await client.query("UPDATE processing_jobs SET status='DONE' WHERE id=$1", [jobId]);
    await client.query("UPDATE study_materials SET processing_status='READY',active_extraction_job_id=$2 WHERE id=$1", [materialId, jobId]);
    const fresh = await ingestion.enqueue(materialId, owner);
    expect(fresh).toMatchObject({ stage: 'QUEUED', progressPercent: 0 });
    if (!('id' in fresh)) throw new Error('Fresh extraction job has no ID.');
    expect(fresh.id).not.toBe(jobId);
    expect((await repository.findConceptsByMaterial(materialId)).map((item) => item.name)).toEqual(['Cause', 'Consequence']);
  } finally {
    client.release();
  }
});

integrationTest('repairing a PDF text index preserves the original file and older concept source', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  const directory = await mkdtemp(join(tmpdir(), 'masterme-source-repair-'));
  const storage = new LocalMaterialStorage(directory);
  const ingestion = new IngestionService(pool, storage);
  const repository = new PostgresMasterMeRepository(pool);
  const owner = '11111111-1111-4111-8111-111111111111';
  const materialId = '22222222-2222-4222-8222-222222222222';
  const jobId = '33333333-3333-4333-8333-333333333333';
  const oldContent = 'An earlier, incomplete source passage.';
  const original = await readFile(new URL('../../../test-fixtures/phase2/outlined-book.pdf', import.meta.url));
  const storageKey = await storage.save(materialId, 'outlined-book.pdf', original);
  try {
    await resetDatabase(client);
    await runMigrations(client, await projectMigrations());
    await client.query('INSERT INTO auth.users(id) VALUES ($1)', [owner]);
    await client.query("INSERT INTO study_materials(id,title,content,created_at,owner_id,source_type,mime_type,storage_key,material_kind,processing_status) VALUES ($1,'Book',$2,now(),$3,'PDF','application/pdf',$4,'BOOK','PROCESSING')", [materialId, oldContent, owner, storageKey]);
    await client.query("INSERT INTO material_units(id,material_id,ordinal,title,level,start_offset,end_offset,provenance) VALUES ('44444444-4444-4444-8444-444444444444',$1,0,'Old section',1,0,$2,'HEADING')", [materialId, oldContent.length]);
    await client.query("INSERT INTO processing_jobs(id,material_id,type,status,stage) VALUES ($1,$2,'EXTRACT','PROCESSING','EXTRACTING')", [jobId, materialId]);
    await repository.saveConcepts([{ id: '55555555-5555-4555-8555-555555555555', materialId, name: 'Old concept', description: oldContent, kind: 'NODE', sourceExcerpt: oldContent, sourceOffset: 0, fundamentalPremises: [oldContent], edgeCases: [oldContent], generatedLocale: 'en-US', prerequisiteIds: [], nextIds: [] }], [], jobId);
    const preview = await ingestion.extractionPreview(materialId, owner);
    expect(preview.repairsTextIndex).toBe(true);
    expect(preview.estimatedCredits).toBeGreaterThanOrEqual(1);
    await expect(ingestion.extractionPreview(materialId, '99999999-9999-4999-8999-999999999999')).rejects.toThrow('Material');
    await ingestion.repairPdfIndex(materialId, owner);
    expect(await storage.read(storageKey)).toEqual(original);
    expect((await repository.findMaterial(materialId))!.content.length).toBeGreaterThan(oldContent.length);
    expect((await repository.findConceptsByMaterial(materialId)).map((concept) => concept.name)).toEqual(['Old concept']);
    const snapshot = await client.query<{ content: string; outline: Array<{ title: string }> }>('SELECT content,outline FROM material_source_snapshots WHERE extraction_job_id=$1', [jobId]);
    expect(snapshot.rows[0]?.content).toBe(oldContent);
    expect(snapshot.rows[0]?.outline[0]?.title).toBe('Old section');
  } finally {
    await rm(directory, { recursive: true, force: true });
    client.release();
  }
});

integrationTest('attempt context migration preserves old evidence and marks review-linked attempts', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  const migrations = await projectMigrations();
  const owner = '11111111-1111-4111-8111-111111111111';
  const materialId = '22222222-2222-4222-8222-222222222222';
  const conceptId = '33333333-3333-4333-8333-333333333333';
  const reviewId = '44444444-4444-4444-8444-444444444444';
  const evidenceId = '55555555-5555-4555-8555-555555555555';
  try {
    await resetDatabase(client);
    await runMigrations(client, migrations.filter((migration) => migration.name < '035_attempt_context.sql'));
    await client.query('INSERT INTO auth.users(id) VALUES ($1)', [owner]);
    await client.query("INSERT INTO study_materials(id,title,content,created_at,owner_id,source_type) VALUES ($1,'Legacy','Legacy source text.',now(),$2,'TEXT')", [materialId, owner]);
    await client.query("INSERT INTO concepts(id,material_id,name,description,kind,source_excerpt,fundamental_premises,edge_cases,prerequisite_ids,next_ids) VALUES ($1,$2,'Legacy concept','Description','NODE','Legacy source text.','[]','[]','[]','[]')", [conceptId, materialId]);
    await client.query("INSERT INTO review_schedules(id,owner_id,material_id,concept_id,due_at,interval_days) VALUES ($1,$2,$3,$4,now(),1)", [reviewId, owner, materialId, conceptId]);
    await client.query("INSERT INTO learning_evidence(id,owner_id,material_id,concept_id,review_id,activity_type,prompt,answer,status,source_excerpt) VALUES ($1,$2,$3,$4,$5,'RETENTION','Recall','A remembered answer.','INCOMPLETE','Legacy source text.')", [evidenceId, owner, materialId, conceptId, reviewId]);
    await runMigrations(client, migrations);
    expect((await client.query('SELECT attempt_context,question_version_id,prompt FROM learning_evidence WHERE id=$1', [evidenceId])).rows[0]).toMatchObject({ attempt_context: 'REVIEW', question_version_id: null, prompt: 'Recall' });
  } finally {
    client.release();
  }
});

integrationTest('Today reads only the owner’s scheduled work and saved availability', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const repository = new PrismaLearningWorkspaceRepository(prisma);
  const ownerA = '11111111-1111-4111-8111-111111111111';
  const ownerB = '22222222-2222-4222-8222-222222222222';
  try {
    await resetDatabase(client);
    await runMigrations(client, await projectMigrations());
    await client.query('INSERT INTO auth.users(id) VALUES ($1),($2)', [ownerA, ownerB]);
    await client.query("INSERT INTO study_availability(owner_id,weekday,minutes,timezone) VALUES ($1,3,10,'UTC')", [ownerA]);
    await client.query("INSERT INTO study_tasks(id,owner_id,title,activity_type,duration_minutes,scheduled_at) VALUES ('33333333-3333-4333-8333-333333333333',$1,'Own reading','READ',10,'2026-10-28T12:00:00Z'),('44444444-4444-4444-8444-444444444444',$2,'Other account','READ',10,'2026-10-28T12:00:00Z')", [ownerA, ownerB]);
    const result = await repository.todayCandidates(ownerA, '2026-10-28', 'UTC');
    expect(result.availableMinutes).toBe(10);
    expect(result.candidates.map((item) => item.title)).toEqual(['Own reading']);
    const materialId = '55555555-5555-4555-8555-555555555555';
    const conceptId = '66666666-6666-4666-8666-666666666666';
    await client.query("INSERT INTO study_materials(id,title,content,created_at,owner_id,source_type) VALUES ($1,'Review book','A source passage for a review.',now(),$2,'TEXT')", [materialId, ownerA]);
    await client.query("INSERT INTO concepts(id,material_id,name,description,kind,source_excerpt,fundamental_premises,edge_cases,prerequisite_ids,next_ids) VALUES ($1,$2,'Review concept','Description','NODE','A source passage for a review.','[]','[]','[]','[]')", [conceptId, materialId]);
    await client.query("INSERT INTO review_schedules(id,owner_id,material_id,concept_id,due_at,interval_days) VALUES ('77777777-7777-4777-8777-777777777777',$1,$2,$3,'2026-10-29T02:30:00Z',1)", [ownerA, materialId, conceptId]);
    const localToday = await repository.todayCandidates(ownerA, '2026-10-28', 'America/Sao_Paulo');
    expect(localToday.candidates.filter((item) => item.kind === 'REVIEW').map((item) => item.title)).toEqual(['Review concept']);
    const previousDay = await repository.todayCandidates(ownerA, '2026-10-27', 'America/Sao_Paulo');
    expect(previousDay.candidates.filter((item) => item.kind === 'REVIEW')).toHaveLength(0);
  } finally {
    await prisma.$disconnect();
    client.release();
  }
});

integrationTest(
  'workspace preserves ownership, evidence and idempotent decisions in PostgreSQL',
  async () => {
    if (!pool) throw new Error('Integration pool is unavailable');
    const client = await pool.connect();
    const ownerA = '11111111-1111-4111-8111-111111111111';
    const ownerB = '77777777-7777-4777-8777-777777777777';
    const materialA = '22222222-2222-4222-8222-222222222222';
    const conceptA = '44444444-4444-4444-8444-444444444444';
    const conceptB = '66666666-6666-4666-8666-666666666666';
    const requestId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    let calls = 0;
    const repository = new PrismaLearningWorkspaceRepository(prisma);
    const workspace = new LearningWorkspaceService(repository, {
      evaluateActivity: async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 40));
        return {
          status: 'INCOMPLETE',
          missingPremises: ['Causa'],
          logicalBreak: null,
          feedback: 'Faltou explicar a causa.',
        };
      },
    }, questionProvider);
    try {
      await resetDatabase(client);
      await runMigrations(client, await projectMigrations());
      await client.query('INSERT INTO auth.users (id) VALUES ($1), ($2)', [
        ownerA,
        ownerB,
      ]);
      await client.query(
        `INSERT INTO public.study_materials (id,title,content,created_at,owner_id,source_type)
      VALUES ($1,'Livro','Capítulo\nA causa produz o efeito.',now(),$2,'MARKDOWN')`,
        [materialA, ownerA],
      );
      expect(await repository.readingPosition(ownerA, materialA)).toEqual({ offset: 0 });
      expect(await repository.setReadingPosition(ownerA, materialA, 8)).toEqual({ offset: 8 });
      expect(await repository.readingPosition(ownerA, materialA)).toEqual({ offset: 8 });
      await expect(repository.readingPosition(ownerB, materialA)).rejects.toThrow('Material');
      await expect(repository.setReadingPosition(ownerA, materialA, 1000)).rejects.toThrow('posição de leitura');
      const materialB = '99999999-9999-4999-8999-999999999999';
      await client.query(
        `INSERT INTO public.study_materials (id,title,content,created_at,owner_id,source_type)
        VALUES ($1,'Artigo','Índices e consultas.',now(),$2,'TEXT')`, [materialB, ownerA],
      );
      const goal = await repository.createGoal(ownerA, { title: 'Learn indexes', description: 'Study queries' });
      expect((await repository.updateGoal(ownerA, goal.id, { title: 'Understand indexes', deadline: new Date('2026-11-01T00:00:00Z') })).title).toBe('Understand indexes');
      await expect(repository.updateGoal(ownerB, goal.id, { title: 'Stolen goal' })).rejects.toThrow('Objetivo');
      const plan = await repository.createPlan(ownerA, { title: 'Concorrência', materialIds: [materialA, materialB] });
      expect(plan.study_plan_materials.map((item) => item.material_id)).toEqual([materialA, materialB]);
      const reordered = await repository.updatePlan(ownerA, plan.id, { materialIds: [materialB, materialA] });
      expect(reordered.study_plan_materials.map((item) => item.material_id)).toEqual([materialB, materialA]);
      await expect(repository.createPlan(ownerB, { title: 'Outra conta', materialIds: [materialA] })).rejects.toThrow('Material');
      await expect(repository.updatePlan(ownerB, plan.id, { title: 'Roubado' })).rejects.toThrow('Roteiro');
      const firstTask = await repository.createTask(ownerA, { title: 'Read chapter', activityType: 'READ', planId: plan.id, materialId: materialA });
      const secondTask = await repository.createTask(ownerA, { title: 'Explain article', activityType: 'EXPLAIN', planId: plan.id, materialId: materialB });
      const reorderedTasks = await repository.reorderPlanTasks(ownerA, plan.id, [secondTask.id, firstTask.id]);
      expect(reorderedTasks.map((task) => task.id)).toEqual([secondTask.id, firstTask.id]);
      const standaloneTask = await repository.createTask(ownerA, { title: 'Review notes', activityType: 'READ', materialId: materialA });
      const priorities = await repository.reorderTasks(ownerA, [standaloneTask.id, secondTask.id, firstTask.id], { [secondTask.id]: 'IN_PROGRESS' });
      expect(priorities.map((task) => task.id)).toEqual([standaloneTask.id, secondTask.id, firstTask.id]);
      expect(priorities.find((task) => task.id === secondTask.id)?.status).toBe('IN_PROGRESS');
      await expect(repository.reorderTasks(ownerA, [standaloneTask.id, secondTask.id, firstTask.id], { [ownerB]: 'DONE' })).rejects.toThrow('ordem');
      await expect(repository.reorderTasks(ownerB, [standaloneTask.id, secondTask.id, firstTask.id])).rejects.toThrow('ordem');
      await expect(repository.reorderTasks(ownerA, [firstTask.id])).rejects.toThrow('ordem');
      await expect(repository.reorderPlanTasks(ownerB, plan.id, [firstTask.id, secondTask.id])).rejects.toThrow('Roteiro');
      await expect(repository.reorderPlanTasks(ownerA, plan.id, [firstTask.id])).rejects.toThrow('ordem');
      await client.query(
        `INSERT INTO public.concepts
      (id,material_id,name,description,kind,source_excerpt,fundamental_premises,edge_cases,prerequisite_ids,next_ids)
      VALUES ($1,$3,'Causa','Descrição','NODE','A causa produz o efeito.','["Causa"]','[]','[]','[]'),
             ($2,$3,'Efeito','Descrição','NODE','A causa produz o efeito.','["Efeito"]','[]','[]','[]')`,
        [conceptA, conceptB, materialA],
      );

      expect(
        (await repository.outline(ownerA, materialA)).length,
      ).toBeGreaterThan(0);
      await expect(repository.outline(ownerB, materialA)).rejects.toThrow(
        'Material',
      );
      const shelf = await repository.createShelf(ownerA, 'Livros');
      await repository.setShelfMaterial(ownerA, shelf.id, materialA, true);
      await expect(
        repository.setShelfMaterial(ownerB, shelf.id, materialA, true),
      ).rejects.toThrow('Prateleira');
      const relation = await repository.createRelation(ownerA, {
        materialId: materialA,
        fromConceptId: conceptA,
        toConceptId: conceptB,
        relationType: 'ENABLES',
        statement: 'A causa produz o efeito',
        justification: 'O trecho descreve a passagem causal',
        sourceExcerpt: 'A causa produz o efeito.',
      });
      expect(
        (await repository.relations(ownerA, materialA)).map((item) => item.id),
      ).toEqual([relation.id]);
      const otherMaterial = '88888888-8888-4888-8888-888888888888';
      const otherConcept = '99999999-9999-4999-8999-999999999999';
      await client.query(
        `INSERT INTO public.study_materials (id,title,content,created_at,owner_id,source_type)
         VALUES ($1,'Other book','Other excerpt.',now(),$2,'TEXT')`,
        [otherMaterial, ownerA],
      );
      await client.query(
        `INSERT INTO public.concepts
         (id,material_id,name,description,kind,source_excerpt,fundamental_premises,edge_cases,prerequisite_ids,next_ids)
         VALUES ($1,$2,'Other','Description','NODE','Other excerpt.','[]','[]','[]','[]')`,
        [otherConcept, otherMaterial],
      );
      await expect(client.query(
        `INSERT INTO public.concept_relations
         (id,material_id,from_concept_id,to_concept_id,relation_type,statement,justification,source_excerpt,provenance)
         VALUES ($1,$2,$3,$4,'ENABLES','Invalid','Invalid','A causa produz o efeito.','STUDENT')`,
        ['aaaaaaaa-aaaa-4aaa-8aaa-bbbbbbbbbbbb', materialA, conceptA, otherConcept],
      )).rejects.toMatchObject({ code: '23503' });
      await expect(
        repository.createRelation(ownerB, {
          materialId: materialA,
          fromConceptId: conceptA,
          toConceptId: conceptB,
          relationType: 'ENABLES',
          statement: 'A causa produz o efeito',
          justification: 'O trecho descreve a passagem causal',
          sourceExcerpt: 'A causa produz o efeito.',
        }),
      ).rejects.toThrow('Material');
      const answer = {
        requestId,
        conceptId: conceptA,
        activityType: 'COMPREHENSION' as const,
        answer:
          'Entendi que a causa produz o efeito, mas ainda não consigo explicar por quê.',
        assisted: false,
      };
      const simultaneous = await Promise.allSettled([
        workspace.evaluateActivity(ownerA, answer),
        workspace.evaluateActivity(ownerA, answer),
      ]);
      expect(
        simultaneous.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(calls).toBe(1);
      const repeated = await workspace.evaluateActivity(ownerA, answer);
      expect(repeated.event.request_id).toBe(requestId);
      expect(calls).toBe(1);
      await expect(
        workspace.evaluateActivity(ownerA, {
          ...answer,
          answer: 'Outra resposta para a mesma chave.',
        }),
      ).rejects.toThrow('Identificador');
      expect(await repository.evidence(ownerA, materialA)).toHaveLength(1);
      expect(await repository.evidence(ownerB, materialA)).toHaveLength(0);
      expect((await repository.evidence(ownerA, materialA))[0]).toMatchObject({
        prompt_version: 'question-bundle-v3-variant0',
        criteria: ['Explique o mecanismo ou as condições essenciais do conceito com base no trecho.', 'Causa'],
        hints_used: [],
        previous_evidence_id: null,
      });
      const bank = await repository.questionBank(ownerA, materialA);
      const objective = bank.find((item) => item.conceptId === conceptA);
      expect(objective?.questions).toHaveLength(1);
      expect(objective?.questions[0]).toMatchObject({ promptVersion: 'question-bundle-v3-variant0', sourceExcerpt: 'A causa produz o efeito.' });
      expect((await repository.evidence(ownerA, materialA))[0]?.question_version_id).toBe(objective?.questions[0]?.id);
      await expect(repository.questionBank(ownerB, materialA)).rejects.toThrow('Material');
      const drill = await repository.focusedDrillContext(ownerA, materialA);
      expect(drill).toMatchObject({ conceptId: conceptA, observedGap: 'Faltou explicar a causa.', questionVariant: 0 });
      await expect(repository.focusedDrillContext(ownerB, materialA)).rejects.toThrow('Material');
      expect((await repository.evidence(ownerA, materialA))[0]?.attempt_context).toBe('STUDY');
      const dueTomorrow = await repository.dueReviews(ownerA, new Date(Date.now() + 2 * 24 * 60 * 60 * 1000));
      expect(dueTomorrow).toHaveLength(1);
      expect(dueTomorrow[0]).toMatchObject({
        conceptId: conceptA,
        intervalDays: 1,
        reviewCount: 0,
        lastStatus: 'INCOMPLETE',
      });
      const reminderNow = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
      await expect(repository.decideReviewReminder(ownerB, dueTomorrow[0]!.id, 'POSTPONE', reminderNow, 1)).rejects.toThrow('Revisão');
      const postponed = await repository.decideReviewReminder(ownerA, dueTomorrow[0]!.id, 'POSTPONE', reminderNow, 1);
      expect(postponed).toMatchObject({ status: 'SCHEDULED' });
      expect(await repository.decideReviewReminder(ownerA, dueTomorrow[0]!.id, 'POSTPONE', reminderNow, 1)).toEqual(postponed);
      expect(await repository.dueReviews(ownerA, reminderNow)).toHaveLength(0);
      expect(await repository.dueReviews(ownerA, new Date(reminderNow.getTime() + 2 * 24 * 60 * 60 * 1000))).toHaveLength(1);
      const skipped = await repository.decideReviewReminder(ownerA, dueTomorrow[0]!.id, 'SKIP', reminderNow);
      expect(skipped).toMatchObject({ status: 'CANCELLED' });
      expect(await repository.decideReviewReminder(ownerA, dueTomorrow[0]!.id, 'SKIP', reminderNow)).toEqual(skipped);
      expect(await repository.dueReviews(ownerA, new Date(reminderNow.getTime() + 2 * 24 * 60 * 60 * 1000))).toHaveLength(0);
      const foreignMaterial = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      await client.query(
        "INSERT INTO study_materials(id,title,content,created_at,owner_id,source_type) VALUES ($1,'Foreign','Foreign source text.',now(),$2,'TEXT')",
        [foreignMaterial, ownerB],
      );
      await expect(client.query(
        "INSERT INTO learning_evidence(id,owner_id,material_id,activity_type,prompt,answer,status,source_excerpt,previous_evidence_id) VALUES ($1,$2,$3,'COMPREHENSION','Explain','Foreign answer','SELF_REPORTED','Foreign source text.',$4)",
        ['dddddddd-dddd-4ddd-8ddd-dddddddddddd', ownerB, foreignMaterial, repeated.event.id],
      )).rejects.toMatchObject({ code: '23503' });
      await expect(
        repository.contestEvidence(
          ownerB,
          repeated.event.id,
          'Discordo deste resultado',
        ),
      ).rejects.toThrow('Evidência');
      await repository.contestEvidence(
        ownerA,
        repeated.event.id,
        'Discordo deste resultado',
      );
      const suggestions = await repository.suggestions(ownerA);
      expect(suggestions).toHaveLength(1);
      await expect(repository.requestRevisit(ownerB, repeated.event.id)).rejects.toThrow('Evidência');
      const requested = await Promise.all([
        repository.requestRevisit(ownerA, repeated.event.id),
        repository.requestRevisit(ownerA, repeated.event.id),
      ]);
      expect(requested[0]?.id).toBe(suggestions[0]!.id);
      expect(requested[1]?.id).toBe(suggestions[0]!.id);
      expect(await repository.suggestions(ownerA)).toHaveLength(1);
      const decisions = await Promise.allSettled([
        repository.decideSuggestion(ownerA, suggestions[0]!.id, { decision: 'ACCEPTED', title: 'Review the cause', durationMinutes: 40 }),
        repository.decideSuggestion(ownerA, suggestions[0]!.id, { decision: 'ACCEPTED', title: 'Review the cause', durationMinutes: 40 }),
      ]);
      expect(
        decisions.filter((result) => result.status === 'fulfilled').length,
      ).toBeGreaterThan(0);
      const tasksAfterDecision = await repository.tasks(ownerA);
      expect(tasksAfterDecision).toHaveLength(4);
      const revisit = tasksAfterDecision.find((task) => task.activity_type === 'REVISIT');
      expect(revisit).toMatchObject({ title: 'Review the cause', duration_minutes: 40 });
      expect(revisit?.study_suggestions[0]?.learning_evidence.id).toBe(repeated.event.id);
      expect((await repository.requestRevisit(ownerA, repeated.event.id)).status).toBe('ACCEPTED');
      const passedEvidenceId = 'aaaaaaaa-aaaa-4aaa-8aaa-eeeeeeeeeeee';
      await client.query(
        `INSERT INTO public.learning_evidence
         (id,owner_id,material_id,concept_id,activity_type,prompt,answer,status,diagnosis,source_excerpt)
         VALUES ($1,$2,$3,$4,'RETENTION','Explain the cause','The cause produces the effect','PASSED','Correct','A causa produz o efeito.')`,
        [passedEvidenceId, ownerA, materialA, conceptA],
      );
      const voluntary = await repository.requestRevisit(ownerA, passedEvidenceId);
      expect(voluntary).toMatchObject({ status: 'PENDING', evidence_id: passedEvidenceId });
      await repository.decideSuggestion(ownerA, voluntary.id, { decision: 'IGNORED' });
      expect((await repository.requestRevisit(ownerA, passedEvidenceId)).status).toBe('PENDING');
      expect((await repository.suggestions(ownerA)).filter((item) => item.evidence_id === passedEvidenceId)).toHaveLength(1);
      await expect(
        repository.decideSuggestion(ownerB, suggestions[0]!.id, { decision: 'ACCEPTED' }),
      ).rejects.toThrow('Sugestão');
      await expect(client.query(
        `INSERT INTO public.study_tasks(id,owner_id,material_id,title,activity_type)
         VALUES ($1,$2,$3,'Foreign task','READ')`,
        ['aaaaaaaa-aaaa-4aaa-8aaa-cccccccccccc', ownerB, materialA],
      )).rejects.toMatchObject({ code: '23503' });
      await expect(client.query(
        `INSERT INTO public.study_tasks(id,owner_id,concept_id,title,activity_type)
         VALUES ($1,$2,$3,'Unlinked concept task','READ')`,
        ['aaaaaaaa-aaaa-4aaa-8aaa-cccccccccccd', ownerA, conceptA],
      )).rejects.toMatchObject({ code: '23514' });
      await expect(client.query(
        `INSERT INTO public.learning_evidence
         (id,owner_id,material_id,activity_type,prompt,answer,status,source_excerpt)
         VALUES ($1,$2,$3,'COMPREHENSION','Prompt','Answer','SELF_REPORTED','A causa produz o efeito.')`,
        ['aaaaaaaa-aaaa-4aaa-8aaa-dddddddddddd', ownerB, materialA],
      )).rejects.toMatchObject({ code: '23503' });
      const followup = await workspace.evaluateActivity(ownerA, {
        ...answer,
        requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc',
        assisted: true,
        hintsUsed: ['Releia o trecho sobre a causa.'],
        previousEvidenceId: repeated.event.id,
      });
      expect((await repository.evidence(ownerA, materialA)).find((item) => item.id === followup.event.id)).toMatchObject({
        assisted: true,
        hints_used: ['Releia o trecho sobre a causa.'],
        previous_evidence_id: repeated.event.id,
      });
      await expect(workspace.evaluateActivity(ownerA, {
        ...answer,
        requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbd',
        previousEvidenceId: '77777777-7777-4777-8777-777777777777',
      })).rejects.toThrow('Tentativa anterior');
      await client.query(
        `INSERT INTO public.study_tasks(id,owner_id,title,activity_type)
         VALUES ($1,$2,'Independent task','READ')`,
        ['aaaaaaaa-aaaa-4aaa-8aaa-eeeeeeeeeeee', ownerA],
      );
      await client.query(
        `INSERT INTO public.study_sessions(id,concept_id,state,question,attempts,created_at,updated_at)
         VALUES ($1,$2,'QUESTION_READY','{}','[]',now(),now())`,
        ['aaaaaaaa-aaaa-4aaa-8aaa-ffffffffffff', conceptA],
      );
      await client.query('INSERT INTO public.concept_confidences(concept_id,value) VALUES ($1,3)', [conceptA]);
      await client.query(
        `INSERT INTO public.practice_projects(id,material_id,input_hash,focus_mode,payload,created_at)
         VALUES ($1,$2,'material-delete-fixture','OVERVIEW','{}',now())`,
        ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', materialA],
      );
      const projectTask = await repository.createTask(ownerA, { title: 'Build project', activityType: 'PRACTICE', projectId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
      expect(projectTask).toMatchObject({ material_id: materialA, project_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
      await expect(repository.createTask(ownerB, { title: 'Foreign project', activityType: 'PRACTICE', projectId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' })).rejects.toThrow('Projeto');
      expect((await repository.updateTask(ownerA, projectTask.id, { projectId: null })).project_id).toBeNull();
      await client.query('DELETE FROM public.study_materials WHERE id=$1', [materialA]);
      for (const [table, column] of [
        ['concepts', 'material_id'], ['concept_relations', 'material_id'],
        ['study_tasks', 'material_id'], ['learning_evidence', 'material_id'],
        ['practice_projects', 'material_id'],
      ]) {
        const rows = await client.query(`SELECT id FROM public.${table} WHERE ${column}=$1`, [materialA]);
        expect(rows.rows).toHaveLength(0);
      }
      expect((await client.query('SELECT id FROM public.study_sessions WHERE id=$1', ['aaaaaaaa-aaaa-4aaa-8aaa-ffffffffffff'])).rows).toHaveLength(0);
      expect((await client.query('SELECT concept_id FROM public.concept_confidences WHERE concept_id=$1', [conceptA])).rows).toHaveLength(0);
      expect((await client.query('SELECT id FROM public.evidence_contestations WHERE evidence_id=$1', [repeated.event.id])).rows).toHaveLength(0);
      expect((await client.query('SELECT id FROM public.study_suggestions WHERE evidence_id=$1', [repeated.event.id])).rows).toHaveLength(0);
      expect((await client.query('SELECT id FROM public.study_tasks WHERE id=$1', ['aaaaaaaa-aaaa-4aaa-8aaa-eeeeeeeeeeee'])).rows).toHaveLength(1);
    } finally {
      await prisma.$disconnect();
      client.release();
    }
  },
);

integrationTest('deleting an owned material cascades data and durably cleans its original file', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  const directory = await mkdtemp(join(tmpdir(), 'masterme-delete-'));
  const storage = new LocalMaterialStorage(directory);
  const service = new IngestionService(pool, storage);
  const owner = '11111111-1111-4111-8111-111111111111';
  const other = '77777777-7777-4777-8777-777777777777';
  const material = '22222222-2222-4222-8222-222222222222';
  try {
    await resetDatabase(client);
    await runMigrations(client, await projectMigrations());
    await client.query('INSERT INTO auth.users (id) VALUES ($1),($2)', [owner, other]);
    const key = await storage.save(material, 'original.txt', Buffer.from('Original source'));
    await client.query(
      "INSERT INTO study_materials (id,title,content,created_at,owner_id,storage_key,source_type) VALUES ($1,'Book','Original source',now(),$2,$3,'TEXT')",
      [material, owner, key],
    );
    await expect(service.deleteMaterial(material, other)).rejects.toThrow('Material');
    await client.query("INSERT INTO processing_jobs (id,material_id,type,stage,status) VALUES ($1,$2,'EXTRACT','QUEUED','PENDING')", ['33333333-3333-4333-8333-333333333333', material]);
    await expect(service.deleteMaterial(material, owner)).rejects.toThrow('Cancele a extração');
    await client.query("UPDATE processing_jobs SET status='CANCELLED' WHERE material_id=$1", [material]);
    await service.deleteMaterial(material, owner);
    expect((await client.query('SELECT id FROM study_materials WHERE id=$1', [material])).rows).toHaveLength(0);
    expect((await client.query('SELECT storage_key FROM material_file_deletions WHERE material_id=$1', [material])).rows).toHaveLength(1);
    await access(join(directory, key));
    const nextMaterial = '44444444-4444-4444-8444-444444444444';
    const nextKey = await storage.save(nextMaterial, 'next.txt', Buffer.from('Another source'));
    await client.query(
      "INSERT INTO study_materials (id,title,content,created_at,owner_id,storage_key,source_type) VALUES ($1,'Next','Another source',now(),$2,$3,'TEXT')",
      [nextMaterial, owner, nextKey],
    );
    await service.deleteMaterial(nextMaterial, owner);
    const remove = spyOn(storage, 'remove').mockImplementation(async (fileKey) => {
      if (fileKey === key) throw new Error('Volume unavailable');
      return LocalMaterialStorage.prototype.remove.call(storage, fileKey);
    });
    expect(await service.cleanupDeletedFileOnce()).toBe(false);
    expect((await client.query('SELECT attempts FROM material_file_deletions WHERE material_id=$1', [material])).rows[0].attempts).toBe(1);
    expect(await service.cleanupDeletedFileOnce()).toBe(true);
    await expect(access(join(directory, nextKey))).rejects.toThrow();
    remove.mockRestore();
    await client.query('UPDATE material_file_deletions SET run_after=now() WHERE material_id=$1', [material]);
    expect(await service.cleanupDeletedFileOnce()).toBe(true);
    expect((await client.query('SELECT 1 FROM material_file_deletions WHERE material_id=$1', [material])).rows).toHaveLength(0);
    await expect(access(join(directory, key))).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
    client.release();
  }
});

integrationTest('a cancelled extraction cannot persist a late result', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  const owner = '11111111-1111-4111-8111-111111111111';
  const materialId = '22222222-2222-4222-8222-222222222222';
  const jobId = '33333333-3333-4333-8333-333333333333';
  const repository = new PostgresMasterMeRepository(pool);
  const concept = {
    id: '44444444-4444-4444-8444-444444444444',
    materialId,
    name: 'Causa',
    description: 'A causa produz o efeito.',
    kind: 'NODE' as const,
    sourceExcerpt: 'A causa produz o efeito.',
    fundamentalPremises: ['A causa precede o efeito.'],
    edgeCases: ['Sem a causa, o efeito não ocorre.'],
    generatedLocale: 'pt-BR' as const,
    prerequisiteIds: [],
    nextIds: [],
  };
  try {
    await resetDatabase(client);
    await runMigrations(client, await projectMigrations());
    await client.query('INSERT INTO auth.users (id) VALUES ($1)', [owner]);
    await client.query(
      "INSERT INTO study_materials (id,title,content,created_at,owner_id,source_type,processing_status) VALUES ($1,'Book','A causa produz o efeito.',now(),$2,'TEXT','PROCESSING')",
      [materialId, owner],
    );
    expect((await client.query('SELECT material_kind FROM study_materials WHERE id=$1', [materialId])).rows[0].material_kind).toBeNull();
    await client.query(
      "INSERT INTO processing_jobs (id,material_id,type,stage,status) VALUES ($1,$2,'EXTRACT','EXTRACTING','PROCESSING')",
      [jobId, materialId],
    );
    await client.query("UPDATE processing_jobs SET status='CANCELLED' WHERE id=$1", [jobId]);
    await expect(repository.saveConcepts([concept], [], jobId)).rejects.toThrow('cancelada');
    expect((await client.query('SELECT id FROM concepts WHERE material_id=$1', [materialId])).rows).toHaveLength(0);
    await client.query("UPDATE processing_jobs SET status='PROCESSING' WHERE id=$1", [jobId]);
    await repository.saveConcepts([concept], [], jobId);
    expect((await client.query('SELECT status FROM processing_jobs WHERE id=$1', [jobId])).rows[0].status).toBe('DONE');
    expect((await client.query('SELECT processing_status FROM study_materials WHERE id=$1', [materialId])).rows[0].processing_status).toBe('READY');
    expect((await client.query('SELECT id FROM concepts WHERE material_id=$1', [materialId])).rows).toHaveLength(1);
    await client.query("UPDATE processing_jobs SET status='CANCELLED' WHERE id=$1 AND status='PROCESSING'", [jobId]);
    expect((await client.query('SELECT status FROM processing_jobs WHERE id=$1', [jobId])).rows[0].status).toBe('DONE');
    expect((await repository.findConceptsByMaterial(materialId)).map((item) => item.id)).toEqual([concept.id]);
    const historicalSessionId = '77777777-7777-4777-8777-777777777777';
    const historicalEvidenceId = '88888888-8888-4888-8888-888888888888';
    await client.query(
      "INSERT INTO study_sessions(id,concept_id,state,question,attempts,created_at,updated_at) VALUES ($1,$2,'QUESTION_READY','{}','[]',now(),now())",
      [historicalSessionId, concept.id],
    );
    await client.query(
      "INSERT INTO learning_evidence(id,owner_id,material_id,concept_id,activity_type,prompt,answer,status,source_excerpt) VALUES ($1,$2,$3,$4,'COMPREHENSION','Explain the cause','The cause precedes the effect','SELF_REPORTED','A causa produz o efeito.')",
      [historicalEvidenceId, owner, materialId, concept.id],
    );
    const historicalProjectId = 'aaaaaaaa-aaaa-4aaa-8aaa-bbbbbbbbbbbb';
    await client.query('INSERT INTO concept_confidences(concept_id,value) VALUES ($1,3)', [concept.id]);
    await client.query(
      "INSERT INTO practice_projects(id,material_id,input_hash,focus_mode,payload,created_at) VALUES ($1,$2,'reextract-history-fixture','OVERVIEW','{}',now())",
      [historicalProjectId, materialId],
    );
    const cancelledReextractId = '99999999-9999-4999-8999-999999999999';
    await client.query(
      "INSERT INTO processing_jobs (id,material_id,type,stage,status) VALUES ($1,$2,'EXTRACT','EXTRACTING','PROCESSING')",
      [cancelledReextractId, materialId],
    );
    await client.query("UPDATE processing_jobs SET status='CANCELLED' WHERE id=$1", [cancelledReextractId]);
    await expect(repository.saveConcepts([{ ...concept, id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }], [], cancelledReextractId)).rejects.toThrow('cancelada');
    expect((await repository.findConceptsByMaterial(materialId)).map((item) => item.id)).toEqual([concept.id]);
    const nextJobId = '55555555-5555-4555-8555-555555555555';
    const nextConcept = { ...concept, id: '66666666-6666-4666-8666-666666666666', name: 'Efeito' };
    await client.query(
      "INSERT INTO processing_jobs (id,material_id,type,stage,status) VALUES ($1,$2,'EXTRACT','EXTRACTING','PROCESSING')",
      [nextJobId, materialId],
    );
    await repository.saveConcepts([nextConcept], [], nextJobId);
    expect((await repository.findConceptsByMaterial(materialId)).map((item) => item.id)).toEqual([nextConcept.id]);
    expect((await repository.findConcept(concept.id))?.id).toBe(concept.id);
    expect((await client.query('SELECT id FROM study_sessions WHERE id=$1', [historicalSessionId])).rows).toHaveLength(1);
    expect((await client.query('SELECT id FROM learning_evidence WHERE id=$1', [historicalEvidenceId])).rows).toHaveLength(1);
    expect((await client.query('SELECT value FROM concept_confidences WHERE concept_id=$1', [concept.id])).rows[0].value).toBe(3);
    expect((await client.query('SELECT id FROM practice_projects WHERE id=$1', [historicalProjectId])).rows).toHaveLength(1);
    expect((await client.query('SELECT active_extraction_job_id FROM study_materials WHERE id=$1', [materialId])).rows[0].active_extraction_job_id).toBe(nextJobId);
  } finally {
    client.release();
  }
});

integrationTest('real HTTP and PostgreSQL complete a plan, diagnosis, suggestion and revisit across accounts', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const ownerA = '11111111-1111-4111-8111-111111111111';
  const ownerB = '77777777-7777-4777-8777-777777777777';
  const materialId = '22222222-2222-4222-8222-222222222222';
  const conceptId = '33333333-3333-4333-8333-333333333333';
  const requestId = '44444444-4444-4444-8444-444444444444';
  let evaluations = 0;
  const repository = new PrismaLearningWorkspaceRepository(prisma);
  const workspace = new LearningWorkspaceService(repository, {
    evaluateActivity: async () => {
      evaluations += 1;
      return { status: 'INCOMPLETE', missingPremises: ['Cause'], logicalBreak: null, feedback: 'Explain the cause.' };
    },
  }, questionProvider);
  const app = express();
  app.use(express.json());
  app.use('/api/learning', createLearningWorkspaceRouter(new LearningWorkspaceController(workspace), (req, res, next) => {
    const userId = req.header('x-test-user');
    if (userId !== ownerA && userId !== ownerB) { res.status(401).end(); return; }
    res.locals.userId = userId;
    next();
  }));
  app.use(errorHandler);
  let server: ReturnType<typeof app.listen> | undefined;
  try {
    await resetDatabase(client);
    await runMigrations(client, await projectMigrations());
    await client.query('INSERT INTO auth.users(id) VALUES ($1),($2)', [ownerA, ownerB]);
    await client.query(
      "INSERT INTO study_materials(id,title,content,created_at,owner_id,source_type) VALUES ($1,'Indexed queries','An index narrows candidate rows before filtering.',now(),$2,'TEXT')",
      [materialId, ownerA],
    );
    await client.query(
      "INSERT INTO concepts(id,material_id,name,description,kind,source_excerpt,fundamental_premises,edge_cases,prerequisite_ids,next_ids) VALUES ($1,$2,'Index','Narrows candidate rows','NODE','An index narrows candidate rows before filtering.','[\"The index narrows candidates.\"]','[\"A small table may use a scan.\"]','[]','[]')",
      [conceptId, materialId],
    );
    server = app.listen(0);
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Port unavailable');
    const base = `http://127.0.0.1:${address.port}/api/learning`;
    const send = (owner: string, path: string, method = 'GET', body?: object) => fetch(`${base}${path}`, {
      method,
      headers: { 'x-test-user': owner, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const idResponse = z.object({ data: z.object({ id: z.uuid() }).passthrough() });
    const goal = idResponse.parse(await (await send(ownerA, '/goals', 'POST', { title: 'Understand indexes', description: 'Study the source' })).json()).data;
    const plan = idResponse.parse(await (await send(ownerA, '/plans', 'POST', { title: 'Index study', goalId: goal.id, materialIds: [materialId] })).json()).data;
    expect((await send(ownerB, `/materials/${materialId}/outline`)).status).toBe(404);
    expect((await send(ownerB, `/goals/${goal.id}`, 'PATCH', { title: 'Foreign' })).status).toBe(404);
    const answer = { requestId, conceptId, activityType: 'APPLICATION', answer: 'I would use the index to narrow candidate rows before filtering.', assisted: false };
    const evaluationResponse = await send(ownerA, '/activities/answers', 'POST', answer);
    expect(evaluationResponse.status).toBe(201);
    const evaluated = z.object({ data: z.object({ event: z.object({ id: z.uuid() }), suggestion: z.object({ id: z.uuid() }) }) }).parse(await evaluationResponse.json()).data;
    expect(evaluations).toBe(1);
    const visibleSuggestions = z.object({ data: z.array(z.object({ learning_evidence: z.object({ id: z.uuid(), diagnosis: z.string(), prompt: z.string(), source_excerpt: z.string() }) })) }).parse(await (await send(ownerA, '/suggestions')).json()).data;
    expect(visibleSuggestions[0]?.learning_evidence.id).toBe(evaluated.event.id);
    expect(visibleSuggestions[0]?.learning_evidence.diagnosis).toBe('Explain the cause.');
    const accepted = await send(ownerA, `/suggestions/${evaluated.suggestion.id}/decision`, 'POST', { decision: 'ACCEPTED', title: 'Review index use', durationMinutes: 40, scheduledAt: '2026-10-19T10:00:00Z', planId: plan.id });
    expect(accepted.status).toBe(200);
    expect((await send(ownerB, `/suggestions/${evaluated.suggestion.id}/decision`, 'POST', { decision: 'ACCEPTED' })).status).toBe(404);
    const replay = await send(ownerA, '/activities/answers', 'POST', answer);
    expect(replay.status).toBe(201);
    expect(evaluations).toBe(1);
    const repeatedDecision = await send(ownerA, `/suggestions/${evaluated.suggestion.id}/decision`, 'POST', { decision: 'ACCEPTED' });
    expect(repeatedDecision.status).toBe(200);
    const tasks = z.object({ data: z.array(z.object({ id: z.uuid(), title: z.string() }).passthrough()) }).parse(await (await send(ownerA, '/tasks')).json()).data;
    expect(tasks.filter((task) => task.title === 'Review index use')).toHaveLength(1);
    const desk = z.object({ data: z.object({ tasks: z.array(z.object({ title: z.string() }).passthrough()) }).passthrough() }).parse(await (await send(ownerA, '/desk?date=2026-10-19&timezone=UTC')).json()).data;
    expect(desk.tasks.some((task) => task.title === 'Review index use')).toBe(true);
    const otherTasks = z.object({ data: z.array(z.unknown()) }).parse(await (await send(ownerB, '/tasks')).json()).data;
    expect(otherTasks).toHaveLength(0);
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    await prisma.$disconnect();
    client.release();
  }
});

const resetDatabase = async (client: PoolClient): Promise<void> => {
  await client.query('DROP SCHEMA IF EXISTS public CASCADE');
  await client.query('DROP SCHEMA IF EXISTS auth CASCADE');
  await client.query('CREATE SCHEMA public');
  await client.query('CREATE SCHEMA auth');
  await client.query('CREATE TABLE auth.users (id UUID PRIMARY KEY)');
};

integrationTest('relation integrity migration fails safely for legacy cross-material rows', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  try {
    await resetDatabase(client);
    const migrations = await projectMigrations();
    await runMigrations(client, migrations.filter((item) => item.name < '016_relation_material_integrity.sql'));
    await client.query("INSERT INTO auth.users(id) VALUES ('11111111-1111-4111-8111-111111111111')");
    await client.query(`INSERT INTO public.study_materials(id,title,content,created_at,owner_id)
      VALUES ('22222222-2222-4222-8222-222222222222','First','First',now(),'11111111-1111-4111-8111-111111111111'),
             ('33333333-3333-4333-8333-333333333333','Second','Second',now(),'11111111-1111-4111-8111-111111111111')`);
    await client.query(`INSERT INTO public.concepts
      (id,material_id,name,description,kind,source_excerpt,fundamental_premises,edge_cases,prerequisite_ids,next_ids)
      VALUES ('44444444-4444-4444-8444-444444444444','22222222-2222-4222-8222-222222222222','First','First','NODE','First','[]','[]','[]','[]'),
             ('55555555-5555-4555-8555-555555555555','33333333-3333-4333-8333-333333333333','Second','Second','NODE','Second','[]','[]','[]','[]')`);
    await client.query(`INSERT INTO public.concept_relations
      (id,material_id,from_concept_id,to_concept_id,relation_type,statement,justification,source_excerpt,provenance)
      VALUES ('66666666-6666-4666-8666-666666666666','22222222-2222-4222-8222-222222222222',
              '44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555',
              'ENABLES','Legacy','Legacy','First','EXTRACTED')`);
    await expect(runMigrations(client, migrations)).rejects.toThrow('Migration failed 016_relation_material_integrity.sql');
    const relation = await client.query("SELECT id FROM public.concept_relations WHERE id='66666666-6666-4666-8666-666666666666'");
    expect(relation.rows).toHaveLength(1);
    const ledger = await client.query("SELECT filename FROM public.schema_migrations WHERE filename='016_relation_material_integrity.sql'");
    expect(ledger.rows).toHaveLength(0);
  } finally {
    client.release();
  }
});

integrationTest('history ownership migration fails safely for legacy cross-owner tasks', async () => {
  if (!pool) throw new Error('Integration pool is unavailable');
  const client = await pool.connect();
  try {
    await resetDatabase(client);
    const migrations = await projectMigrations();
    await runMigrations(client, migrations.filter((item) => item.name < '017_material_history_ownership.sql'));
    await client.query(`INSERT INTO auth.users(id) VALUES
      ('11111111-1111-4111-8111-111111111111'),
      ('77777777-7777-4777-8777-777777777777')`);
    await client.query(`INSERT INTO public.study_materials(id,title,content,created_at,owner_id)
      VALUES ('22222222-2222-4222-8222-222222222222','First','First',now(),'11111111-1111-4111-8111-111111111111')`);
    await client.query(`INSERT INTO public.study_tasks(id,owner_id,material_id,title,activity_type)
      VALUES ('33333333-3333-4333-8333-333333333333','77777777-7777-4777-8777-777777777777',
              '22222222-2222-4222-8222-222222222222','Foreign','READ')`);
    await expect(runMigrations(client, migrations)).rejects.toThrow('Migration failed 017_material_history_ownership.sql');
    expect((await client.query("SELECT id FROM public.study_tasks WHERE id='33333333-3333-4333-8333-333333333333'")).rows).toHaveLength(1);
    expect((await client.query("SELECT filename FROM public.schema_migrations WHERE filename='017_material_history_ownership.sql'")).rows).toHaveLength(0);
  } finally {
    client.release();
  }
});

integrationTest(
  'real PostgreSQL preserves legacy data, rollback and serialization',
  async () => {
    if (!pool) throw new Error('Integration pool is unavailable');
    const migrations = await projectMigrations();
    const client = await pool.connect();
    try {
      await resetDatabase(client);
      expect((await runMigrations(client, migrations)).applied).toHaveLength(
        migrations.length,
      );
      await client.query(`INSERT INTO auth.users (id) VALUES
      ('11111111-1111-4111-8111-111111111111'),
      ('77777777-7777-4777-8777-777777777777'),
      ('88888888-8888-4888-8888-888888888888')`);
      const billing = new PostgresBillingRepository(pool);
      const reservations = await Promise.allSettled(
        Array.from({ length: 101 }, () =>
          billing.reserveCredits(
            '11111111-1111-4111-8111-111111111111',
            'INITIAL_EVALUATION',
            { enabled: true, globalDailyLimit: 1_000 },
          ),
        ),
      );
      expect(
        reservations.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(100);
      expect(
        reservations.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);
      const creditUsage = await client.query(`SELECT
      (SELECT credits FROM ai_credit_daily_usage WHERE owner_id='11111111-1111-4111-8111-111111111111')::int AS daily,
      (SELECT credits FROM ai_credit_monthly_usage WHERE owner_id='11111111-1111-4111-8111-111111111111')::int AS monthly,
      (SELECT count(*) FROM ai_credit_usage_events WHERE owner_id='11111111-1111-4111-8111-111111111111')::int AS events`);
      expect(creditUsage.rows).toEqual([{ daily: 100, monthly: null, events: 100 }]);

      const freeExtractionOwner = '77777777-7777-4777-8777-777777777777';
      await client.query(`INSERT INTO ai_credit_monthly_usage (owner_id,month_start,credits)
        VALUES ($1,date_trunc('month',now() AT TIME ZONE 'UTC')::date,999)`, [freeExtractionOwner]);
      for (let attempt = 0; attempt < 100; attempt += 1)
        await billing.reserveCredits(freeExtractionOwner, 'EXTRACTION', { enabled: true, globalDailyLimit: 1_000 });
      await expect(billing.reserveCredits(freeExtractionOwner, 'EXTRACTION', {
        enabled: true,
        globalDailyLimit: 1_000,
      })).rejects.toMatchObject({ code: 'AI_DAILY_CREDIT_LIMIT_REACHED' });

      const essentialFirst = await billing.createOrGetOrder({
        id: '66666666-6666-4666-8666-666666666666',
        ownerId: '11111111-1111-4111-8111-111111111111',
        planId: 'ESSENTIAL',
        amountInCents: 2_990,
        idempotencyKeyHash: 'a'.repeat(64),
      });
      await billing.confirmPayment({
        orderId: essentialFirst.order.id,
        transactionNsu: 'transaction-essential-first',
        invoiceSlug: 'invoice-essential-first',
        captureMethod: 'pix',
      });
      const essentialBeforeUpgrade = await client.query(
        "SELECT valid_until,credit_limit::int FROM billing_entitlements WHERE owner_id='11111111-1111-4111-8111-111111111111' AND plan_id='ESSENTIAL'",
      );
      const proSecond = await billing.createOrGetOrder({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01',
        ownerId: '11111111-1111-4111-8111-111111111111',
        planId: 'PRO',
        amountInCents: 24_900,
        idempotencyKeyHash: 'b'.repeat(64),
      });
      await billing.confirmPayment({
        orderId: proSecond.order.id,
        transactionNsu: 'transaction-pro-second',
        invoiceSlug: 'invoice-pro-second',
        captureMethod: 'pix',
      });
      const upgradeTiers = await client.query(
        "SELECT plan_id,credit_limit::int,credits_used::int,valid_until FROM billing_entitlements WHERE owner_id='11111111-1111-4111-8111-111111111111' ORDER BY plan_id",
      );
      expect(
        upgradeTiers.rows.map((row) => ({
          plan_id: row.plan_id,
          credit_limit: row.credit_limit,
          credits_used: row.credits_used,
        })),
      ).toEqual([
        { plan_id: 'ESSENTIAL', credit_limit: 1_500, credits_used: 0 },
        { plan_id: 'PRO', credit_limit: 15_000, credits_used: 0 },
      ]);
      expect(new Date(upgradeTiers.rows[0].valid_until).toISOString()).toBe(
        new Date(essentialBeforeUpgrade.rows[0].valid_until).toISOString(),
      );
      expect(
        await billing.getCreditBalance('11111111-1111-4111-8111-111111111111'),
      ).toMatchObject({ planId: 'PRO', periodLimit: 15_000, periodUsed: 0 });
      await billing.reserveCredits(
        '11111111-1111-4111-8111-111111111111',
        'INITIAL_EVALUATION',
        { enabled: true, globalDailyLimit: 1_000 },
      );
      const isolatedUsage = await client.query(
        "SELECT plan_id,credits_used::int FROM billing_entitlements WHERE owner_id='11111111-1111-4111-8111-111111111111' ORDER BY plan_id",
      );
      expect(isolatedUsage.rows).toEqual([
        { plan_id: 'ESSENTIAL', credits_used: 0 },
        { plan_id: 'PRO', credits_used: 1 },
      ]);
      const essentialRepurchase = await billing.createOrGetOrder({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02',
        ownerId: '11111111-1111-4111-8111-111111111111',
        planId: 'ESSENTIAL',
        amountInCents: 2_990,
        idempotencyKeyHash: '9'.repeat(64),
      });
      await billing.confirmPayment({
        orderId: essentialRepurchase.order.id,
        transactionNsu: 'transaction-essential-repeat',
        invoiceSlug: 'invoice-essential-repeat',
        captureMethod: 'pix',
      });
      const repeatedTier = await client.query(
        "SELECT plan_id,credit_limit::int,valid_until FROM billing_entitlements WHERE owner_id='11111111-1111-4111-8111-111111111111' ORDER BY plan_id",
      );
      expect(
        repeatedTier.rows.map((row) => ({
          plan_id: row.plan_id,
          credit_limit: row.credit_limit,
        })),
      ).toEqual([
        { plan_id: 'ESSENTIAL', credit_limit: 3_000 },
        { plan_id: 'PRO', credit_limit: 15_000 },
      ]);
      expect(new Date(repeatedTier.rows[0].valid_until).getTime()).toBe(
        new Date(essentialBeforeUpgrade.rows[0].valid_until).getTime() +
          30 * 24 * 60 * 60 * 1_000,
      );
      expect(new Date(repeatedTier.rows[1].valid_until).toISOString()).toBe(
        new Date(upgradeTiers.rows[1].valid_until).toISOString(),
      );

      const proFirst = await billing.createOrGetOrder({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01',
        ownerId: '77777777-7777-4777-8777-777777777777',
        planId: 'PRO',
        amountInCents: 24_900,
        idempotencyKeyHash: 'c'.repeat(64),
      });
      await billing.confirmPayment({
        orderId: proFirst.order.id,
        transactionNsu: 'transaction-pro-first',
        invoiceSlug: 'invoice-pro-first',
        captureMethod: 'pix',
      });
      const proBeforeDowngrade = await client.query(
        "SELECT valid_until,credit_limit::int FROM billing_entitlements WHERE owner_id='77777777-7777-4777-8777-777777777777' AND plan_id='PRO'",
      );
      const essentialSecond = await billing.createOrGetOrder({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02',
        ownerId: '77777777-7777-4777-8777-777777777777',
        planId: 'ESSENTIAL',
        amountInCents: 2_990,
        idempotencyKeyHash: 'd'.repeat(64),
      });
      await billing.confirmPayment({
        orderId: essentialSecond.order.id,
        transactionNsu: 'transaction-essential-second',
        invoiceSlug: 'invoice-essential-second',
        captureMethod: 'pix',
      });
      const downgradeTiers = await client.query(
        "SELECT plan_id,credit_limit::int,valid_until FROM billing_entitlements WHERE owner_id='77777777-7777-4777-8777-777777777777' ORDER BY plan_id",
      );
      expect(
        downgradeTiers.rows.map((row) => ({
          plan_id: row.plan_id,
          credit_limit: row.credit_limit,
        })),
      ).toEqual([
        { plan_id: 'ESSENTIAL', credit_limit: 1_500 },
        { plan_id: 'PRO', credit_limit: 15_000 },
      ]);
      expect(new Date(downgradeTiers.rows[1].valid_until).toISOString()).toBe(
        new Date(proBeforeDowngrade.rows[0].valid_until).toISOString(),
      );
      expect(
        await billing.getCreditBalance('77777777-7777-4777-8777-777777777777'),
      ).toMatchObject({ planId: 'PRO', periodLimit: 15_000 });

      const concurrentOrder = await billing.createOrGetOrder({
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccc01',
        ownerId: '88888888-8888-4888-8888-888888888888',
        planId: 'ESSENTIAL',
        amountInCents: 2_990,
        idempotencyKeyHash: 'e'.repeat(64),
      });
      const confirmation = {
        orderId: concurrentOrder.order.id,
        transactionNsu: 'transaction-concurrent',
        invoiceSlug: 'invoice-concurrent',
        captureMethod: 'pix',
      };
      await Promise.all([
        new PostgresBillingRepository(pool).confirmPayment(confirmation),
        new PostgresBillingRepository(pool).confirmPayment(confirmation),
      ]);
      const repeatedGrant = await client.query(
        'SELECT count(*)::int AS grants FROM billing_entitlement_grants WHERE order_id=$1',
        [concurrentOrder.order.id],
      );
      expect(repeatedGrant.rows).toEqual([{ grants: 1 }]);
      expect(
        await billing.getCreditBalance('88888888-8888-4888-8888-888888888888'),
      ).toMatchObject({ planId: 'ESSENTIAL', periodLimit: 1_500 });

      const reusedTransactionOrders = await Promise.all([
        billing.createOrGetOrder({
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccc02',
          ownerId: '88888888-8888-4888-8888-888888888888',
          planId: 'ESSENTIAL',
          amountInCents: 2_990,
          idempotencyKeyHash: '1'.repeat(64),
        }),
        billing.createOrGetOrder({
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccc03',
          ownerId: '88888888-8888-4888-8888-888888888888',
          planId: 'ESSENTIAL',
          amountInCents: 2_990,
          idempotencyKeyHash: '2'.repeat(64),
        }),
      ]);
      const reusedTransaction = await Promise.allSettled(
        reusedTransactionOrders.map(({ order: pendingOrder }, index) =>
          new PostgresBillingRepository(pool).confirmPayment({
            orderId: pendingOrder.id,
            transactionNsu: 'transaction-reused-concurrently',
            invoiceSlug: `invoice-reused-${index}`,
            captureMethod: 'pix',
          }),
        ),
      );
      expect(
        reusedTransaction.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      const reusedFailure = reusedTransaction.find(
        (result) => result.status === 'rejected',
      ) as PromiseRejectedResult | undefined;
      expect(reusedFailure?.reason).toMatchObject({
        code: 'PAYMENT_ALREADY_USED',
      });
      const reusedState = await client.query(
        "SELECT count(*) FILTER (WHERE status='PAID')::int AS paid,(SELECT count(*)::int FROM billing_entitlement_grants WHERE order_id IN ($1,$2)) AS grants FROM billing_orders WHERE id IN ($1,$2)",
        reusedTransactionOrders.map(
          ({ order: pendingOrder }) => pendingOrder.id,
        ),
      );
      expect(reusedState.rows).toEqual([{ paid: 1, grants: 1 }]);

      const webhookOrder = await billing.createOrGetOrder({
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddd01',
        ownerId: '88888888-8888-4888-8888-888888888888',
        planId: 'PRO',
        amountInCents: 24_900,
        idempotencyKeyHash: 'f'.repeat(64),
      });
      const webhookAdmissions = await Promise.allSettled(
        Array.from({ length: 20 }, (_, index) =>
          billing.recordWebhook({
            orderId: webhookOrder.order.id,
            eventKey: `event-${index}`,
            transactionNsu: `webhook-transaction-${index}`,
            invoiceSlug: `webhook-invoice-${index}`,
            amountInCents: 24_900,
          }),
        ),
      );
      expect(
        webhookAdmissions.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(5);
      expect(
        webhookAdmissions.filter((result) => result.status === 'rejected'),
      ).toHaveLength(15);
      const admittedEvents = await client.query(
        "SELECT id,event_key FROM billing_payment_events WHERE order_id=$1 AND event_type='WEBHOOK_RECEIVED' ORDER BY id",
        [webhookOrder.order.id],
      );
      expect(admittedEvents.rows).toHaveLength(5);
      const terminal = admittedEvents.rows[0];
      await client.query(
        "UPDATE billing_payment_events SET processed_at=now(),last_error_code='PAYMENT_NOT_CONFIRMED' WHERE id=$1",
        [terminal.id],
      );
      await expect(
        billing.recordWebhook({
          orderId: webhookOrder.order.id,
          eventKey: 'event-new-after-terminal',
          transactionNsu: 'webhook-transaction-new',
          invoiceSlug: 'webhook-invoice-new',
          amountInCents: 24_900,
        }),
      ).resolves.toBeNumber();
      expect(
        await billing.recordWebhook({
          orderId: webhookOrder.order.id,
          eventKey: terminal.event_key,
          transactionNsu: 'webhook-transaction-0',
          invoiceSlug: 'webhook-invoice-0',
          amountInCents: 24_900,
        }),
      ).toBe(Number(terminal.id));
      const terminalReplay = await client.query(
        'SELECT processed_at IS NOT NULL AS processed,attempts,last_error_code FROM billing_payment_events WHERE id=$1',
        [terminal.id],
      );
      expect(terminalReplay.rows).toEqual([
        {
          processed: true,
          attempts: 0,
          last_error_code: 'PAYMENT_NOT_CONFIRMED',
        },
      ]);
      const pendingBacklog = await client.query(
        "SELECT count(*)::int AS pending FROM billing_payment_events WHERE order_id=$1 AND event_type='WEBHOOK_RECEIVED' AND processed_at IS NULL",
        [webhookOrder.order.id],
      );
      expect(pendingBacklog.rows).toEqual([{ pending: 5 }]);
      await expect(
        billing.recordWebhook({
          orderId: webhookOrder.order.id,
          eventKey: 'event-overflow',
          transactionNsu: 'webhook-transaction-overflow',
          invoiceSlug: 'webhook-invoice-overflow',
          amountInCents: 24_900,
        }),
      ).rejects.toMatchObject({
        code: 'PAYMENT_WEBHOOK_BACKLOG',
      });
      await client.query(
        "UPDATE billing_payment_events SET processed_at=coalesce(processed_at,now()),lease_token=NULL,lease_expires_at=NULL WHERE order_id=$1 AND event_type='WEBHOOK_RECEIVED'",
        [webhookOrder.order.id],
      );

      for (let index = 0; index < 6; index += 1) {
        const distributedOrder = await billing.createOrGetOrder({
          id: `eeeeeeee-eeee-4eee-8eee-${String(index).padStart(12, '0')}`,
          ownerId: '88888888-8888-4888-8888-888888888888',
          planId: 'PRO',
          amountInCents: 24_900,
          idempotencyKeyHash: String(index + 3).repeat(64),
        });
        for (let eventIndex = 0; eventIndex < 2; eventIndex += 1) {
          await billing.recordWebhook({
            orderId: distributedOrder.order.id,
            eventKey: `distributed-${index}-${eventIndex}`,
            transactionNsu: `distributed-transaction-${index}-${eventIndex}`,
            invoiceSlug: `distributed-invoice-${index}-${eventIndex}`,
            amountInCents: 24_900,
          });
        }
      }
      const firstBillingInstance = new PostgresBillingRepository(pool);
      const secondBillingInstance = new PostgresBillingRepository(pool);
      const distributedClaims = (
        await Promise.all([
          firstBillingInstance.claimPendingWebhooks(5),
          secondBillingInstance.claimPendingWebhooks(5),
        ])
      ).flat();
      expect(distributedClaims).toHaveLength(5);
      expect(
        new Set(distributedClaims.map((event) => event.orderId)).size,
      ).toBe(5);
      expect(await secondBillingInstance.claimPendingWebhooks(5)).toEqual([]);
      const activeLeases = await client.query(
        "SELECT count(*)::int AS leases FROM billing_payment_events WHERE event_type='WEBHOOK_RECEIVED' AND processed_at IS NULL AND lease_expires_at>now()",
      );
      expect(activeLeases.rows).toEqual([{ leases: 5 }]);
      await Promise.all(
        distributedClaims.map((event) =>
          firstBillingInstance.finishWebhook(
            event.id,
            event.leaseToken,
            null,
            false,
          ),
        ),
      );
      const followingClaims =
        await secondBillingInstance.claimPendingWebhooks(5);
      expect(followingClaims).toHaveLength(5);
      expect(new Set(followingClaims.map((event) => event.orderId)).size).toBe(
        5,
      );

      await client.query(`INSERT INTO public.study_materials (id, title, content, created_at, owner_id)
      VALUES ('22222222-2222-4222-8222-222222222222', 'sentinela', 'não apagar', now(), '11111111-1111-4111-8111-111111111111')`);
      await client.query(`INSERT INTO public.concepts
      (id,material_id,name,description,kind,source_excerpt,fundamental_premises,edge_cases,prerequisite_ids,next_ids)
      VALUES ('44444444-4444-4444-8444-444444444444','22222222-2222-4222-8222-222222222222','Concorrência','Teste','NODE','não apagar','["premissa"]','["limite"]','[]','[]')`);
      await client.query(`INSERT INTO public.study_sessions
      (id,concept_id,state,question,attempts,created_at,updated_at)
      VALUES ('55555555-5555-4555-8555-555555555555','44444444-4444-4444-8444-444444444444','QUESTION_READY',
      '{"text":"Como funciona?","targetPremise":"premissa","expectedReasoningSteps":["explicar"]}','[]',now(),now())`);

      const firstRepository = new PostgresMasterMeRepository(pool);
      const secondRepository = new PostgresMasterMeRepository(pool);
      const tokenA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const tokenB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const claims = await Promise.all([
        firstRepository.claimSessionOperation(
          '55555555-5555-4555-8555-555555555555',
          1,
          'same-operation',
          tokenA,
        ),
        secondRepository.claimSessionOperation(
          '55555555-5555-4555-8555-555555555555',
          1,
          'same-operation',
          tokenB,
        ),
      ]);
      expect(claims.filter((version) => version !== undefined)).toEqual([1]);
      const winningIndex = claims.findIndex((version) => version === 1);
      await (
        winningIndex === 0 ? firstRepository : secondRepository
      ).releaseSessionOperation(
        '55555555-5555-4555-8555-555555555555',
        1,
        winningIndex === 0 ? tokenA : tokenB,
      );

      expect(
        await firstRepository.claimSessionOperation(
          '55555555-5555-4555-8555-555555555555',
          1,
          'same-operation',
          tokenA,
        ),
      ).toBe(1);
      await client.query(
        "UPDATE study_sessions SET pending_operation_started_at=now()-interval '11 minutes' WHERE id='55555555-5555-4555-8555-555555555555'",
      );
      expect(
        await firstRepository.renewSessionOperation(
          '55555555-5555-4555-8555-555555555555',
          1,
          tokenA,
        ),
      ).toBe(true);
      expect(
        await secondRepository.claimSessionOperation(
          '55555555-5555-4555-8555-555555555555',
          1,
          'same-operation',
          tokenB,
        ),
      ).toBeUndefined();
      await client.query(
        "UPDATE study_sessions SET pending_operation_started_at=now()-interval '11 minutes' WHERE id='55555555-5555-4555-8555-555555555555'",
      );
      expect(
        await secondRepository.claimSessionOperation(
          '55555555-5555-4555-8555-555555555555',
          1,
          'same-operation',
          tokenB,
        ),
      ).toBe(1);
      expect(
        await firstRepository.renewSessionOperation(
          '55555555-5555-4555-8555-555555555555',
          1,
          tokenA,
        ),
      ).toBe(false);
      const staleSession = await firstRepository.findSession(
        '55555555-5555-4555-8555-555555555555',
      );
      if (!staleSession) throw new Error('Integration session is unavailable');
      expect(
        await firstRepository.completeSessionOperation(
          { ...staleSession, version: 2 },
          1,
          tokenA,
        ),
      ).toBe(false);
      expect(
        await secondRepository.completeSessionOperation(
          { ...staleSession, version: 2 },
          1,
          tokenB,
        ),
      ).toBe(true);

      await resetDatabase(client);
      expect(
        (
          await runMigrations(client, migrations.slice(0, 12), {
            baselineFilenames: [],
          })
        ).applied,
      ).toHaveLength(12);
      await client.query(
        "INSERT INTO auth.users (id) VALUES ('11111111-1111-4111-8111-111111111111')",
      );
      await client.query(`INSERT INTO public.study_materials (id, title, content, created_at, owner_id)
      VALUES ('22222222-2222-4222-8222-222222222222', 'sentinela', 'não apagar', now(), '11111111-1111-4111-8111-111111111111')`);
      await client.query('DROP TABLE public.schema_migrations');
      expect(await runMigrations(client, migrations)).toEqual({
        baselined: 12,
        applied: migrations.slice(12).map(({ name }) => name),
      });
      expect(await runMigrations(client, migrations)).toEqual({
        baselined: 0,
        applied: [],
      });
      const sentinel = await client.query(
        "SELECT content FROM public.study_materials WHERE title = 'sentinela'",
      );
      expect(sentinel.rows).toEqual([{ content: 'não apagar' }]);

      await resetDatabase(client);
      expect(
        (
          await runMigrations(client, migrations.slice(0, 10), {
            baselineFilenames: [],
          })
        ).applied,
      ).toHaveLength(10);
      await client.query(
        "INSERT INTO auth.users (id) VALUES ('11111111-1111-4111-8111-111111111111')",
      );
      await client.query(`INSERT INTO public.study_materials (id, title, content, created_at, owner_id)
      VALUES ('22222222-2222-4222-8222-222222222222', 'legacy sentinel', 'preserve', now(), '11111111-1111-4111-8111-111111111111')`);
      await client.query('DROP TABLE public.schema_migrations');
      expect(await runMigrations(client, migrations)).toEqual({
        baselined: 10,
        applied: migrations.slice(10).map(({ name }) => name),
      });
      expect((await client.query(
        "SELECT content, locale FROM public.study_materials WHERE title = 'legacy sentinel'",
      )).rows).toEqual([{ content: 'preserve', locale: 'pt-BR' }]);

      await resetDatabase(client);
      await runMigrations(client, migrations.slice(0, 10), { baselineFilenames: [] });
      await client.query('DROP INDEX public.concepts_material_id_idx');
      await client.query('DROP TABLE public.schema_migrations');
      await expect(runMigrations(client, migrations)).rejects.toThrow('index:concepts.concepts_material_id_idx');
      expect((await client.query('SELECT COUNT(*)::int AS count FROM public.schema_migrations')).rows)
        .toEqual([{ count: 0 }]);

      await resetDatabase(client);
      expect(
        (
          await runMigrations(client, migrations.slice(0, 8), {
            baselineFilenames: [],
          })
        ).applied,
      ).toHaveLength(8);
      await client.query(`INSERT INTO public.study_materials (id, title, content, created_at)
      VALUES ('33333333-3333-4333-8333-333333333333', 'sentinela 009', 'preservar também', now())`);
      await expect(runMigrations(client, migrations)).rejects.toThrow(
        'Migration failed 009_user_ownership.sql',
      );
      const preOwnershipSentinel = await client.query(
        "SELECT content FROM public.study_materials WHERE title = 'sentinela 009'",
      );
      expect(preOwnershipSentinel.rows).toEqual([
        { content: 'preservar também' },
      ]);
      const ownershipLedger = await client.query(
        "SELECT filename FROM public.schema_migrations WHERE filename = '009_user_ownership.sql'",
      );
      expect(ownershipLedger.rows).toEqual([]);

      await resetDatabase(client);
      const broken = [
        {
          name: '001_initial.sql',
          sql: 'CREATE TABLE public.safe_table (id int);',
          checksum: checksumMigration(
            'CREATE TABLE public.safe_table (id int);',
          ),
        },
        {
          name: '002_broken.sql',
          sql: 'CREATE TABLE public.broken_table (id int); SELECT missing_column FROM public.broken_table;',
          checksum: checksumMigration(
            'CREATE TABLE public.broken_table (id int); SELECT missing_column FROM public.broken_table;',
          ),
        },
      ];
      await expect(
        runMigrations(client, broken, { baselineFilenames: [] }),
      ).rejects.toThrow('Migration failed 002_broken.sql');
      const rollbackState = await client.query(
        "SELECT to_regclass('public.safe_table') AS safe, to_regclass('public.broken_table') AS broken",
      );
      expect(rollbackState.rows[0]).toMatchObject({
        safe: 'safe_table',
        broken: null,
      });
      const ledger = await client.query(
        'SELECT filename FROM public.schema_migrations ORDER BY filename',
      );
      expect(ledger.rows).toEqual([{ filename: '001_initial.sql' }]);
    } finally {
      client.release();
    }

    const setup = await pool.connect();
    try {
      await resetDatabase(setup);
    } finally {
      setup.release();
    }
    const slowSql =
      'SELECT pg_sleep(0.15); CREATE TABLE public.serialized_once (id int);';
    const concurrentMigration = [
      {
        name: '001_initial.sql',
        sql: slowSql,
        checksum: checksumMigration(slowSql),
      },
    ];
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      const results = await Promise.all([
        runMigrations(first, concurrentMigration, { baselineFilenames: [] }),
        runMigrations(second, concurrentMigration, { baselineFilenames: [] }),
      ]);
      expect(results.flatMap((result) => result.applied)).toEqual([
        '001_initial.sql',
      ]);
    } finally {
      first.release();
      second.release();
    }
  },
  15_000,
);
