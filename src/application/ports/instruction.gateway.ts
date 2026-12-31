import type { Evaluation } from '../domain/assessment';
import type { InstructionContent, InstructionDifficulty, InstructionPurpose } from '../domain/instruction';
import type { InstructionContext, OriginalAssessment } from '../contracts/instruction.service';

export interface InstructionGateway {
  generateInstruction(context: InstructionContext, purpose: InstructionPurpose, difficulty: InstructionDifficulty): Promise<InstructionContent>;
  reassess(original: OriginalAssessment, reason: string): Promise<Evaluation>;
}
