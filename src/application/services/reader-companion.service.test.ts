import { describe, expect, test } from 'bun:test';
import type { ChapterSourceRecord, RawBlueprintOutput, RawPassageExplanationOutput } from '../contracts/reader-companion.service';
import type { ChapterBlueprint, PassageExplanation } from '../domain/reader-companion';
import type { ReaderCompanionGateway } from '../ports/reader-companion.gateway';
import type { ReaderCompanionRepository } from '../repositories/reader-companion.repository';
import { ReaderCompanionService } from './reader-companion.service';

const sampleChapter = [
  'Chapter 1: Durable Memory',
  '',
  'Passive reading creates an illusion of competence because fluent recognition feels like recall.',
  '',
  'Retrieval practice strengthens memory traces by forcing the brain to reconstruct an explanation without looking at the page.',
  '',
  'Spacing retrieval attempts across expanding intervals keeps knowledge accessible for months.',
].join('\n');

const sampleFull = `Preface text before chapter one.\n\n${sampleChapter}\n\nChapter 2 Spoiler: Never show this later twist.`;
const chapterStart = sampleFull.indexOf(sampleChapter);

function makeDeps() {
  const blueprintCache = new Map<string, ChapterBlueprint>();
  const explainCache = new Map<string, PassageExplanation>();
  let blueprintCalls = 0;
  let explainCalls = 0;
  let lastPriorContext = '';

  const source: ChapterSourceRecord = {
    materialId: '11111111-1111-4111-8111-111111111111',
    materialTitle: 'Make It Stick',
    sourceType: 'PDF',
    locale: 'en-US',
    unitId: '22222222-2222-4222-8222-222222222222',
    unitTitle: 'Chapter 1: Durable Memory',
    pageNumber: 12,
    startOffset: chapterStart,
    endOffset: chapterStart + sampleChapter.length,
    chapterText: sampleChapter,
    fullContent: sampleFull,
  };

  const repository: ReaderCompanionRepository = {
    getChapterSource: async () => source,
    getCachedBlueprint: async (_mid, hash) => blueprintCache.get(hash) ?? null,
    getLatestChapterBlueprint: async () => [...blueprintCache.values()][0] ?? null,
    saveCachedBlueprint: async (_mid, hash, value) => { blueprintCache.set(hash, value); },
    getCachedExplanation: async (_mid, hash) => explainCache.get(hash) ?? null,
    saveCachedExplanation: async (_mid, hash, value) => { explainCache.set(hash, value); },
  };

  const gateway: ReaderCompanionGateway = {
    generateChapterBlueprint: async (): Promise<RawBlueprintOutput> => {
      blueprintCalls++;
      return {
        coreThesis: 'Durable retention comes from spaced retrieval, not passive rereading.',
        mentalModels: [
          {
            title: 'Illusion of Competence',
            summary: 'Fluent recognition while reading mimics true recall.',
            whyItMatters: 'Prevents wasting hours rereading without retaining.',
          },
          {
            title: 'Spaced Retrieval',
            summary: 'Reconstructing ideas over expanding intervals builds long-term memory.',
            whyItMatters: 'Turns short-term reading into permanent knowledge.',
          },
        ],
        sectionMap: [
          {
            heading: 'Why Passive Reading Fails',
            takeaway: 'Fluency feels like mastery even when recall fails.',
            priority: 'CORE',
            anchorQuote: 'Passive reading creates an illusion of competence',
          },
        ],
        microChecks: [
          {
            kind: 'MECHANISM',
            prompt: 'Why does retrieval practice outperform rereading?',
            answer: 'Because reconstructing the idea without looking strengthens the memory trace.',
            sourceQuote: 'Retrieval practice strengthens memory traces',
          },
        ],
      };
    },
    explainPassage: async (input): Promise<RawPassageExplanationOutput> => {
      explainCalls++;
      lastPriorContext = input.priorContext;
      return {
        simpleExplanation: 'Recognizing words on a page is much easier than pulling them from memory later.',
        analogy: 'Like recognizing a song on the radio versus playing it on guitar.',
        prerequisiteNote: null,
        suggestedCard: {
          prompt: 'Why does passive reading create an illusion of competence?',
          answer: 'Because fluent recognition while looking at the text feels like genuine recall.',
        },
      };
    },
  };

  return {
    service: new ReaderCompanionService(repository, gateway),
    getBlueprintCalls: () => blueprintCalls,
    getExplainCalls: () => explainCalls,
    getLastPriorContext: () => lastPriorContext,
  };
}

describe('ReaderCompanionService', () => {
  test('generates anchored chapter blueprint once and serves cached replays with zero extra AI calls', async () => {
    const { service, getBlueprintCalls } = makeDeps();
    const first = await service.getOrGenerateBlueprint('owner-1', '11111111-1111-4111-8111-111111111111', {
      unitId: '22222222-2222-4222-8222-222222222222',
    });
    expect(first.cached).toBe(false);
    expect(first.sectionMap[0]!.anchorOffset).toBe(sampleFull.indexOf('Passive reading creates an illusion'));
    expect(first.microChecks[0]!.afterBlockIndex).toBe(2);

    const second = await service.getOrGenerateBlueprint('owner-1', '11111111-1111-4111-8111-111111111111', {
      unitId: '22222222-2222-4222-8222-222222222222',
    });
    expect(second.cached).toBe(true);
    expect(getBlueprintCalls()).toBe(1);

    const reflow = await service.getChapterReflow('owner-1', '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
    expect(reflow.blocks.length).toBeGreaterThanOrEqual(3);
    expect(reflow.blueprint?.coreThesis).toBe(first.coreThesis);
  });

  test('explainPassage strictly limits priorContext to offsets before the selected passage (zero spoilers)', async () => {
    const { service, getExplainCalls, getLastPriorContext } = makeDeps();
    const passage = 'Retrieval practice strengthens memory traces by forcing the brain to reconstruct an explanation without looking at the page.';
    const offset = sampleFull.indexOf(passage);
    const result = await service.explainPassage('owner-1', '11111111-1111-4111-8111-111111111111', {
      unitId: '22222222-2222-4222-8222-222222222222',
      passage,
      passageOffset: offset,
    });
    expect(result.cached).toBe(false);
    expect(getLastPriorContext()).toContain('Passive reading creates');
    expect(getLastPriorContext()).not.toContain('Chapter 2 Spoiler');

    const replay = await service.explainPassage('owner-1', '11111111-1111-4111-8111-111111111111', {
      unitId: '22222222-2222-4222-8222-222222222222',
      passage,
      passageOffset: offset,
    });
    expect(replay.cached).toBe(true);
    expect(getExplainCalls()).toBe(1);
  });
});
