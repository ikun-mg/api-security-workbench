import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrapWorker(): Promise<void> {
  process.env.APP_ROLE = 'worker';
  const context = await NestFactory.createApplicationContext(AppModule, {
    bufferLogs: true,
  });

  const shutdown = async () => {
    await context.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void bootstrapWorker();
