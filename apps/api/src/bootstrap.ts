import { ValidationPipe } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import helmet from 'helmet';
import { ApiExceptionFilter } from './common/api-exception.filter.js';
import { getEnvironment } from './config/environment.js';

export function configureApplication(app: INestApplication): void {
  const environment = getEnvironment();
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
