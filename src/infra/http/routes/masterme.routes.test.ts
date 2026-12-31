import { describe, expect, spyOn, test } from 'bun:test';
import { Pool } from 'pg';
import type { Server } from 'node:http';
import { createApp } from '../../../../server';
import type { Concept } from '../../../application/domain/concept';
import type { MasterMeQuestion } from '../../../application/domain/assessment';
import type { Evaluation, IsomorphicProblem, EdgeCaseChallenge } from '../../../application/domain/assessment';
import type { PracticeProjectContent } from '../../../application/domain/practice-project';
import type { StudyMaterial } from '../../../application/domain/material';
import { InMemoryMasterMeRepository } from '../../repositories/in-memory/in-memory.masterme.repository';
import type { MasterMeRepository } from '../../../application/repositories/masterme.repository';
import { PostgresMasterMeRepository } from '../../repositories/postgres/postgres-masterme.repository';
import type { ExtractedKnowledge } from '../../../schemas/llm.schema';
import type { MasterMeLlmGateway } from '../../../application/ports/llm.gateway';
import { MasterMeService } from '../../../application/services/masterme.service';
import { StudySessionAggregate } from '../../../application/domain/study-session';
import { MasterMeController } from '../../controllers/masterme.controller';
import { testSecurity } from './test-security';

class EmptyFakeLlm implements MasterMeLlmGateway {
  public async generateStudyGuidance(): Promise<import('../../../application/domain/assessment').StudyGuidance> {
    return {
      hints: [
        { text: 'Think about what happens to earlier writes.', sourceQuote: 'rolls back all writes' },
        { text: 'Consider the boundary around the operations.', sourceQuote: 'one transaction' },
      ],
      workedExample: {
        steps: [{ text: 'Keep the related writes together so a failure undoes both.', sourceQuote: 'rolls back all writes' }],
        conclusion: 'A failed transfer leaves both balances unchanged.',
      },
    };
  }
  public async generateQuestionBundle(_concept: Concept): Promise<import('../../../schemas/llm.schema').QuestionBundle> {
    throw new Error('Not used in this test.');
  }
  public async extractKnowledge(
    _material: StudyMaterial,
  ): Promise<ExtractedKnowledge> {
    return { fragments: [] };
  }
  public async localizeKnowledge() {
    return { fragments: [] };
  }
  public async generateQuestion(_concept: Concept): Promise<MasterMeQuestion> {
    throw new Error('Not used in this test.');
  }
  public async evaluateAnswer(
    _concept: Concept,
    _question: MasterMeQuestion,
    _answer: string,
  ): Promise<Evaluation> {
    throw new Error('Not used in this test.');
  }
  public async generateEdgeCaseChallenge(
    _concept: Concept,
  ): Promise<EdgeCaseChallenge> {
    throw new Error('Not used in this test.');
  }
  public async evaluateEdgeCaseAnswer(
    _concept: Concept,
    _challenge: EdgeCaseChallenge,
    _answer: string,
  ): Promise<Evaluation> {
    throw new Error('Not used in this test.');
  }
  public async generatePracticeProject(
    _material: StudyMaterial,
    _concepts: Concept[],
    _priorities: import('../../../application/domain/practice-project').PrioritizedConcept[],
  ): Promise<PracticeProjectContent> {
    throw new Error('Not used in this test.');
  }
  public async generateIsomorphicProblem(
    _concepts: Concept[],
    _observedFailures: string[],
  ): Promise<IsomorphicProblem> {
    throw new Error('Not used in this test.');
  }
}

const withServer = async (
  run: (baseUrl: string) => Promise<void>,
  repository: MasterMeRepository = new InMemoryMasterMeRepository(),
  paymentsEnabled = true,
): Promise<void> => {
  const service = new MasterMeService(repository, new EmptyFakeLlm());
  const server: Server = createApp({ study: new MasterMeController(service, 100), security: testSecurity, paymentsEnabled }).listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Test port is unavailable.');
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
};

