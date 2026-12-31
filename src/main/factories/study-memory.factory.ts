import type { Pool } from 'pg';
import type { StudyMemoryGateway } from '../../application/ports/study-memory.gateway';
import { StudyMemoryService } from '../../application/services/study-memory.service';
import { StudyMemoryController } from '../../infra/controllers/study-memory.controller';
import { PostgresStudyMemoryRepository } from '../../infra/repositories/postgres/postgres-study-memory.repository';

export function makeStudyMemoryFactory(pool: Pool, gateway: StudyMemoryGateway, hiddenConceptIds: (ownerId: string) => Promise<Set<string>>, dailyLimit = 50) {
  const repository = new PostgresStudyMemoryRepository(pool, hiddenConceptIds);
  const service = new StudyMemoryService(repository, gateway, dailyLimit);
  return { service, controller: new StudyMemoryController(service) };
}
