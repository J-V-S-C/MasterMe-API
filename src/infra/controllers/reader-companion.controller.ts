import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { ReaderCompanionService } from '../../application/services/reader-companion.service';
import { getValidated } from '../../middleware/validate-request';
import {
  ReaderBlueprintBody,
  ReaderChapterQuery,
  ReaderExplainPassageBody,
  ReaderMaterialParams,
} from '../../schemas/reader-companion.schema';

const owner = (value: unknown): string => z.uuid().parse(value);

export class ReaderCompanionController {
  public constructor(private readonly service: ReaderCompanionService) {}

  public readonly reflow: RequestHandler = async (_request, response) => {
    const { materialId } = getValidated(response, 'params', ReaderMaterialParams);
    const { unitId } = getValidated(response, 'query', ReaderChapterQuery);
    response.json({
      data: await this.service.getChapterReflow(owner(response.locals.userId), materialId, unitId),
    });
  };

  public readonly blueprint: RequestHandler = async (_request, response) => {
    const { materialId } = getValidated(response, 'params', ReaderMaterialParams);
    const body = getValidated(response, 'body', ReaderBlueprintBody);
    response.json({
      data: await this.service.getOrGenerateBlueprint(owner(response.locals.userId), materialId, body),
    });
  };

  public readonly explainPassage: RequestHandler = async (_request, response) => {
    const { materialId } = getValidated(response, 'params', ReaderMaterialParams);
    const body = getValidated(response, 'body', ReaderExplainPassageBody);
    response.json({
      data: await this.service.explainPassage(owner(response.locals.userId), materialId, body),
    });
  };
}
