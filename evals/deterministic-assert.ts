import {
  evaluateBlueprintQuality,
  evaluateExplanationQuality,
} from '../src/application/domain/ai-quality-eval';
import {
  RawBlueprintOutputSchema,
  RawPassageExplanationOutputSchema,
} from '../src/schemas/reader-companion.schema';
import type { SupportedLocale } from '../src/application/domain/material';

/**
 * Promptfoo custom assertion that runs MasterMe's production deterministic
 * quality gate (locale, meta-fluff, conciseness, zero trivia, conceptual depth,
 * verbatim quote grounding).
 */
export default function assertMasterMeQuality(
  output: string,
  context: { vars?: Record<string, string> },
) {
  const vars = context?.vars ?? {};
  const locale: SupportedLocale = vars.locale === 'en-US' ? 'en-US' : 'pt-BR';
  const operation = vars.operation ?? 'blueprint';

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(output);
  } catch (err) {
    return {
      pass: false,
      score: 0,
      reason: `Invalid JSON output: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (operation === 'explain') {
    const parsed = RawPassageExplanationOutputSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return {
        pass: false,
        score: 0,
        reason: `Schema validation failed: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
      };
    }
    const report = evaluateExplanationQuality(parsed.data, locale);
    return {
      pass: report.passed,
      score: report.score / 100,
      reason: report.passed
        ? `All deterministic explanation quality checks passed (${report.score}/100).`
        : report.issues.map((i) => `[${i.code}] ${i.message}`).join(' | '),
    };
  }

  const parsed = RawBlueprintOutputSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return {
      pass: false,
      score: 0,
      reason: `Schema validation failed: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    };
  }
  const report = evaluateBlueprintQuality(parsed.data, vars.chapterText ?? '', locale);
  return {
    pass: report.passed,
    score: report.score / 100,
    reason: report.passed
      ? `All deterministic blueprint quality checks passed (${report.score}/100).`
      : report.issues.map((i) => `[${i.code}] ${i.message}`).join(' | '),
  };
}
