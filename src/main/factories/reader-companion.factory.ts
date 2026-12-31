import type { Pool } from 'pg';
import { ReaderCompanionService } from '../../application/services/reader-companion.service';
import { ReaderCompanionController } from '../../infra/controllers/reader-companion.controller';
import { GeminiReaderCompanionGateway } from '../../infra/llm/gemini-reader-companion.gateway';
import type { GeminiStructuredClient } from '../../infra/llm/gemini-structured.client';
import { PostgresReaderCompanionRepository } from '../../infra/repositories/postgres/postgres-reader-companion.repository';

export const makeReaderCompanionFactory = (
  pool: Pool,
  structuredClient: GeminiStructuredClient,
  repairPdfIndex?: (materialId: string, ownerId: string) => Promise<void>,
): { service: ReaderCompanionService; controller: ReaderCompanionController } => {
  const repository = new PostgresReaderCompanionRepository(pool);
  const gateway = new GeminiReaderCompanionGateway(structuredClient);
  const service = new ReaderCompanionService(repository, gateway, repairPdfIndex);
  return { service, controller: new ReaderCompanionController(service) };
};
