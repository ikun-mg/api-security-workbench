import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type { AuditEventEntity, GatewayRequestEntity } from '../access/access.entities.js';
import { getEnvironment } from '../config/environment.js';

interface StoredEvent {
  id: string;
  project_id: string;
  gateway_request_id: string | null;
  audit_event_id?: string | null;
  entry_request_id: string;
  policy_version_id: string;
  kind: 'ADMITTED' | 'IDEMPOTENCY_REPLAY' | 'PROJECT_DENIED';
  window_start: Date;
}

function returnedRows(result: unknown): StoredEvent[] {
  if (!Array.isArray(result)) throw new Error('online_event_result_invalid');
  return (Array.isArray(result[0]) ? result[0] : result) as StoredEvent[];
}

/** Only sending-before events live here; a failed insert rolls back admission, never a sent result. */
export async function appendAdmissionEvent(
  manager: EntityManager,
  request: GatewayRequestEntity,
  entryRequestId: string,
  kind: 'ADMITTED' | 'IDEMPOTENCY_REPLAY',
  gatewayInflight: number | null = null,
): Promise<void> {
  if (getEnvironment().onlineRuleMode !== 'observe') return;
  const operationKey = kind === 'ADMITTED' ? `admit:${request.id}` : `replay:${request.id}:${entryRequestId}`;
  const columns = 'id,project_id,gateway_request_id,entry_request_id,policy_version_id,kind,window_start';
  const inserted = returnedRows(await manager.query(`INSERT INTO online_rule_events
    (id,operation_key,project_id,gateway_request_id,entry_request_id,policy_version_id,
      policy_version,kind,gateway_inflight,window_start)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,date_trunc('minute',clock_timestamp()))
    ON CONFLICT (operation_key) DO NOTHING RETURNING ${columns}`,
  [randomUUID(), operationKey, request.projectId, request.id, entryRequestId,
    request.policyVersionId, request.policyVersion, kind, kind === 'ADMITTED' ? gatewayInflight : null]));
  const row = inserted[0] ?? returnedRows(await manager.query(`SELECT ${columns} FROM online_rule_events
    WHERE operation_key = $1`, [operationKey]))[0];
  if (!row || row.project_id !== request.projectId || row.gateway_request_id !== request.id ||
      row.entry_request_id !== entryRequestId || row.policy_version_id !== request.policyVersionId ||
      row.kind !== kind) throw new Error('online_event_operation_conflict');
  if (inserted.length === 0) return;

  // The unique window row serializes a late event with an already running/finished projection.
  await manager.query(`INSERT INTO online_rule_windows
    (id,project_id,policy_version_id,window_start,rule_version)
    VALUES ($1,$2,$3,$4,'online-observer-v0') ON CONFLICT DO NOTHING`,
  [randomUUID(), request.projectId, request.policyVersionId, row.window_start]);
  // Lock even an OPEN row: a conditional UPDATE would skip it and let a Worker
  // publish a stale projection after this event commits.
  const windows = await manager.query<Array<{ id: string }>>(`SELECT id FROM online_rule_windows
    WHERE project_id = $1 AND policy_version_id = $2 AND window_start = $3
      AND rule_version = 'online-observer-v0' FOR UPDATE`,
  [request.projectId, request.policyVersionId, row.window_start]);
  if (windows.length !== 1) throw new Error('online_window_authority_unavailable');
  await manager.query(`UPDATE online_observation_gaps SET status='SUPERSEDED',
    last_verified_at=clock_timestamp() WHERE project_id=$1 AND policy_version_id=$2
    AND rule_version='online-observer-v0' AND status='RECORDED'
    AND from_inclusive<=$3 AND until_exclusive>$3`,
  [request.projectId, request.policyVersionId, row.window_start]);
  await manager.query(`UPDATE online_rule_windows SET status = 'LATE_REVISION',
    quality_codes = CASE WHEN quality_codes ? 'LATE_EVENT' THEN quality_codes
      ELSE quality_codes || '["LATE_EVENT"]'::jsonb END
    WHERE project_id = $1 AND policy_version_id = $2 AND window_start = $3
      AND rule_version = 'online-observer-v0' AND status IN ('COMPLETE','INSUFFICIENT_EVIDENCE')`,
  [request.projectId, request.policyVersionId, row.window_start]);
}

