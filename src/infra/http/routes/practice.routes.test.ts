import { describe, expect, test } from 'bun:test';
import type { Server } from 'node:http';
import { createApp } from '../../../../server';
import type { Concept } from '../../../application/domain/concept';
import type { MasterMeQuestion } from '../../../application/domain/assessment';
import type { EdgeCaseChallenge, Evaluation, IsomorphicProblem } from '../../../application/domain/assessment';
import type { PracticeProjectContent, PrioritizedConcept } from '../../../application/domain/practice-project';
import type { StudyMaterial } from '../../../application/domain/material';
import { InMemoryMasterMeRepository } from '../../repositories/in-memory/in-memory.masterme.repository';
import type { ExtractedKnowledge } from '../../../schemas/llm.schema';
import type { MasterMeLlmGateway } from '../../../application/ports/llm.gateway';
import { MasterMeService } from '../../../application/services/masterme.service';
import { MasterMeController } from '../../controllers/masterme.controller';
import { testSecurity } from './test-security';

const passed: Evaluation = {
  status: 'PASSED',
  missingPremises: [],
  logicalBreak: null,
  feedback: 'Correto.',
};
class ApiFakeLlm implements MasterMeLlmGateway {
  public async generateStudyGuidance(): Promise<import('../../../application/domain/assessment').StudyGuidance> {
    throw new Error('Not used.');
  }
  public async generateQuestionBundle(_concept: Concept): Promise<import('../../../schemas/llm.schema').QuestionBundle> {
    return {
      explanation: { text: 'Como o contrato protege a política quando os detalhes variam?', targetPremise: 'Detalhes variam.', expectedReasoningSteps: ['Identificar a política.', 'Explicar a substituição.'], learningObjective: 'Explicar o contrato.', requiredIdeas: ['Política estável', 'Detalhe substituível'], commonMisconceptions: [] },
      reasoning: 'Por que o contrato reduz dependência dos detalhes neste material?',
      application: 'Como aplicar este contrato a uma pequena integração descrita no material?',
      challenge: 'Como o contrato se comporta quando não há variação útil dos detalhes?',
      retention: 'Sem consultar o material, explique como o contrato separa política e detalhe.',
      practice: 'Construa uma pequena integração que receba o detalhe por contrato.',
    };
  }
  public async extractKnowledge(): Promise<ExtractedKnowledge> {
    throw new Error('Not used.');
  }
  public async localizeKnowledge() {
    return { fragments: [] };
  }
  public async evaluateAnswer(
    _concept: Concept,
    _question: MasterMeQuestion,
    _answer: string,
  ): Promise<Evaluation> {
    return passed;
  }
  public async generateEdgeCaseChallenge(
    _concept: Concept,
  ): Promise<EdgeCaseChallenge> {
    throw new Error('Not used.');
  }
  public async evaluateEdgeCaseAnswer(
    _concept: Concept,
    _challenge: EdgeCaseChallenge,
    _answer: string,
  ): Promise<Evaluation> {
    return passed;
  }
  public async generatePracticeProject(
    _material: StudyMaterial,
    _concepts: Concept[],
    _priorities: PrioritizedConcept[],
  ): Promise<PracticeProjectContent> {
    return {
      title: 'Projeto',
      context: 'Contexto prático',
      goal: 'Aplicar o conceito',
      deliverables: ['Protótipo'],
      constraints: ['Manter desacoplamento'],
      firstStep: 'Definir contrato',
    };
  }
  public async generateIsomorphicProblem(): Promise<IsomorphicProblem> {
    throw new Error('Not used.');
  }
}

