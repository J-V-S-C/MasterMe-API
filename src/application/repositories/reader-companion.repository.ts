import type { ChapterBlueprint, PassageExplanation } from '../domain/reader-companion';
import type { ChapterSourceRecord } from '../contracts/reader-companion.service';

export interface ReaderCompanionRepository {
  getChapterSource(ownerId: string, materialId: string, unitId?: string): Promise<ChapterSourceRecord>;
  getCachedBlueprint(materialId: string, inputHash: string): Promise<ChapterBlueprint | null>;
  getLatestChapterBlueprint(materialId: string, unitId: string | null): Promise<ChapterBlueprint | null>;
  saveCachedBlueprint(materialId: string, inputHash: string, blueprint: ChapterBlueprint): Promise<void>;
  getCachedExplanation(materialId: string, inputHash: string): Promise<PassageExplanation | null>;
  saveCachedExplanation(materialId: string, inputHash: string, explanation: PassageExplanation): Promise<void>;
}
