import { describe, expect, test } from 'bun:test';
import {
  detectLikelyLocale,
  evaluateBlueprintQuality,
  evaluateExplanationQuality,
  hasConceptualDepth,
  hasMetaFluff,
  isTrivialQuestion,
  isYesNoQuestion,
} from './ai-quality-eval';
import type {
  RawBlueprintOutput,
  RawPassageExplanationOutput,
} from '../contracts/reader-companion.service';

const sampleChapter = `
Append-only log segments sustain high write throughput because sequential disk I/O avoids random seeks.
However, updating the same key repeatedly would eventually exhaust disk space unless segments are periodically compacted in the background.
Compaction discards superseded entries and merges live keys into immutable SSTables, but rewriting live data introduces write amplification under heavy update workloads.
`.trim();

const validPtBlueprint: RawBlueprintOutput = {
  coreThesis:
    'Logs append-only garantem escrita rápida via I/O sequencial, mas exigem compactação periódica que introduz amplificação de escrita.',
  mentalModels: [
    {
      title: 'I/O sequencial em logs',
      summary: 'Anexar novos registros no fim do arquivo evita buscas aleatórias no disco e sustenta alta vazão de escrita.',
      whyItMatters: 'Explica por que bancos orientados a log superam atualizações aleatórias em carga intensa.',
    },
    {
      title: 'Trade-off da compactação',
      summary: 'Compactar segmentos descarta versões obsoletas, mas reescreve dados válidos em segundo plano.',
      whyItMatters: 'Mostra o equilíbrio direto entre economia de espaço e amplificação de escrita.',
    },
  ],
  sectionMap: [
    {
      heading: 'Logs append-only e compactação',
      takeaway: 'Segmentação e compactação impedem que o arquivo lote o disco.',
      priority: 'CORE',
      anchorQuote: 'Append-only log segments sustain high write throughput because sequential disk I/O avoids random seeks.',
    },
  ],
  microChecks: [
    {
      kind: 'MECHANISM',
      prompt: 'Por que segmentos append-only exigem compactação periódica mesmo oferecendo escrita mais rápida?',
      answer: 'Sem compactação, atualizações repetidas na mesma chave acumulariam versões obsoletas até esgotar o espaço em disco.',
      sourceQuote: 'updating the same key repeatedly would eventually exhaust disk space unless segments are periodically compacted',
    },
    {
      kind: 'PREDICT',
      prompt: 'Qual custo operacional a compactação introduz sob cargas intensas de atualização?',
      answer: 'Ela reescreve registros válidos em segundo plano para gerar SSTables, aumentando a amplificação de escrita no disco.',
      sourceQuote: 'rewriting live data introduces write amplification under heavy update workloads',
    },
  ],
};

describe('ai-quality-eval deterministic reliability gates', () => {
  test('passes high-signal concise Portuguese blueprint grounded in English chapter text', () => {
    const report = evaluateBlueprintQuality(validPtBlueprint, sampleChapter, 'pt-BR');
    expect(report.passed).toBe(true);
    expect(report.score).toBe(100);
    expect(report.issues).toEqual([]);
  });

  test('rejects trivial syntax questions like Go blank identifier (_) and CLI command lookups', () => {
    expect(isTrivialQuestion('Qual é a função do identificador em branco (_) em loops range em Go?')).toBe(true);
    expect(isTrivialQuestion('Which command formats Go source code automatically?')).toBe(true);
    expect(isYesNoQuestion('É possível usar slices sem alocar arrays em Go?')).toBe(true);
    expect(hasConceptualDepth('Por que a concatenação repetida de strings em loop gera custo quadrático?')).toBe(true);
    expect(hasMetaFluff('Neste capítulo, o autor apresenta os fundamentos de Go.')).toBe(true);
    expect(detectLikelyLocale('Logs append-only garantem escrita rápida sem buscas aleatórias no disco.')).toBe('pt-BR');
    expect(detectLikelyLocale('Append-only logs sustain fast writes without random disk seeks.')).toBe('en-US');

    const bad: RawBlueprintOutput = {
      ...validPtBlueprint,
      coreThesis: 'Neste capítulo, o autor apresenta conceitos de armazenamento em disco.',
      microChecks: [
        {
          kind: 'RECALL',
          prompt: 'Qual é a função do identificador em branco (_) em loops range em Go?',
          answer: 'Descartar valores não utilizados no loop.',
          sourceQuote: 'completely fabricated quote that does not exist anywhere in the chapter',
        },
        {
          kind: 'RECALL',
          prompt: 'É possível usar logs sem compactação?',
          answer: 'Não.',
          sourceQuote: 'another fabricated quote that cannot be anchored',
        },
      ],
    };

    const report = evaluateBlueprintQuality(bad, sampleChapter, 'pt-BR');
    expect(report.passed).toBe(false);
    const codes = new Set(report.issues.map((i) => i.code));
    expect(codes.has('META_FLUFF')).toBe(true);
    expect(codes.has('TRIVIA_QUESTION')).toBe(true);
    expect(codes.has('YES_NO_QUESTION')).toBe(true);
    expect(codes.has('UNGROUNDED_QUOTE')).toBe(true);
  });

  test('evaluates passage explanation locale, conciseness, and non-trivial suggested card', () => {
    const good: RawPassageExplanationOutput = {
      simpleExplanation:
        'Concatenar strings dentro de um loop cria uma nova cópia completa a cada iteração, elevando o custo para quadrático quando há muitos argumentos.',
      analogy: 'É como reescrever uma folha inteira do zero toda vez que você precisa adicionar uma palavra no final.',
      prerequisiteNote: null,
      suggestedCard: {
        prompt: 'Por que concatenar strings com += dentro de um loop pode ficar lento para muitos elementos?',
        answer: 'Porque cada iteração aloca e copia todo o conteúdo anterior novamente, gerando complexidade quadrática.',
      },
    };
    expect(evaluateExplanationQuality(good, 'pt-BR').passed).toBe(true);
  });
});
