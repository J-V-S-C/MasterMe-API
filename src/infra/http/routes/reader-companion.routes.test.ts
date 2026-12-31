import { describe, expect, test } from 'bun:test';
import type { Server } from 'node:http';
import type { MasterMeService } from '../../../application/services/masterme.service';
import type { ReaderCompanionService } from '../../../application/services/reader-companion.service';
import type { RequestHandler } from 'express';
import { createApp } from '../../../../server';
import { MasterMeController } from '../../controllers/masterme.controller';
import { ReaderCompanionController } from '../../controllers/reader-companion.controller';

const readerTestAuth: RequestHandler = (_req, res, next) => {
  res.locals.userId = '99999999-9999-4999-8999-999999999999';
  next();
};
const passthrough: RequestHandler = (_req, _res, next) => next();
const readerTestSecurity = [readerTestAuth, passthrough, passthrough] as const;

const MATERIAL_ID = '11111111-1111-4111-8111-111111111111';
const UNIT_ID = '22222222-2222-4222-8222-222222222222';

const withReaderServer = async (
  readerService: Partial<ReaderCompanionService>,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> => {
  const server: Server = createApp({
    study: new MasterMeController({} as MasterMeService, 100),
    reader: new ReaderCompanionController(readerService as ReaderCompanionService),
    security: readerTestSecurity,
  }).listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Port unavailable');
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
};

describe('reader companion HTTP routes', () => {
  test('validates UUIDs and returns reflowed chapter data', async () => {
    await withReaderServer(
      {
        getChapterReflow: async (_owner, materialId, unitId) => ({
          materialId,
          unitId: unitId ?? null,
          unitTitle: 'Chapter 1',
          sourceType: 'PDF',
          pageNumber: 1,
          startOffset: 0,
          endOffset: 100,
          wordCount: 20,
          estimatedMinutes: 1,
          totalBookPages: 1,
          hasOriginalPages: true,
          pages: [],
          blocks: [],
          blueprint: null,
        }),
      },
      async (baseUrl) => {
        const bad = await fetch(`${baseUrl}/api/reader/materials/not-a-uuid/reflow`);
        expect(bad.status).toBe(400);

        const ok = await fetch(`${baseUrl}/api/reader/materials/${MATERIAL_ID}/reflow?unitId=${UNIT_ID}`);
        expect(ok.status).toBe(200);
        const body = (await ok.json()) as { data: { unitTitle: string; unitId: string } };
        expect(body.data.unitTitle).toBe('Chapter 1');
        expect(body.data.unitId).toBe(UNIT_ID);
      },
    );
  });

  test('validates explain-passage payload and returns explanation', async () => {
    await withReaderServer(
      {
        explainPassage: async () => ({
          simpleExplanation: 'Clear explanation',
          analogy: 'Concrete analogy',
          prerequisiteNote: null,
          suggestedCard: { prompt: 'Q?', answer: 'A.' },
          cached: false,
        }),
      },
      async (baseUrl) => {
        const tooShort = await fetch(`${baseUrl}/api/reader/materials/${MATERIAL_ID}/explain-passage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ passage: 'short', passageOffset: 0 }),
        });
        expect(tooShort.status).toBe(400);

        const ok = await fetch(`${baseUrl}/api/reader/materials/${MATERIAL_ID}/explain-passage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            unitId: UNIT_ID,
            passage: 'Retrieval practice strengthens memory traces effectively.',
            passageOffset: 120,
          }),
        });
        expect(ok.status).toBe(200);
        const body = (await ok.json()) as { data: { simpleExplanation: string } };
        expect(body.data.simpleExplanation).toBe('Clear explanation');
      },
    );
  });
});
