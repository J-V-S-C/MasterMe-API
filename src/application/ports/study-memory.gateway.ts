import type { CardSourceContext, StudyCardContent } from '../contracts/study-memory.service';

export interface StudyMemoryGateway {
  generateStudyCards(source: CardSourceContext, count: number): Promise<StudyCardContent[]>;
}
