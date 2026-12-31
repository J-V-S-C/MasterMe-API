import type { Pool } from 'pg';
import type { GeminiStructuredClient } from '../../infra/llm/gemini-structured.client';
import type { ActivityAssessmentGateway } from '../../application/ports/activity-assessment.gateway';
import type { LearningWorkspaceRepository } from '../../application/repositories/learning-workspace.repository';
import type { IngestionService } from '../../infra/ingestion/ingestion.service';
import { PostgresInstructionRepository } from '../../infra/repositories/postgres/postgres-instruction.repository';
import { GeminiInstructionGateway } from '../../infra/llm/gemini-instruction.gateway';
import { InstructionService } from '../../application/services/instruction.service';
import { InstructionController } from '../../infra/controllers/instruction.controller';

export function makeInstructionFactory(pool: Pool, client: GeminiStructuredClient, assessment: ActivityAssessmentGateway, evidence: LearningWorkspaceRepository, events?: IngestionService) {
  const service = new InstructionService(new PostgresInstructionRepository(pool), new GeminiInstructionGateway(client), assessment, evidence);
  return { service, controller: new InstructionController(service, events) };
}
