import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { InitialFoundation1760000000000 } from './migrations/1760000000000-initial-foundation.js';
import { AccessFoundation1760100000000 } from './migrations/1760100000000-access-foundation.js';
import { TokenStatus1760101000000 } from './migrations/1760101000000-token-status.js';
import { UpstreamProbes1760102000000 } from './migrations/1760102000000-upstream-probes.js';
import { GatewayFoundation1760200000000 } from './migrations/1760200000000-gateway-foundation.js';
import { ACCESS_ENTITIES } from '../access/access.entities.js';

const databaseUrl =
  process.env.DATABASE_URL ??
  'postgresql://gateway:change-me@127.0.0.1:5432/gateway';

const dataSource = new DataSource({
  type: 'postgres',
  url: databaseUrl,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: true } : false,
  synchronize: false,
  logging: false,
  entities: ACCESS_ENTITIES,
  migrations: [
    InitialFoundation1760000000000,
    AccessFoundation1760100000000,
    TokenStatus1760101000000,
    UpstreamProbes1760102000000,
    GatewayFoundation1760200000000,
  ],
});

export default dataSource;
