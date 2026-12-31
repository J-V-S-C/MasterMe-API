import { GoogleGenAI } from '@google/genai';

interface ProviderOptions {
  id?: string;
  config?: {
    models?: string[];
    temperature?: number;
  };
}

/**
 * Custom Promptfoo grader provider backed by the official @google/genai SDK.
 * Runs natively on Bun (avoiding Promptfoo's Node-only undici HTTP interceptor)
 * and fails over cleanly across frontier judge models.
 */
export default class GeminiJudgeProvider {
  private readonly providerId: string;
  private readonly models: string[];
  private readonly temperature: number;

  constructor(options: ProviderOptions = {}) {
    this.models = options.config?.models ?? [
      process.env.EVAL_JUDGE_MODEL?.trim() || 'gemini-4-neon',
      'gemini-4-hydrogen',
      'gemini-3.1-flash-lite',
    ];
    this.providerId = options.id ?? `gemini-judge:${this.models[0]}`;
    this.temperature = options.config?.temperature ?? 0;
  }

  id(): string {
    return this.providerId;
  }

  async callApi(prompt: string) {
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      return { error: 'GEMINI_API_KEY is required for GeminiJudgeProvider.' };
    }
    const ai = new GoogleGenAI({ apiKey });

    let lastErr: unknown;
    for (const model of this.models) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            temperature: this.temperature,
            maxOutputTokens: 1024,
          },
        });
        const text = response.text?.trim();
        if (text) return { output: text };
      } catch (err) {
        lastErr = err;
      }
    }
    return {
      error: `All judge models failed (${this.models.join(', ')}): ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
    };
  }
}
