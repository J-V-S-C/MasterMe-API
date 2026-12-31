import type { RequestHandler } from 'express';
import type { InstructionService } from '../../application/services/instruction.service';
import { getValidated } from '../../middleware/validate-request';
import { IdParamsSchema } from '../../schemas/http.schema';
import { GenerateInstructionBodySchema, InstructionAnswerBodySchema, InstructionGuidanceBodySchema, ReassessmentBodySchema } from '../../schemas/instruction.schema';
import type { IngestionService } from '../ingestion/ingestion.service';

export class InstructionController {
  public constructor(private readonly service: InstructionService, private readonly events?: IngestionService) {}

  private async publish(ownerId: string, materialId: string, conceptId: string): Promise<void> {
    try { await this.events?.event('learning.evidence.updated', { materialId, conceptId }, ownerId); }
    catch { console.error(JSON.stringify({ level: 'error', operation: 'instruction-event', code: 'ACTIVITY_PUBLISH_FAILED' })); }
  }

  public readonly generate: RequestHandler = async (_req, res) => {
    const { id } = getValidated(res, 'params', IdParamsSchema);
    const body = getValidated(res, 'body', GenerateInstructionBodySchema);
    res.status(201).json({ data: await this.service.generate(res.locals.userId!, id, body) });
  };
  public readonly question: RequestHandler = async (_req, res) => {
    const { id } = getValidated(res, 'params', IdParamsSchema);
    res.json({ data: await this.service.question(res.locals.userId!, id) });
  };
  public readonly guidance: RequestHandler = async (_req, res) => {
    const { id } = getValidated(res, 'params', IdParamsSchema);
    res.json({ data: await this.service.guidance(res.locals.userId!, id) });
  };
  public readonly reveal: RequestHandler = async (_req, res) => {
    const { id } = getValidated(res, 'params', IdParamsSchema);
    const { level } = getValidated(res, 'body', InstructionGuidanceBodySchema);
    res.json({ data: await this.service.guidance(res.locals.userId!, id, level) });
  };
  public readonly answer: RequestHandler = async (_req, res) => {
    const { id } = getValidated(res, 'params', IdParamsSchema);
    const body = getValidated(res, 'body', InstructionAnswerBodySchema);
    const question = await this.service.question(res.locals.userId!, id);
    const outcome = await this.service.answer(res.locals.userId!, id, body);
    await this.publish(res.locals.userId!, question.materialId, question.conceptId);
    res.status(201).json({ data: outcome });
  };
  public readonly assessments: RequestHandler = async (_req, res) => {
    const { id } = getValidated(res, 'params', IdParamsSchema);
    res.json({ data: await this.service.assessments(res.locals.userId!, id) });
  };
  public readonly reassess: RequestHandler = async (_req, res) => {
    const { id } = getValidated(res, 'params', IdParamsSchema);
    const { requestId, reason } = getValidated(res, 'body', ReassessmentBodySchema);
    res.status(201).json({ data: await this.service.reassess(res.locals.userId!, id, requestId, reason) });
  };
}
