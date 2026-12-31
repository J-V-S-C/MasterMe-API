import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { StudyMemoryService } from '../../application/services/study-memory.service';
import { getValidated } from '../../middleware/validate-request';
import { MemoryCardBody, MemoryCardParams, MemoryGenerationBody, MemoryListQuery, MemoryMaterialParams, MemoryQueueQuery, MemoryRatingBody, MemoryReminderBody, MemoryRevealBody, MemoryRevisionBody, MemoryStatsQuery } from '../../schemas/study-memory.schema';

const owner = (value: unknown): string => z.uuid().parse(value);

export class StudyMemoryController {
  public constructor(private readonly service: StudyMemoryService) {}
  public readonly list: RequestHandler = async (_request, response) => {
    response.json({ data: await this.service.list(owner(response.locals.userId), getValidated(response, 'params', MemoryMaterialParams).materialId, getValidated(response, 'query', MemoryListQuery).unitId) });
  };
  public readonly generate: RequestHandler = async (_request, response) => {
    const input = getValidated(response, 'body', MemoryGenerationBody);
    response.status(201).json({ data: await this.service.generate(owner(response.locals.userId), getValidated(response, 'params', MemoryMaterialParams).materialId, input.requestId, input.unitId, input.count) });
  };
  public readonly create: RequestHandler = async (_request, response) => {
    response.status(201).json({ data: await this.service.create(owner(response.locals.userId), getValidated(response, 'params', MemoryMaterialParams).materialId, getValidated(response, 'body', MemoryCardBody)) });
  };
  public readonly revise: RequestHandler = async (_request, response) => {
    response.json({ data: await this.service.revise(owner(response.locals.userId), getValidated(response, 'params', MemoryCardParams).id, getValidated(response, 'body', MemoryRevisionBody)) });
  };
  public readonly history: RequestHandler = async (_request, response) => {
    response.json({ data: await this.service.history(owner(response.locals.userId), getValidated(response, 'params', MemoryCardParams).id) });
  };
  public readonly reveal: RequestHandler = async (_request, response) => {
    const input = getValidated(response, 'body', MemoryRevealBody);
    response.status(201).json({ data: await this.service.reveal(owner(response.locals.userId), getValidated(response, 'params', MemoryCardParams).id, input.requestId, input.expectedVersion, input.answer) });
  };
  public readonly rate: RequestHandler = async (_request, response) => {
    const input = getValidated(response, 'body', MemoryRatingBody);
    response.status(201).json({ data: await this.service.rate(owner(response.locals.userId), getValidated(response, 'params', MemoryCardParams).id, input.requestId, input.reviewId, input.rating) });
  };
  public readonly queue: RequestHandler = async (_request, response) => {
    const input = getValidated(response, 'query', MemoryQueueQuery);
    response.json({ data: await this.service.queue(owner(response.locals.userId), input.timezone, input.limit) });
  };
  public readonly stats: RequestHandler = async (_request, response) => {
    const input = getValidated(response, 'query', MemoryStatsQuery);
    response.json({ data: await this.service.stats(owner(response.locals.userId), input.timezone) });
  };
  public readonly reminder: RequestHandler = async (_request, response) => {
    const input = getValidated(response, 'body', MemoryReminderBody);
    response.json({ data: await this.service.reminder(owner(response.locals.userId), getValidated(response, 'params', MemoryCardParams).id, input.action, input.action === 'POSTPONE' ? input.days : undefined) });
  };
}
