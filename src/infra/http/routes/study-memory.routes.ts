import { Router, type RequestHandler } from 'express';
import { authenticate } from '../../../middleware/authenticate';
import { bindAiUsageOwner } from '../../../middleware/ai-usage-context';
import { aiBurstRateLimit } from '../../../middleware/rate-limit';
import { validateRequest } from '../../../middleware/validate-request';
import { MemoryCardBody, MemoryCardParams, MemoryGenerationBody, MemoryListQuery, MemoryMaterialParams, MemoryQueueQuery, MemoryRatingBody, MemoryReminderBody, MemoryRevealBody, MemoryRevisionBody, MemoryStatsQuery } from '../../../schemas/study-memory.schema';
import type { StudyMemoryController } from '../../controllers/study-memory.controller';

export function createStudyMemoryRouter(controller: StudyMemoryController, authenticateRequest: RequestHandler = authenticate): Router {
  const router = Router();
  router.use(authenticateRequest, bindAiUsageOwner, (_request, response, next) => { response.set('cache-control', 'private, no-store'); next(); });
  router.get('/materials/:materialId/study-cards', validateRequest({ params: MemoryMaterialParams, query: MemoryListQuery }), controller.list);
  router.post('/materials/:materialId/study-cards/generate', aiBurstRateLimit, validateRequest({ params: MemoryMaterialParams, body: MemoryGenerationBody }), controller.generate);
  router.post('/materials/:materialId/study-cards', validateRequest({ params: MemoryMaterialParams, body: MemoryCardBody }), controller.create);
  router.patch('/study-cards/:id', validateRequest({ params: MemoryCardParams, body: MemoryRevisionBody }), controller.revise);
  router.get('/study-cards/:id/history', validateRequest({ params: MemoryCardParams }), controller.history);
  router.post('/study-cards/:id/reveal', validateRequest({ params: MemoryCardParams, body: MemoryRevealBody }), controller.reveal);
  router.post('/study-cards/:id/reviews', validateRequest({ params: MemoryCardParams, body: MemoryRatingBody }), controller.rate);
  router.get('/reviews/queue', validateRequest({ query: MemoryQueueQuery }), controller.queue);
  router.get('/reviews/stats', validateRequest({ query: MemoryStatsQuery }), controller.stats);
  router.post('/study-cards/:id/reminder', validateRequest({ params: MemoryCardParams, body: MemoryReminderBody }), controller.reminder);
  return router;
}
