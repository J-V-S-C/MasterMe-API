import type { Pool } from 'pg';
import { z } from 'zod';
import type { ChapterSourceRecord } from '../../../application/contracts/reader-companion.service';
import type { ChapterBlueprint, PassageExplanation } from '../../../application/domain/reader-companion';
import { NotFoundError } from '../../../application/errors';
import type { ReaderCompanionRepository } from '../../../application/repositories/reader-companion.repository';

const BLUEPRINT_ARTIFACT_KIND = 'CHAPTER_BLUEPRINT';
const EXPLAIN_ARTIFACT_KIND = 'PASSAGE_EXPLAIN';

const ChapterSourceRowSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  source_type: z.string(),
  locale: z.enum(['pt-BR', 'en-US']),
  content: z.string(),
  unit_id: z.uuid().nullable(),
  unit_title: z.string().nullable(),
  page_number: z.number().int().nullable(),
  start_offset: z.number().int(),
  end_offset: z.number().int().nullable(),
});

export class PostgresReaderCompanionRepository implements ReaderCompanionRepository {
  public constructor(private readonly pool: Pool) {}

  public async getChapterSource(
    ownerId: string,
    materialId: string,
    unitId?: string,
  ): Promise<ChapterSourceRecord> {
    const result = await this.pool.query(
      `SELECT m.id, m.title, m.source_type, m.locale, m.content,
              u.id AS unit_id, u.title AS unit_title, u.page_number,
              COALESCE(u.start_offset, 0) AS start_offset, u.end_offset
       FROM study_materials m
       LEFT JOIN material_units u ON u.id = $3::uuid AND u.material_id = m.id
       WHERE m.id = $1 AND m.owner_id = $2 AND ($3::uuid IS NULL OR u.id IS NOT NULL)`,
      [materialId, ownerId, unitId ?? null],
    );
    const raw = result.rows[0];
    if (!raw) throw new NotFoundError(unitId ? 'Capítulo' : 'Material');
    const row = ChapterSourceRowSchema.parse(raw);
    const endOffset = row.end_offset ?? row.content.length;
    const chapterText = row.unit_id
      ? row.content.slice(row.start_offset, endOffset)
      : row.content;

    return {
      materialId: row.id,
      materialTitle: row.title,
      sourceType: row.source_type,
      locale: row.locale,
      unitId: row.unit_id,
      unitTitle: row.unit_title?.trim() || row.title,
      pageNumber: row.page_number,
      startOffset: row.start_offset,
      endOffset,
      chapterText,
      fullContent: row.content,
    };
  }

  public async getCachedBlueprint(
    materialId: string,
    inputHash: string,
  ): Promise<ChapterBlueprint | null> {
    const result = await this.pool.query<{ payload: ChapterBlueprint }>(
      `SELECT payload FROM generated_artifacts
       WHERE material_id = $1 AND kind = $2 AND input_hash = $3
       LIMIT 1`,
      [materialId, BLUEPRINT_ARTIFACT_KIND, inputHash],
    );
    return result.rows[0]?.payload ?? null;
  }

  public async getLatestChapterBlueprint(
    materialId: string,
    unitId: string | null,
  ): Promise<ChapterBlueprint | null> {
    const result = await this.pool.query<{ payload: ChapterBlueprint }>(
      `SELECT payload FROM generated_artifacts
       WHERE material_id = $1
         AND kind = $2
         AND (($3::text IS NULL AND payload->>'unitId' IS NULL) OR payload->>'unitId' = $3::text)
       ORDER BY created_at DESC
       LIMIT 1`,
      [materialId, BLUEPRINT_ARTIFACT_KIND, unitId],
    );
    return result.rows[0]?.payload ?? null;
  }

  public async saveCachedBlueprint(
    materialId: string,
    inputHash: string,
    blueprint: ChapterBlueprint,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO generated_artifacts (material_id, kind, input_hash, payload)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (kind, input_hash) DO UPDATE SET payload = EXCLUDED.payload`,
      [materialId, BLUEPRINT_ARTIFACT_KIND, inputHash, JSON.stringify(blueprint)],
    );
  }

  public async getCachedExplanation(
    materialId: string,
    inputHash: string,
  ): Promise<PassageExplanation | null> {
    const result = await this.pool.query<{ payload: PassageExplanation }>(
      `SELECT payload FROM generated_artifacts
       WHERE material_id = $1 AND kind = $2 AND input_hash = $3
       LIMIT 1`,
      [materialId, EXPLAIN_ARTIFACT_KIND, inputHash],
    );
    return result.rows[0]?.payload ?? null;
  }

  public async saveCachedExplanation(
    materialId: string,
    inputHash: string,
    explanation: PassageExplanation,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO generated_artifacts (material_id, kind, input_hash, payload)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (kind, input_hash) DO UPDATE SET payload = EXCLUDED.payload`,
      [materialId, EXPLAIN_ARTIFACT_KIND, inputHash, JSON.stringify(explanation)],
    );
  }
}
