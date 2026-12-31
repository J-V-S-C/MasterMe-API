import { createHash } from 'node:crypto';
import type { CardRevisionInput, CardSourceContext, ManualCardInput, StudyCardContent } from '../contracts/study-memory.service';
import { InvalidStudyCardError, canonicalCardText, validateStudyCard, type CardRating } from '../domain/study-memory';
import { UnprocessableEntityError } from '../errors';
import type { StudyMemoryGateway } from '../ports/study-memory.gateway';
import type { StudyMemoryRepository } from '../repositories/study-memory.repository';

export class StudyMemoryService {
  public constructor(private readonly repository: StudyMemoryRepository, private readonly gateway: StudyMemoryGateway, private readonly dailyLimit = 50) {}

  public list(ownerId: string, materialId: string, unitId?: string) { return this.repository.list(ownerId, materialId, unitId); }
  public async create(ownerId: string, materialId: string, input: ManualCardInput) {
    const source = await this.repository.source(ownerId, materialId, input.unitId, Number.MAX_SAFE_INTEGER);
    const content = this.groundedCard(source, input);
    return this.repository.create(ownerId, source, content, 'student-authored-v1', input.activate);
  }
  public async generate(ownerId: string, materialId: string, requestId: string, unitId?: string, count = 5) {
    const source = await this.repository.source(ownerId, materialId, unitId);
    const inputHash = createHash('sha256').update(JSON.stringify({ version: 'study-cards-v1', ownerId, source, count })).digest('hex');
    const claim = await this.repository.claimGeneration(ownerId, requestId, inputHash);
    if (claim.kind === 'REPLAY') return { cards: claim.cards, cached: true };
    try {
      const generated = await this.gateway.generateStudyCards(source, count);
      if (generated.length !== count) throw new UnprocessableEntityError('A geração não retornou a quantidade solicitada de cartões.');
      const cards = generated.map((card) => this.groundedCard(source, card));
      const keys = cards.map((card) => JSON.stringify([canonicalCardText(card.prompt), canonicalCardText(card.answer)]));
      if (new Set(keys).size !== keys.length) throw new UnprocessableEntityError('A geração repetiu o mesmo cartão. Tente novamente.');
      return { cards: await this.repository.completeGeneration(ownerId, requestId, claim.leaseToken, source, cards), cached: false };
    } catch (error: unknown) {
      await this.repository.releaseGeneration(ownerId, requestId, claim.leaseToken);
      throw error;
    }
  }
  public revise(ownerId: string, cardId: string, input: CardRevisionInput) { return this.repository.revise(ownerId, cardId, input); }
  public history(ownerId: string, cardId: string) { return this.repository.history(ownerId, cardId); }
  public reveal(ownerId: string, cardId: string, requestId: string, expectedVersion: number, answer?: string) { return this.repository.reveal(ownerId, cardId, requestId, expectedVersion, answer); }
  public rate(ownerId: string, cardId: string, requestId: string, reviewId: string, rating: CardRating) { return this.repository.rate(ownerId, cardId, requestId, reviewId, rating); }
  public queue(ownerId: string, timezone: string, limit = 20) { return this.repository.queue(ownerId, timezone, limit, this.dailyLimit, new Date()); }
  public stats(ownerId: string, timezone: string) { return this.repository.stats(ownerId, timezone, new Date()); }
  public reminder(ownerId: string, cardId: string, action: 'POSTPONE' | 'SKIP', days = 1) { return this.repository.reminder(ownerId, cardId, action, days, new Date()); }

  private groundedCard(source: CardSourceContext, input: ManualCardInput): StudyCardContent {
    try { validateStudyCard(input.type, input.prompt, input.answer); }
    catch (error: unknown) { if (error instanceof InvalidStudyCardError) throw new UnprocessableEntityError(error.message); throw error; }
    const excerpt = input.sourceExcerpt;
    const relative = input.sourceOffset === undefined ? source.content.indexOf(excerpt) : input.sourceOffset - source.startOffset;
    if (!excerpt.trim() || excerpt.length > 3000 || relative < 0 || source.content.slice(relative, relative + excerpt.length) !== excerpt ||
      (input.sourceOffset === undefined && source.content.indexOf(excerpt, relative + 1) !== -1))
      throw new UnprocessableEntityError('O cartão exige um trecho exato e uma posição verificável na seção escolhida.');
    if (input.type === 'CLOZE' && !excerpt.includes(input.answer.trim()))
      throw new UnprocessableEntityError('A resposta cloze precisa aparecer no trecho citado.');
    return { type: input.type, prompt: input.prompt.trim(), answer: input.answer.trim(), sourceExcerpt: excerpt, sourceOffset: source.startOffset + relative };
  }
}
