import { createHash } from 'node:crypto';
import type {
  ChapterBlueprintInput,
  ChapterBlueprintResult,
  ChapterReflowView,
  ExplainPassageInput,
  PassageExplanationResult,
} from '../contracts/reader-companion.service';
import { paginateChapterText, reflowChapterText } from '../domain/book-reflow';
import {
  buildZeroSpoilerWindow,
  findQuoteOffset,
  locateBlockForOffset,
} from '../domain/reader-companion';
import { UnprocessableEntityError } from '../errors';
import type { ReaderCompanionGateway } from '../ports/reader-companion.gateway';
import type { ReaderCompanionRepository } from '../repositories/reader-companion.repository';

const BLUEPRINT_VERSION = 'reader-blueprint-v2';
const EXPLAIN_VERSION = 'reader-explain-v2';
const MAX_BLUEPRINT_INPUT_CHARS = 36_000;

export class ReaderCompanionService {
  public constructor(
    private readonly repository: ReaderCompanionRepository,
    private readonly gateway: ReaderCompanionGateway,
    private readonly repairPdfIndex?: (materialId: string, ownerId: string) => Promise<void>,
  ) {}

  public async getChapterReflow(ownerId: string, materialId: string, unitId?: string): Promise<ChapterReflowView> {
    let source = await this.repository.getChapterSource(ownerId, materialId, unitId);
    // Transparently upgrade legacy PDF text indexes (uploaded before structured page-preserving XML parsing)
    // so already-uploaded books immediately gain exact 1-to-1 pages, heading hierarchy, and stripped running headers.
    if (source.sourceType === 'PDF' && !source.fullContent.includes('\f') && this.repairPdfIndex) {
      try {
        await this.repairPdfIndex(materialId, ownerId);
        // Re-fetch by materialId (unitId may have been regenerated during index repair; fall back cleanly if needed).
        try {
          source = await this.repository.getChapterSource(ownerId, materialId, unitId);
        } catch {
          source = await this.repository.getChapterSource(ownerId, materialId, undefined);
        }
      } catch {
        // Keep existing stored text if the original PDF file is temporarily unavailable.
      }
    }
    const paginated = paginateChapterText(source.fullContent, source.startOffset, source.endOffset);
    const blueprint = await this.repository.getLatestChapterBlueprint(source.materialId, source.unitId);
    return {
      materialId: source.materialId,
      unitId: source.unitId,
      unitTitle: source.unitTitle,
      sourceType: source.sourceType,
      pageNumber: paginated.pages[0]?.pageNumber ?? source.pageNumber,
      startOffset: source.startOffset,
      endOffset: source.endOffset,
      wordCount: paginated.wordCount,
      estimatedMinutes: paginated.estimatedMinutes,
      totalBookPages: paginated.totalBookPages,
      hasOriginalPages: paginated.hasOriginalPages,
      pages: paginated.pages,
      blocks: paginated.blocks,
      blueprint: blueprint ? { ...blueprint, cached: true } : null,
    };
  }

