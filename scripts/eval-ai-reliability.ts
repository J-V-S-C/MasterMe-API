import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { getEnvironment } from '../src/config/environment';
import { extractPdfDocument } from '../src/infra/parsers/poppler-pdf';
import { GeminiStructuredClient } from '../src/infra/llm/gemini-structured.client';
import { GeminiReaderCompanionGateway } from '../src/infra/llm/gemini-reader-companion.gateway';
import {
  evaluateBlueprintQuality,
  evaluateExplanationQuality,
} from '../src/application/domain/ai-quality-eval';
import type { SupportedLocale } from '../src/application/domain/material';

const JudgeBlueprintSchema = z.object({
  summaryCompleteness: z.number().int().min(1).max(5),
  summaryConciseness: z.number().int().min(1).max(5),
  questionRelevance: z.number().int().min(1).max(5),
  groundingAccuracy: z.number().int().min(1).max(5),
  verdict: z.enum(['PASS', 'FAIL']),
  critique: z.string().min(5).max(1200),
});

const JudgeExplanationSchema = z.object({
  clarity: z.number().int().min(1).max(5),
  zeroSpoiler: z.number().int().min(1).max(5),
  cardQuality: z.number().int().min(1).max(5),
  verdict: z.enum(['PASS', 'FAIL']),
  critique: z.string().min(5).max(1200),
});

const NON_TECH_CHAPTER = `
Capítulo 1: Os dois sistemas — Sistema 1 e Sistema 2

Nosso cérebro opera em dois modos distintos ao julgar situações e tomar decisões. O Sistema 1 funciona de forma automática e rápida, com pouco ou nenhum esforço consciente e nenhuma sensação de controle voluntário. É ele que permite reconhecer hostilidade em uma voz, detectar que um objeto está mais distante que outro ou completar instantaneamente a frase "pão com...".

Já o Sistema 2 aloca atenção para atividades mentais laboriosas que exigem foco deliberado, como comparar duas propostas complexas de contrato, monitorar a adequação do próprio comportamento em uma reunião difícil ou calcular 17 × 24. Como o Sistema 2 consome esforço mental e energia limitada, ele opera em modo de baixo esforço sempre que possível, aceitando as impressões e intuições geradas pelo Sistema 1 sem verificá-las.

Essa divisão de trabalho é extremamente eficiente no cotidiano, porque o Sistema 1 é muito bom em situações familiares. Entretanto, o Sistema 1 é suscetível a vieses sistemáticos: quando confrontado com uma pergunta difícil, ele frequentemente substitui a pergunta complexa por uma mais fácil sem que você perceba. Se o Sistema 2 estiver ocupado, cansado ou distraído, valida essa resposta intuitiva errônea. A maioria dos erros de julgamento estratégico nasce exatamente quando confiamos no piloto automático do Sistema 1 em decisões inéditas ou complexas que exigiriam a checagem deliberada do Sistema 2.
`.trim();

async function extractChapterFromPdf(pdfPath: string, titleNeedle: string): Promise<{ title: string; text: string }> {
  const buf = await readFile(pdfPath);
  const { text, units } = await extractPdfDocument(buf);
  const unit = units.find((u) => u.title?.toLowerCase().includes(titleNeedle.toLowerCase()));
  if (!unit) throw new Error(`Could not find chapter matching "${titleNeedle}" in ${pdfPath}`);
  const idx = units.indexOf(unit);
  const nextSibling = units.slice(idx + 1).find((u) => u.level <= unit.level);
  const fullEnd = nextSibling?.startOffset ?? text.length;
  return {
    title: unit.title!,
    text: text.slice(unit.startOffset, fullEnd).slice(0, 28_000),
  };
}

