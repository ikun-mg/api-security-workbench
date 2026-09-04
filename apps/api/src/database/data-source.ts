import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { InitialFoundation1760000000000 } from './migrations/1760000000000-initial-foundation.js';

const databaseUrl =
  process.env.DATABASE_URL ??
  'postgresql://gateway:change-me@127.0.0.1:5432/gateway';

const dataSource = new DataSource({
  type: 'postgres',
  url: databaseUrl,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: true } : false,
  synchronize: false,
  logging: false,
  entities: [],
  migrations: [InitialFoundation1760000000000],
});

export default dataSource;
