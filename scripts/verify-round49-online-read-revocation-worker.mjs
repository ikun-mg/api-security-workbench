// Child process for the isolated Round49 shared-database API test.
process.env.NODE_ENV = 'development';
process.env.APP_ROLE = 'api';
process.env.HOST = '127.0.0.1';
process.env.ONLINE_RULE_MODE = 'observe';
process.env.UPSTREAM_MODE = 'disabled';
process.env.BOOTSTRAP_ENABLED = 'false';

const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await import('../apps/api/dist/app.module.js');
const { configureApplication } = await import('../apps/api/dist/bootstrap.js');
const app = await NestFactory.create(AppModule, { logger: ['error'] });
configureApplication(app);
await app.listen(Number(process.env.ROUND49_API_PORT), '127.0.0.1');
process.stdout.write(JSON.stringify({ ready: true, pid: process.pid, port: Number(process.env.ROUND49_API_PORT) }) + '\n');
const stop = async () => { await app.close(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