const setup = async (
  run: (
    baseUrl: string,
    material: StudyMaterial,
    concept: Concept,
  ) => Promise<void>,
) => {
  const repository = new InMemoryMasterMeRepository();
  const service = new MasterMeService(repository, new ApiFakeLlm());
  const material = await service.createMaterial(
    { title: 'Material', content: 'Trecho técnico.' },
    '11111111-1111-4111-8111-111111111111',
  );
  const concept: Concept = {
    id: '11111111-1111-4111-8111-111111111111',
    materialId: material.id,
    name: 'Contrato',
    description: 'Separa política de detalhe.',
    kind: 'AXIOM',
    sourceExcerpt: 'Trecho técnico.',
    fundamentalPremises: ['Detalhes variam.'],
    edgeCases: ['Não há variação.'],
    edgeCaseQuestion: 'Quando o contrato não compensa?',
    studyQuestion: {
      text: 'Como o contrato protege a política?',
      targetPremise: 'Detalhes variam.',
      expectedReasoningSteps: ['Separar política e detalhe'],
    },
    generatedLocale: 'pt-BR',
    prerequisiteIds: [],
    nextIds: [],
  };
  await repository.saveConcepts([concept]);
  const server: Server = createApp({ study: new MasterMeController(service, 100), security: testSecurity }).listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Port is unavailable.');
  try {
    await run(`http://127.0.0.1:${address.port}`, material, concept);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
};

describe('new journey routes', () => {
  test('creates, lists and removes confidence', async () =>
    setup(async (baseUrl, material, concept) => {
      expect(
        (
          await fetch(`${baseUrl}/api/concepts/${concept.id}/confidence`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ value: 2 }),
          })
        ).status,
      ).toBe(200);
      const listed = await fetch(
        `${baseUrl}/api/materials/${material.id}/confidences`,
      );
      expect(await listed.json()).toMatchObject({
        data: [{ conceptId: concept.id, value: 2 }],
      });
      expect(
        (
          await fetch(`${baseUrl}/api/concepts/${concept.id}/confidence`, {
            method: 'DELETE',
          })
        ).status,
      ).toBe(204);
    }));

  test('generates, lists and retrieves practice projects without a session', async () =>
    setup(async (baseUrl, material) => {
      const preview = await fetch(
        `${baseUrl}/api/materials/${material.id}/practice-focus`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ focusMode: 'OVERVIEW' }),
        },
      );
      expect(await preview.json()).toMatchObject({
        data: { focusMode: 'OVERVIEW', priorities: [{ name: 'Contrato' }] },
      });
      const created = await fetch(
        `${baseUrl}/api/materials/${material.id}/practice-projects`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ focusMode: 'OVERVIEW' }),
        },
      );
      expect(created.status).toBe(201);
      const payload = (await created.json()) as { data: { id: string } };
      expect(
        (
          await fetch(
            `${baseUrl}/api/materials/${material.id}/practice-projects`,
          )
        ).status,
      ).toBe(200);
      expect(
        (await fetch(`${baseUrl}/api/practice-projects/${payload.data.id}`))
          .status,
      ).toBe(200);
      const context = await fetch(
        `${baseUrl}/api/materials/${material.id}/practice-context`,
      );
      expect(await context.json()).toMatchObject({
        data: {
          knowledgeMap: [
            { concept: { id: '11111111-1111-4111-8111-111111111111' } },
          ],
          confidences: [],
          performance: [{ performanceNeed: null }],
          projects: [{ id: payload.data.id }],
        },
      });
    }));

  test('approved explanation allows requesting and answering an edge case', async () =>
    setup(async (baseUrl, _material, concept) => {
      const started = await fetch(
        `${baseUrl}/api/concepts/${concept.id}/sessions`,
        { method: 'POST' },
      );
      const session = (await started.json()) as { data: { id: string } };
      const answer =
        'A política fica estável enquanto o detalhe pode ser substituído.';
      await fetch(`${baseUrl}/api/sessions/${session.data.id}/answers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ answer }),
      });
      const requested = await fetch(
        `${baseUrl}/api/sessions/${session.data.id}/edge-case`,
        { method: 'POST' },
      );
      expect(await requested.json()).toMatchObject({
        data: { state: 'EXPLANATION_PASSED', edgeCaseStatus: 'READY' },
      });
      const reviewed = await fetch(
        `${baseUrl}/api/sessions/${session.data.id}/edge-case/answers`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            answer:
              'Eu compararia o custo do contrato com a chance real de variação.',
          }),
        },
      );
      expect(await reviewed.json()).toMatchObject({
        data: { state: 'EXPLANATION_PASSED', edgeCaseStatus: 'PASSED' },
      });
    }));
});
