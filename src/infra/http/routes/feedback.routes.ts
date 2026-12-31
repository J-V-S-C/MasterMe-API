import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { authenticate } from '../../../middleware/authenticate';
import { getValidated, validateRequest } from '../../../middleware/validate-request';
import { CreateFeedbackBodySchema } from '../../../schemas/feedback.schema';

export function createFeedbackRouter(
  pool: Pool,
  authenticateRequest: RequestHandler = authenticate,
): Router {
  const router = Router();
  router.use(authenticateRequest, (_req, res, next) => {
    res.set('cache-control', 'private, no-store');
    next();
  });

  router.post(
    '/',
    validateRequest({ body: CreateFeedbackBodySchema }),
    async (req, res, next) => {
      try {
        const ownerId = res.locals.userId;
        if (!ownerId) {
          res.status(401).json({ code: 'UNAUTHENTICATED', message: 'Authentication required.' });
          return;
        }
        const body = getValidated(res, 'body', CreateFeedbackBodySchema);
        const id = randomUUID();
        const comment = body.comment?.trim() || null;
        const targetSnippet = body.targetSnippet?.trim() || null;
        const routePath = body.routePath?.trim() || null;

        // Verify optional materialId belongs to the authenticated user before storing FK
        let safeMaterialId: string | null = null;
        if (body.materialId) {
          const owns = await pool.query(
            'SELECT 1 FROM study_materials WHERE id = $1 AND owner_id = $2',
            [body.materialId, ownerId],
          );
          if (owns.rowCount && owns.rowCount > 0) safeMaterialId = body.materialId;
        }

        let safeUnitId: string | null = null;
        if (body.unitId && safeMaterialId) {
          const validUnit = await pool.query(
            'SELECT 1 FROM material_units WHERE id = $1 AND material_id = $2',
            [body.unitId, safeMaterialId],
          );
          if (validUnit.rowCount && validUnit.rowCount > 0) safeUnitId = body.unitId;
        }

        const inserted = await pool.query<{ id: string; created_at: Date }>(
          `INSERT INTO user_feedback (
            id, owner_id, target_type, rating, reason_tag, comment,
            material_id, unit_id, target_snippet, route_path
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          RETURNING id, created_at`,
          [
            id,
            ownerId,
            body.targetType,
            body.rating,
            body.reasonTag ?? null,
            comment,
            safeMaterialId,
            safeUnitId,
            targetSnippet,
            routePath,
          ],
        );

        res.status(201).json({
          id: inserted.rows[0]!.id,
          createdAt: inserted.rows[0]!.created_at.toISOString(),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get('/', async (_req, res, next) => {
    try {
      const ownerId = res.locals.userId;
      if (!ownerId) {
        res.status(401).json({ code: 'UNAUTHENTICATED', message: 'Authentication required.' });
        return;
      }
      const rows = await pool.query(
        `SELECT id, target_type, rating, reason_tag, comment, material_id, unit_id, target_snippet, route_path, created_at
         FROM user_feedback
         WHERE owner_id = $1
         ORDER BY created_at DESC
         LIMIT 50`,
        [ownerId],
      );
      res.json(
        rows.rows.map((row) => ({
          id: row.id,
          targetType: row.target_type,
          rating: row.rating,
          reasonTag: row.reason_tag,
          comment: row.comment,
          materialId: row.material_id,
          unitId: row.unit_id,
          targetSnippet: row.target_snippet,
          routePath: row.route_path,
          createdAt: row.created_at,
        })),
      );
    } catch (error) {
      next(error);
    }
  });

  return router;
}
