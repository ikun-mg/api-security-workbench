import assert from 'node:assert/strict';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../apps/api/dist/app.module.js';
import { configureApplication } from '../apps/api/dist/bootstrap.js';

assert.equal(process.env.ROUND38_LOCAL_REGRESSION, '1');
assert.equal(process.env.APP_ROLE, 'api');
assert.ok(['3048', '3049'].includes(process.env.PORT));
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.port, '5448');
assert.equal(database.pathname, '/gateway_round38');
assert.equal(process.env.UPSTREAM_MODE, 'harness');
assert.equal(process.env.ONLINE_RULE_MODE, 'observe');
assert.equal(process.env.ONLINE_RULE_ACTION_MODE, 'disabled');

process.stderr.write(`round38_api_stage=nest_factory_start port=${process.env.PORT} db_host=${database.hostname} db_port=${database.port}\n`);
const app = await NestFactory.create(AppModule, { logger: ['error', 'warn', 'log', 'debug'], bodyParser: false, abortOnError: false });
process.stderr.write(`round38_api_stage=nest_factory_ready port=${process.env.PORT}\n`);
configureApplication(app);
process.stderr.write(`round38_api_stage=listen_start port=${process.env.PORT}\n`);
await app.listen(Number(process.env.PORT), '127.0.0.1');
process.stderr.write(`round38_api_stage=listening port=${process.env.PORT}\n`);
process.stdout.write(`${JSON.stringify({ event: 'round38_api_ready', port: Number(process.env.PORT), instance: process.env.APP_INSTANCE_ID })}\n`);
const close = async () => { await app.close(); process.exit(0); };
process.once('SIGTERM', () => void close());
process.once('SIGINT', () => void close());