describe('guided study routes', () => {
  const seedGuidanceSession = (repository: InMemoryMasterMeRepository, ownerId = '11111111-1111-4111-8111-111111111111') => {
    const materialId = '33333333-3333-4333-8333-333333333333';
    const conceptId = '44444444-4444-4444-8444-444444444444';
    const sessionId = '55555555-5555-4555-8555-555555555555';
    const at = '2026-11-23T12:00:00.000Z';
    const source = 'A transfer uses one transaction. A failure rolls back all writes.';
    repository.saveMaterial({ id: materialId, title: 'Transactions', content: source, locale: 'en-US', createdAt: at }, ownerId);
    repository.saveConcepts([{
      id: conceptId, materialId, name: 'Atomicity', description: 'Related writes form one operation.',
      kind: 'AXIOM', sourceExcerpt: source, fundamentalPremises: ['A failure rolls back all writes.'],
      edgeCases: [], prerequisiteIds: [], nextIds: [], generatedLocale: 'en-US',
    }]);
    repository.saveSession(StudySessionAggregate.start({
      id: sessionId, conceptId, at,
      question: { text: 'What happens to the balances if a transfer fails midway, and why?', targetPremise: 'Atomicity', expectedReasoningSteps: ['Connect failure with rollback of both writes.'] },
    }).snapshot());
    return sessionId;
  };

  test('opens only requested guidance and restores the highest saved exposure without caching', async () => {
    const repository = new InMemoryMasterMeRepository();
    const sessionId = seedGuidanceSession(repository);
    await withServer(async (baseUrl) => {
      const endpoint = `${baseUrl}/api/sessions/${sessionId}/guidance`;
      const initial = await fetch(endpoint);
      expect(initial.status).toBe(200);
      expect(initial.headers.get('cache-control')).toBe('no-store');
      expect(await initial.json()).toEqual({ data: null });

      const open = (level: number) => fetch(endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ level }),
      });
      const hint = await open(1);
      expect(hint.status).toBe(200);
      expect(hint.headers.get('cache-control')).toBe('no-store');
      expect(await hint.json()).toMatchObject({ data: {
        level: 1, hints: [{ text: 'Think about what happens to earlier writes.' }], workedExample: null,
        assistance: { assisted: true, solutionRevealed: false },
      } });
      const reveal = await open(3);
      expect(reveal.status).toBe(200);
      expect(await reveal.json()).toMatchObject({ data: {
        level: 3, workedExample: { conclusion: 'A failed transfer leaves both balances unchanged.' },
        assistance: { assisted: true, solutionRevealed: true, assistanceLevel: 4 },
      } });
      const repeated = await open(1);
      expect(repeated.status).toBe(200);
      expect(await repeated.json()).toMatchObject({ data: { level: 3, assistance: { solutionRevealed: true } } });
      expect(await (await fetch(endpoint)).json()).toMatchObject({ data: { level: 3, assistance: { solutionRevealed: true } } });
    }, repository);
  });

  test('validates guidance levels before generation and hides another account session', async () => {
    const repository = new InMemoryMasterMeRepository();
    const sessionId = seedGuidanceSession(repository, '22222222-2222-4222-8222-222222222222');
    await withServer(async (baseUrl) => {
      const endpoint = `${baseUrl}/api/sessions/${sessionId}/guidance`;
      const post = (body: object) => fetch(endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      for (const body of [{}, { level: 0 }, { level: '1' }, { level: 3, prompt: 'Fake question' }]) {
        expect((await post(body)).status).toBe(400);
      }
      expect((await fetch(endpoint)).status).toBe(404);
      expect((await post({ level: 1 })).status).toBe(404);
    }, repository);
  });

  test('keeps opened guidance readable after approval without allowing new reveals', async () => {
    const repository = new InMemoryMasterMeRepository();
    const sessionId = seedGuidanceSession(repository);
    await withServer(async (baseUrl) => {
      const endpoint = `${baseUrl}/api/sessions/${sessionId}/guidance`;
      expect((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ level: 1 }) })).status).toBe(200);
      const saved = repository.findSession(sessionId);
      if (!saved) throw new Error('Expected seeded study session.');
      const aggregate = StudySessionAggregate.rehydrate(saved);
      aggregate.recordInitialAnswer('A failure rolls back both writes.', { status: 'PASSED', missingPremises: [], logicalBreak: null, feedback: 'Both writes are undone.' }, '2026-11-23T12:01:00.000Z');
      repository.saveSession(aggregate.snapshot());
      expect((await fetch(endpoint)).status).toBe(200);
      expect(await (await fetch(endpoint)).json()).toMatchObject({ data: { level: 1, workedExample: null } });
      expect((await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ level: 3 }) })).status).toBe(409);
    }, repository);
  });

  test('free launch discovery does not advertise unavailable payment routes', async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/`);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain('GET /api/billing/me');
      expect(body).not.toContain('POST /api/billing/checkouts');
      expect(body).not.toContain('POST /api/billing/orders/:id/reconcile');
    }, new InMemoryMasterMeRepository(), false);
  });
  test('does not mount routes without explicit authorization or a pool', () => {
    const service = new MasterMeService(new InMemoryMasterMeRepository(), new EmptyFakeLlm());
    expect(() => createApp({ study: new MasterMeController(service, 100) })).toThrow('explicit security middleware');
  });
  test.each([
    { rows: [] },
    {
      rows: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          title: 'Primeiro',
          created_at: new Date('2026-01-01T00:00:00.000Z'),
        },
        {
          id: '22222222-2222-4222-8222-222222222222',
          title: 'Segundo',
          created_at: new Date('2026-01-02T00:00:00.000Z'),
        },
      ],
    },
  ])('lista todos os materiais do PostgreSQL: %j', async ({ rows }) => {
    const pool = new Pool();
    const query = spyOn(pool, 'query').mockImplementation(async () => ({
      rows: [...rows],
      rowCount: rows.length,
      command: 'SELECT',
      oid: 0,
      fields: [],
    }));
    try {
      await withServer(async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/materials`);
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe(
          'private, max-age=0, must-revalidate',
        );
        const etag = response.headers.get('etag');
        expect(etag).toBeTruthy();
        expect(await response.json()).toEqual({
          data: rows.map((row) => ({
            id: row.id,
            title: row.title,
            locale: 'pt-BR',
            createdAt: row.created_at.toISOString(),
          })),
        });
        if (etag)
          expect(
            (
              await fetch(`${baseUrl}/api/materials`, {
                headers: { 'if-none-match': etag },
              })
            ).status,
          ).toBe(304);
        expect(query).toHaveBeenCalledTimes(etag ? 2 : 1);
      }, new PostgresMasterMeRepository(pool));
    } finally {
      query.mockRestore();
      await pool.end();
    }
  });

  test('rejects material without content in validation middleware', async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/materials`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Vazio', content: '  ' }),
      });
      expect(response.status).toBe(400);
      const payload: unknown = await response.json();
      expect(payload).toMatchObject({ code: 'VALIDATION_ERROR' });
    });
  });

  test('material kind correction validates input and keeps ownership', async () => {
    const repository = new InMemoryMasterMeRepository();
    const service = new MasterMeService(repository, new EmptyFakeLlm());
    const own = await service.createMaterial({ title: 'Reading', content: 'A source passage with enough content.' }, '11111111-1111-4111-8111-111111111111');
    const foreign = await service.createMaterial({ title: 'Private', content: 'Another source passage with enough content.' }, '22222222-2222-4222-8222-222222222222');
    await withServer(async (baseUrl) => {
      const update = (id: string, materialKind: string) => fetch(`${baseUrl}/api/materials/${id}/kind`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ materialKind }),
      });
      expect((await update(own.id, 'COURSE')).status).toBe(400);
      expect((await update(foreign.id, 'BOOK')).status).toBe(404);
      const response = await update(own.id, 'BOOK');
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: { id: own.id, materialKind: 'BOOK' } });
      expect(repository.findMaterial(foreign.id)?.materialKind).toBe('TEXT');
    }, repository);
  });

  test('retrieves an isomorphic problem by material without generating another', async () => {
    const repository = new InMemoryMasterMeRepository();
    const service = new MasterMeService(repository, new EmptyFakeLlm());
    const material = await service.createMaterial(
      { title: 'Exemplo', content: 'Texto de referência.' },
      '00000000-0000-0000-0000-000000000001',
    );
    await withServer(async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/materials/${material.id}/isomorphic-problem`,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: null });
    }, repository);
  });
});
