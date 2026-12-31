import type { EvidenceActivity } from './learning-cycle';

export const instructionPurposes = ['RECALL', 'EXPLAIN', 'PREDICT', 'COMPARE', 'APPLY', 'EDGE_CASE', 'PREQUESTION', 'FREE_RECALL', 'ELABORATE', 'TEACH_BACK', 'FADED_EXAMPLE', 'MNEMONIC', 'DIAGRAM'] as const;
export type InstructionPurpose = typeof instructionPurposes[number];
export type InstructionDifficulty = 'FOUNDATION' | 'INTERMEDIATE' | 'ADVANCED';

export interface InstructionContent {
  applicable: boolean;
  reason: string;
  prompt: string;
  objective: string;
  criteria: string[];
  expectedReasoning: string[];
  sourceQuotes: string[];
  scenarioChange: string;
  hints: string[];
  solution: string;
  uncertainty: string;
}

export function instructionActivity(purpose: InstructionPurpose): EvidenceActivity {
  if (purpose === 'RECALL' || purpose === 'FREE_RECALL') return 'RETENTION';
  if (purpose === 'APPLY' || purpose === 'FADED_EXAMPLE' || purpose === 'EDGE_CASE') return 'APPLICATION';
  if (purpose === 'EXPLAIN' || purpose === 'TEACH_BACK' || purpose === 'PREQUESTION' || purpose === 'MNEMONIC') return 'COMPREHENSION';
  return 'REASONING';
}

export const instructionIsSelfReported = (purpose: InstructionPurpose): boolean => purpose === 'PREQUESTION' || purpose === 'MNEMONIC';

export function supportsDiagramReconstruction(source: string): boolean {
  return /```(?:mermaid|dot)\b|(?:\w|\])\s*(?:-->|->|→)\s*(?:\w|\[)/u.test(source);
}

export function supportsMnemonic(source: string): boolean {
  return (source.match(/^\s*(?:[-*•]|\d+[.)])\s+\S/gmu) ?? []).length >= 3;
}

export const normalizedInstruction = (prompt: string): string => prompt.normalize('NFKC').toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function repeatsInstruction(prompt: string, earlier: string[]): boolean {
  const normalized = normalizedInstruction(prompt);
  const words = new Set(normalized.split(' ').filter((word) => word.length > 2));
  return earlier.some((previous) => {
    if (normalizedInstruction(previous) === normalized) return true;
    const previousWords = new Set(normalizedInstruction(previous).split(' ').filter((word) => word.length > 2));
    const overlap = [...words].filter((word) => previousWords.has(word)).length;
    return words.size > 5 && overlap / new Set([...words, ...previousWords]).size >= 0.85;
  });
}
