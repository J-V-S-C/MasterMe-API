import { getEnvironment } from '../src/config/environment';
import { GeminiStructuredClient } from '../src/infra/llm/gemini-structured.client';
import { GeminiReaderCompanionGateway } from '../src/infra/llm/gemini-reader-companion.gateway';
import type { SupportedLocale } from '../src/application/domain/material';

interface ProviderOptions {
  id?: string;
  config?: {
    modelName?: string;
    fallbacks?: string[];
  };
}

interface CallContext {
  vars?: Record<string, string>;
}

/**
 * Custom Promptfoo provider that executes MasterMe's REAL production
 * GeminiReaderCompanionGateway (including Zod schemas, deterministic
 * quality gates, multi-model failover, and auto-repair).
 */
export default class MasterMeCompanionProvider {
  private readonly providerId: string;
  private readonly modelName?: string;
  private readonly fallbacks?: string[];

  constructor(options: ProviderOptions = {}) {
    this.providerId = options.id ?? `masterme:${options.config?.modelName ?? 'default'}`;
    this.modelName = options.config?.modelName;
    this.fallbacks = options.config?.fallbacks;
  }

  id(): string {
    return this.providerId;
  }

  async callApi(_prompt: string, context?: CallContext) {
    const vars = context?.vars ?? {};
    const baseEnv = getEnvironment();
    const env = {
      ...baseEnv,
      ...(this.modelName ? { MODEL_NAME: this.modelName } : {}),
      ...(this.fallbacks ? { GEMINI_MODEL_FALLBACKS: this.fallbacks } : {}),
    };

    const client = new GeminiStructuredClient(env);
    const gateway = new GeminiReaderCompanionGateway(client);
    const locale: SupportedLocale = vars.locale === 'en-US' ? 'en-US' : 'pt-BR';
    const operation = vars.operation ?? 'blueprint';

    if (operation === 'explain') {
      const result = await gateway.explainPassage({
        materialTitle: vars.materialTitle ?? 'Sample Book',
        unitTitle: vars.unitTitle ?? 'Chapter 1',
        priorContext: vars.priorContext ?? '',
        passage: vars.passage ?? '',
        question: vars.question || null,
        locale,
      });
      return { output: JSON.stringify(result, null, 2) };
    }

    const result = await gateway.generateChapterBlueprint({
      materialTitle: vars.materialTitle ?? 'Sample Book',
      unitTitle: vars.unitTitle ?? 'Chapter 1',
      chapterText: vars.chapterText ?? '',
      locale,
      readingGoal: vars.readingGoal || null,
    });
    return { output: JSON.stringify(result, null, 2) };
  }
}
