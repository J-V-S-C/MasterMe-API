import { Router, type RequestHandler } from 'express';
import { authenticate } from '../../../middleware/authenticate';
import { bindAiUsageOwner } from '../../../middleware/ai-usage-context';
import { aiBurstRateLimit } from '../../../middleware/rate-limit';
import { validateRequest } from '../../../middleware/validate-request';
import {
  ReaderBlueprintBody,
  ReaderChapterQuery,
  ReaderExplainPassageBody,
  ReaderMaterialParams,
} from '../../../schemas/reader-companion.schema';
import type { ReaderCompanionController } from '../../controllers/reader-companion.controller';

export function createReaderCompanionRouter(
  controller: ReaderCompanionController,
  authenticateRequest: RequestHandler = authenticate,
): Router {
  const router = Router();
  router.use(authenticateRequest, bindAiUsageOwner, (_request, response, next) => {
    response.set('cache-control', 'private, no-store');
    next();
  });
  router.get(
    '/materials/:materialId/reflow',
    validateRequest({ params: ReaderMaterialParams, query: ReaderChapterQuery }),
    controller.reflow,
  );
  router.post(
    '/materials/:materialId/blueprint',
    aiBurstRateLimit,
    validateRequest({ params: ReaderMaterialParams, body: ReaderBlueprintBody }),
    controller.blueprint,
  );
  router.post(
    '/materials/:materialId/explain-passage',
    aiBurstRateLimit,
    validateRequest({ params: ReaderMaterialParams, body: ReaderExplainPassageBody }),
    controller.explainPassage,
  );
  return router;
}
