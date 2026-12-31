import { Router, type RequestHandler } from 'express';
import type { InstructionController } from '../../controllers/instruction.controller';
import { authenticate } from '../../../middleware/authenticate';
import { bindAiUsageOwner } from '../../../middleware/ai-usage-context';
import { validateRequest } from '../../../middleware/validate-request';
import { aiBurstRateLimit } from '../../../middleware/rate-limit';
import { IdParamsSchema } from '../../../schemas/http.schema';
import { GenerateInstructionBodySchema, InstructionAnswerBodySchema, InstructionGuidanceBodySchema, ReassessmentBodySchema } from '../../../schemas/instruction.schema';

export function createInstructionRouter(controller: InstructionController, authenticateRequest: RequestHandler = authenticate) {
  const router = Router();
  router.use(authenticateRequest, bindAiUsageOwner);
  router.use((_req, res, next) => { res.set('cache-control', 'no-store'); next(); });
  router.post('/concepts/:id/instruction-questions', aiBurstRateLimit, validateRequest({ params: IdParamsSchema, body: GenerateInstructionBodySchema }), controller.generate);
  router.get('/instruction-questions/:id', validateRequest({ params: IdParamsSchema }), controller.question);
  router.get('/instruction-questions/:id/guidance', validateRequest({ params: IdParamsSchema }), controller.guidance);
  router.post('/instruction-questions/:id/guidance', validateRequest({ params: IdParamsSchema, body: InstructionGuidanceBodySchema }), controller.reveal);
  router.post('/instruction-questions/:id/answers', aiBurstRateLimit, validateRequest({ params: IdParamsSchema, body: InstructionAnswerBodySchema }), controller.answer);
  router.get('/evidence/:id/assessments', validateRequest({ params: IdParamsSchema }), controller.assessments);
  router.post('/evidence/:id/assessments', aiBurstRateLimit, validateRequest({ params: IdParamsSchema, body: ReassessmentBodySchema }), controller.reassess);
  return router;
}
