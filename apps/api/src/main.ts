import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { configureApplication } from './bootstrap.js';
import { getEnvironment } from './config/environment.js';

async function bootstrap(): Promise<void> {
  const environment = getEnvironment();
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  configureApplication(app);
  await app.listen(environment.port, environment.host);
}

void bootstrap();
