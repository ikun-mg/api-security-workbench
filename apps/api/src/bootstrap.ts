import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { ApiExceptionFilter, classifyParserFailure } from './common/api-exception.filter.js';
import { RequestIdMiddleware } from './common/request-id.middleware.js';
import { getEnvironment } from './config/environment.js';

export const REQUEST_BODY_LIMIT = '1mb';

export function configureApplication(app: NestExpressApplication): void {
  const environment = getEnvironment();
  const requestIds = new RequestIdMiddleware();
  app.use((request: Request, response: Response, next: NextFunction) =>
    requestIds.use(request, response, next),
  );
  app.useBodyParser('json', { limit: REQUEST_BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: REQUEST_BODY_LIMIT, extended: true });
  const parserErrorHandler: ErrorRequestHandler = (error, request, response, next) => {
    const failure = classifyParserFailure(error);
    if (!failure) {
      next(error);
      return;
    }
    response.status(failure.status).json({
      request_id: request.requestId,
      status: failure.status,
      code: failure.code,
      error: failure.message,
      timestamp: new Date().toISOString(),
    });
  };
  app.use(parserErrorHandler);
  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  app.enableCors({
    origin: environment.corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());

  if (environment.nodeEnv !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('API Security Control System')
      .setDescription('Development-only OpenAPI documentation')
      .setVersion('0.1.0')
      .build();
    SwaggerModule.setup(
      'api/docs',
      app,
      SwaggerModule.createDocument(app, config),
    );
  }
}
