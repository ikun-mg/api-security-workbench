import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { InitialFoundation1760000000000 } from './migrations/1760000000000-initial-foundation.js';
import { AccessFoundation1760100000000 } from './migrations/1760100000000-access-foundation.js';
import { TokenStatus1760101000000 } from './migrations/1760101000000-token-status.js';
import { UpstreamProbes1760102000000 } from './migrations/1760102000000-upstream-probes.js';
import { GatewayFoundation1760200000000 } from './migrations/1760200000000-gateway-foundation.js';
import { AutomationFoundation1760300000000 } from './migrations/1760300000000-automation-foundation.js';
import { AutomationDeadline1760301000000 } from './migrations/1760301000000-automation-deadline.js';
import { ObservabilityFoundation1760400000000 } from './migrations/1760400000000-observability-foundation.js';
import { AuditIntegrity1760500000000 } from './migrations/1760500000000-audit-integrity.js';
import { AuthenticationProtection1760600000000 } from './migrations/1760600000000-authentication-protection.js';
import { ManualDispositions1760700000000 } from './migrations/1760700000000-manual-dispositions.js';
import { OnlineRuleObservation1760800000000 } from './migrations/1760800000000-online-rule-observation.js';
import { OnlineRuleHashRecheck1760900000000 } from './migrations/1760900000000-online-rule-hash-recheck.js';
import { OnlineRuleProjectDenials1761000000000 } from './migrations/1761000000000-online-rule-project-denials.js';
import { OnlineRuleActions1761100000000 } from './migrations/1761100000000-online-rule-actions.js';
import { OnlineObservationGapLedger1761200000000 } from './migrations/1761200000000-online-observation-gap-ledger.js';
import { ProjectApiBans1761300000000 } from './migrations/1761300000000-project-api-bans.js';
import { ExpiredSends1761400000000 } from './migrations/1761400000000-expired-sends.js';
import { UniqueActiveCredential1761500000000 } from './migrations/1761500000000-unique-active-credential.js';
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
  extra: { connectionTimeoutMillis: 2_000, query_timeout: 2_000, statement_timeout: 2_000, keepAlive: true },
  entities: ACCESS_ENTITIES,
  migrations: [
    InitialFoundation1760000000000,
    AccessFoundation1760100000000,
    TokenStatus1760101000000,
    UpstreamProbes1760102000000,
    GatewayFoundation1760200000000,
    AutomationFoundation1760300000000,
    AutomationDeadline1760301000000,
    ObservabilityFoundation1760400000000,
    AuditIntegrity1760500000000,
    AuthenticationProtection1760600000000,
    ManualDispositions1760700000000,
    OnlineRuleObservation1760800000000,
    OnlineRuleHashRecheck1760900000000,
    OnlineRuleProjectDenials1761000000000,
    OnlineRuleActions1761100000000,
    OnlineObservationGapLedger1761200000000,
    ProjectApiBans1761300000000,
    ExpiredSends1761400000000,
    UniqueActiveCredential1761500000000,
  ],
});

export default dataSource;