  public async getOrGenerateBlueprint(
    ownerId: string,
    materialId: string,
    input: ChapterBlueprintInput,
  ): Promise<ChapterBlueprintResult> {
    const source = await this.repository.getChapterSource(ownerId, materialId, input.unitId);
    if (source.chapterText.trim().length < 60) {
      throw new UnprocessableEntityError('Este capítulo não possui texto suficiente para gerar um guia.');
    }
    const locale = input.locale ?? source.locale;
    const goal = input.readingGoal?.trim() ? input.readingGoal.trim().slice(0, 240) : null;
    const boundedText = source.chapterText.slice(0, MAX_BLUEPRINT_INPUT_CHARS);
    const contentHash = createHash('sha256').update(boundedText).digest('hex');
    const inputHash = createHash('sha256')
      .update(JSON.stringify([BLUEPRINT_VERSION, source.materialId, source.unitId ?? 'full', contentHash, goal, locale]))
      .digest('hex');

    const cached = await this.repository.getCachedBlueprint(source.materialId, inputHash);
    if (cached) return { ...cached, cached: true };

    const raw = await this.gateway.generateChapterBlueprint({
      materialTitle: source.materialTitle,
      unitTitle: source.unitTitle,
      chapterText: boundedText,
      locale,
      readingGoal: goal,
    });

    const reflowed = reflowChapterText(source.chapterText, source.startOffset);
    const totalBlocks = Math.max(1, reflowed.blocks.length);

    const sectionMap = raw.sectionMap.map((item) => ({
      heading: item.heading.trim(),
      takeaway: item.takeaway.trim(),
      priority: item.priority,
      anchorQuote: item.anchorQuote.trim(),
      anchorOffset: findQuoteOffset(source.chapterText, source.startOffset, item.anchorQuote),
    }));

    const microChecks = raw.microChecks.map((check, index) => {
      const anchorOffset = findQuoteOffset(source.chapterText, source.startOffset, check.sourceQuote);
      const evenlySpaced = Math.min(
        totalBlocks - 1,
        Math.max(0, Math.floor(((index + 1) * totalBlocks) / (raw.microChecks.length + 1))),
      );
      return {
        id: `mc-${index + 1}`,
        kind: check.kind,
        prompt: check.prompt.trim(),
        answer: check.answer.trim(),
        sourceQuote: check.sourceQuote.trim(),
        anchorOffset,
        afterBlockIndex: locateBlockForOffset(reflowed.blocks, anchorOffset, evenlySpaced),
      };
    });

    const blueprint: ChapterBlueprintResult = {
      materialId: source.materialId,
      unitId: source.unitId,
      unitTitle: source.unitTitle,
      locale,
      readingGoal: goal,
      coreThesis: raw.coreThesis.trim(),
      mentalModels: raw.mentalModels.map((model) => ({
        title: model.title.trim(),
        summary: model.summary.trim(),
        whyItMatters: model.whyItMatters.trim(),
      })),
      sectionMap,
      microChecks,
      cached: false,
    };

    await this.repository.saveCachedBlueprint(source.materialId, inputHash, blueprint);
    return blueprint;
  }

  public async explainPassage(
    ownerId: string,
    materialId: string,
    input: ExplainPassageInput,
  ): Promise<PassageExplanationResult> {
    const source = await this.repository.getChapterSource(ownerId, materialId, input.unitId);
    const passage = input.passage.trim();
    if (passage.length < 15) {
      throw new UnprocessableEntityError('Selecione um trecho um pouco maior para explicar.');
    }
    const locale = input.locale ?? source.locale;
    const question = input.question?.trim() ? input.question.trim().slice(0, 300) : null;
    const priorContext = buildZeroSpoilerWindow(source.fullContent, input.passageOffset, 10_000);
    const inputHash = createHash('sha256')
      .update(JSON.stringify([EXPLAIN_VERSION, source.materialId, input.passageOffset, passage, question, locale]))
      .digest('hex');

    const cached = await this.repository.getCachedExplanation(source.materialId, inputHash);
    if (cached) return { ...cached, cached: true };

    const raw = await this.gateway.explainPassage({
      materialTitle: source.materialTitle,
      unitTitle: source.unitTitle,
      priorContext,
      passage,
      question,
      locale,
    });

    const explanation: PassageExplanationResult = {
      simpleExplanation: raw.simpleExplanation.trim(),
      analogy: raw.analogy?.trim() || null,
      prerequisiteNote: raw.prerequisiteNote?.trim() || null,
      suggestedCard: {
        prompt: raw.suggestedCard.prompt.trim(),
        answer: raw.suggestedCard.answer.trim(),
      },
      cached: false,
    };

    await this.repository.saveCachedExplanation(source.materialId, inputHash, explanation);
    return explanation;
  }
}