const PROJECT_DENIAL_CODES = new Set(['POLICY_DENIED', 'RATE_LIMITED', 'CONCURRENCY_LIMITED', 'CHANNEL_PAUSED']);

/** The audit row is the authority; this event is a same-transaction, policy-scoped reference. */
export async function appendProjectDeniedEvent(
  manager: EntityManager,
  audit: AuditEventEntity,
  policy: { id: string; version: number },
): Promise<void> {
  if (getEnvironment().onlineRuleMode !== 'observe') return;
  const code = audit.metadata?.code;
  if (audit.action !== 'GATEWAY_REQUEST' || audit.outcome !== 'DENIED' || !audit.projectId) {
    throw new Error('online_denial_source_invalid');
  }
  // Preserve the audit row but do not force an unclassified failure into this fixed-rule signal.
  if (!PROJECT_DENIAL_CODES.has(String(code))) return;
  const operationKey = `deny:${audit.id}`;
  const columns = 'id,project_id,audit_event_id,entry_request_id,policy_version_id,kind,window_start';
  const inserted = returnedRows(await manager.query(`INSERT INTO online_rule_events
    (id,operation_key,project_id,gateway_request_id,audit_event_id,entry_request_id,
      policy_version_id,policy_version,kind,gateway_inflight,window_start)
    VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,'PROJECT_DENIED',NULL,
      date_trunc('minute',$8::timestamptz))
    ON CONFLICT (operation_key) DO NOTHING RETURNING ${columns}`,
  [randomUUID(), operationKey, audit.projectId, audit.id, audit.requestId, policy.id, policy.version, audit.createdAt]));
  const row = inserted[0] ?? returnedRows(await manager.query(`SELECT ${columns} FROM online_rule_events
    WHERE operation_key = $1`, [operationKey]))[0];
  if (!row || row.project_id !== audit.projectId || row.audit_event_id !== audit.id ||
      row.entry_request_id !== audit.requestId || row.policy_version_id !== policy.id || row.kind !== 'PROJECT_DENIED') {
    throw new Error('online_denial_operation_conflict');
  }
  if (!inserted.length) return;

  await manager.query(`INSERT INTO online_rule_windows
    (id,project_id,policy_version_id,window_start,rule_version)
    VALUES ($1,$2,$3,$4,'online-observer-v0') ON CONFLICT DO NOTHING`,
  [randomUUID(), audit.projectId, policy.id, row.window_start]);
  const windows = await manager.query<Array<{ id: string }>>(`SELECT id FROM online_rule_windows
    WHERE project_id = $1 AND policy_version_id = $2 AND window_start = $3
      AND rule_version = 'online-observer-v0' FOR UPDATE`, [audit.projectId, policy.id, row.window_start]);
  if (windows.length !== 1) throw new Error('online_denial_window_unavailable');
  await manager.query(`UPDATE online_observation_gaps SET status='SUPERSEDED',
    last_verified_at=clock_timestamp() WHERE project_id=$1 AND policy_version_id=$2
    AND rule_version='online-observer-v0' AND status='RECORDED'
    AND from_inclusive<=$3 AND until_exclusive>$3`,
  [audit.projectId, policy.id, row.window_start]);
  await manager.query(`UPDATE online_rule_windows SET status='LATE_REVISION',
    quality_codes = CASE WHEN quality_codes ? 'LATE_EVENT' THEN quality_codes
      ELSE quality_codes || '["LATE_EVENT"]'::jsonb END
    WHERE project_id=$1 AND policy_version_id=$2 AND window_start=$3
      AND rule_version='online-observer-v0' AND status IN ('COMPLETE','INSUFFICIENT_EVIDENCE')`,
  [audit.projectId, policy.id, row.window_start]);
}