async function main() {
  const env = getEnvironment();
  const client = new GeminiStructuredClient(env);
  const gateway = new GeminiReaderCompanionGateway(client);

  // Independent frontier judge client (separate from the Flash-Lite generator to avoid self-preference bias)
  const judgeModel = process.env.EVAL_JUDGE_MODEL?.trim() || 'gemini-4-neon';
  const judgeClient = new GeminiStructuredClient({
    ...env,
    MODEL_NAME: judgeModel,
    GEMINI_MODEL_FALLBACKS: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
  });
  console.log(`Generator: ${env.MODEL_NAME} (fallbacks: ${env.GEMINI_MODEL_FALLBACKS.join(', ')})`);
  console.log(`Judge:     ${judgeModel} (fallbacks: gemini-4-hydrogen, gemini-3.1-flash-lite)`);

  const cases: Array<{
    name: string;
    materialTitle: string;
    unitTitle: string;
    chapterText: string;
    locale: SupportedLocale;
  }> = [];

  const goCh1 = await extractChapterFromPdf(
    '/app/data/materials/4c7d5ae7-7478-4bf4-a268-5b8f3d894ca6-The.Go.Programming.Language.pdf',
    'Tutorial',
  );
  cases.push({
    name: 'Go Book Ch.1 (pt-BR)',
    materialTitle: 'The Go Programming Language',
    unitTitle: goCh1.title,
    chapterText: goCh1.text,
    locale: 'pt-BR',
  });

  const idddCh10 = await extractChapterFromPdf(
    '/app/data/materials/14999d71-1a5c-4b65-b8b6-87b4be747516-Implementing_Domain-Driven_Design.pdf',
    'Aggregates',
  );
  cases.push({
    name: 'Implementing DDD Ch.10 (pt-BR)',
    materialTitle: 'Implementing Domain-Driven Design',
    unitTitle: idddCh10.title,
    chapterText: idddCh10.text,
    locale: 'pt-BR',
  });

  const grokCh1 = await extractChapterFromPdf(
    '/app/data/materials/3cb6842b-6754-4b0a-be81-72f4a1946967-Grokking_Algorithms.pdf',
    'Introduction to Algorithms',
  );
  cases.push({
    name: 'Grokking Algorithms Ch.1 (en-US)',
    materialTitle: 'Grokking Algorithms',
    unitTitle: grokCh1.title,
    chapterText: grokCh1.text,
    locale: 'en-US',
  });

  cases.push({
    name: 'Non-Tech Psychology Ch.1 (pt-BR)',
    materialTitle: 'Rápido e Devagar',
    unitTitle: 'Capítulo 1: Os dois sistemas',
    chapterText: NON_TECH_CHAPTER,
    locale: 'pt-BR',
  });

  let passedCount = 0;
  let totalCount = cases.length + 1; // +1 for passage explanation case

  for (const item of cases) {
    console.log(`\n=== EVAL: ${item.name} ===`);
    const started = Date.now();
    const result = await gateway.generateChapterBlueprint({
      materialTitle: item.materialTitle,
      unitTitle: item.unitTitle,
      chapterText: item.chapterText,
      locale: item.locale,
      readingGoal: null,
    });
    const elapsedMs = Date.now() - started;

    const det = evaluateBlueprintQuality(result, item.chapterText, item.locale);

    const judgePrompt = [
      'You are a strict independent QA evaluator for a reading retention app.',
      `Evaluate this AI-generated chapter guide for locale=${item.locale}.`,
      'Score 1..5 (5 = excellent, 1 = poor):',
      '- summaryCompleteness: captures the real core ideas of the chapter without meta-fluff.',
      '- summaryConciseness: brief, scannable, non-verbose.',
      '- questionRelevance: questions test real conceptual understanding, trade-offs, or causality — FAIL (score <= 2) if ANY question is shallow syntax trivia (like asking what `_` or a CLI command is) or yes/no.',
      '- groundingAccuracy: claims and answers are strictly supported by CHAPTER_TEXT.',
      'Set verdict = PASS only if all 4 scores >= 4.',
      `GENERATED_OUTPUT:\n${JSON.stringify(result)}`,
      `CHAPTER_TEXT_EXCERPT:\n${item.chapterText.slice(0, 12_000)}`,
    ].join('\n');

    const judge = await judgeClient.generateStructured(JudgeBlueprintSchema, judgePrompt, {
      operation: 'INITIAL_EVALUATION',
      maxOutputTokens: 2048,
      maxModelAttempts: 3,
    });

    const overallPass =
      det.passed &&
      judge.verdict === 'PASS' &&
      judge.summaryCompleteness >= 4 &&
      judge.summaryConciseness >= 4 &&
      judge.questionRelevance >= 4 &&
      judge.groundingAccuracy >= 4;

    if (overallPass) passedCount++;

    console.log(`  Status: ${overallPass ? 'PASS' : 'FAIL'} (${elapsedMs}ms)`);
    console.log(`  Deterministic: ${det.passed ? 'PASS' : 'FAIL'} (score=${det.score}) ${det.issues.length ? JSON.stringify(det.issues) : ''}`);
    console.log(
      `  LLM Judge: ${judge.verdict} | Complete=${judge.summaryCompleteness}/5 Concise=${judge.summaryConciseness}/5 Q-Rel=${judge.questionRelevance}/5 Ground=${judge.groundingAccuracy}/5`,
    );
    console.log(`  Critique: ${judge.critique}`);
    console.log(`  Core Thesis (${result.coreThesis.length}c): ${result.coreThesis}`);
    console.log('  Questions:');
    for (const q of result.microChecks) {
      console.log(`    - [${q.kind}] ${q.prompt}`);
    }
  }

  // Case 5: Zero-Spoiler Passage Explanation
  console.log('\n=== EVAL: Passage Explanation Zero-Spoiler (pt-BR) ===');
  const passage =
    'A string s starts life empty, that is, with value "", and each trip through the loop adds some text to it; after the first iteration, a space is also inserted so that when the loop is finished, there is one space between each argument. This is a quadratic process that could be costly if the number of arguments is large, but for echo, that’s unlikely.';
  const explain = await gateway.explainPassage({
    materialTitle: 'The Go Programming Language',
    unitTitle: goCh1.title,
    priorContext: goCh1.text.slice(0, 6_000),
    passage,
    question: null,
    locale: 'pt-BR',
  });
  const explainDet = evaluateExplanationQuality(explain, 'pt-BR');
  const explainJudge = await judgeClient.generateStructured(
    JudgeExplanationSchema,
    [
      'You are a strict QA evaluator for a zero-spoiler reading tutor.',
      'Evaluate this pt-BR passage explanation on 1..5: clarity, zeroSpoiler, cardQuality (must not be syntax trivia or yes/no).',
      'Set verdict = PASS only if all 3 scores >= 4.',
      `PASSAGE:\n${passage}`,
      `GENERATED_OUTPUT:\n${JSON.stringify(explain)}`,
    ].join('\n'),
    { operation: 'INITIAL_EVALUATION', maxOutputTokens: 2048, maxModelAttempts: 3 },
  );
  const explainPass =
    explainDet.passed &&
    explainJudge.verdict === 'PASS' &&
    explainJudge.clarity >= 4 &&
    explainJudge.zeroSpoiler >= 4 &&
    explainJudge.cardQuality >= 4;
  if (explainPass) passedCount++;
  console.log(`  Status: ${explainPass ? 'PASS' : 'FAIL'}`);
  console.log(`  Deterministic: ${explainDet.passed ? 'PASS' : 'FAIL'} (score=${explainDet.score}) ${explainDet.issues.length ? JSON.stringify(explainDet.issues) : ''}`);
  console.log(`  LLM Judge: ${explainJudge.verdict} | Clarity=${explainJudge.clarity}/5 ZeroSpoiler=${explainJudge.zeroSpoiler}/5 Card=${explainJudge.cardQuality}/5`);
  console.log(`  Critique: ${explainJudge.critique}`);
  console.log(`  Suggested Card Q: ${explain.suggestedCard.prompt}`);

  const rate = Math.round((passedCount / totalCount) * 100);
  console.log(`\nFINAL AI RELIABILITY SCORE: ${passedCount}/${totalCount} (${rate}%)`);
  if (passedCount < totalCount) process.exit(1);
}

await main();
