import assert from 'node:assert/strict';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../apps/api/dist/app.module.js';
import { configureApplication } from '../apps/api/dist/bootstrap.js';

assert.equal(process.env.ROUND34_LOCAL_REGRESSION, '1');
assert.equal(process.env.APP_ROLE, 'api');
assert.ok(['3034', '3035'].includes(process.env.PORT));
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5446');
assert.equal(database.pathname, '/gateway_round34');

const app = await NestFactory.create(AppModule, { logger: false, bodyParser: false });
configureApplication(app);
await app.listen(Number(process.env.PORT), '127.0.0.1');
process.stdout.write(`${JSON.stringify({ event: 'round34_api_ready', port: Number(process.env.PORT), instance: process.env.APP_INSTANCE_ID })}\n`);
const close = async () => { await app.close(); process.exit(0); };
process.once('SIGTERM', () => void close());
process.once('SIGINT', () => void close());
