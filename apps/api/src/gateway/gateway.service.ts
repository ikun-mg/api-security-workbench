import { HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager, In, IsNull, MoreThan, MoreThanOrEqual, Repository } from 'typeorm';
import {
  CallTransitionEntity,
  AuditEventEntity,
  GatewayRequestEntity,
  type GatewayState,
  type GatewayOperation,
  IdempotencyRecordEntity,
  PolicyVersionEntity,
  ProjectEntity,
  ProjectTokenEntity,
  UpstreamServiceEntity,
  UpstreamCredentialEntity,
} from '../access/access.entities.js';
import { getEnvironment } from '../config/environment.js';
import type { ProjectTokenContext } from '../projects/project-token.context.js';
import type { GatewayResponseDto } from './gateway.dto.js';
import { assertGatewayTransition, canonicalRequestDigest } from './gateway.state.js';
import { AutomationService } from '../automation/automation.service.js';
import { decryptValue } from '../security/secrets.js';
import { createOpenAITextResponse } from './openai-responses.adapter.js';
import { appendAdmissionEvent, appendProjectDeniedEvent } from '../online-rules/online-rule-events.js';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,128}$/;

interface GatewayResult {
  httpStatus: number;
  payload: Record<string, unknown>;
}

@Injectable()
export class GatewayService {
  constructor(
    @InjectRepository(GatewayRequestEntity) private readonly requests: Repository<GatewayRequestEntity>,
    @InjectRepository(AuditEventEntity) private readonly auditEvents: Repository<AuditEventEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly automation: AutomationService,
  ) {}

  async create(
    context: ProjectTokenContext,
    entryRequestId: string,
    idempotencyKey: string,
    input: GatewayResponseDto,
    operation: GatewayOperation = 'RESPONSES',
  ): Promise<GatewayResult> {
    if (!IDEMPOTENCY_KEY.test(idempotencyKey)) {
      await this.denied(context, entryRequestId, 'REQUEST_INVALID', undefined, operation);
      throw coded(HttpStatus.BAD_REQUEST, 'REQUEST_INVALID', 'A valid Idempotency-Key is required');
    }
    const environment = getEnvironment();
    if (operation === 'HARNESS_ECHO' && environment.upstreamMode !== 'harness') {
      await this.denied(context, entryRequestId, 'API_NOT_AVAILABLE', undefined, operation);
      throw coded(HttpStatus.NOT_FOUND, 'API_NOT_AVAILABLE', 'This test operation is unavailable');
    }
    if (environment.upstreamMode === 'disabled' ||
      (environment.upstreamMode === 'harness' && !environment.harnessBaseUrl) ||
      (environment.upstreamMode === 'openai' && !environment.upstreamWf08Ref)) {
      await this.denied(context, entryRequestId, 'CHANNEL_PAUSED', undefined, operation);
      throw coded(HttpStatus.SERVICE_UNAVAILABLE, 'CHANNEL_PAUSED', 'Gateway upstream is disabled');
    }
    const baseDigest = canonicalRequestDigest(input);
    const digest = operation === 'RESPONSES' ? baseDigest
      : createHash('sha256').update(`HARNESS_ECHO:${baseDigest}`).digest('hex');
    let prepared: { request: GatewayRequestEntity; replay: true } |
      { request: GatewayRequestEntity; replay: false; credential?: { id: string; apiKey: string } };
    let denialPolicy: { id: string; version: number } | undefined;
    try {
      prepared = await this.dataSource.transaction(async (manager) => {
      // Quotas are project-wide: every new key must count and reserve under the same lock.
      // READ COMMITTED gives a waiter a fresh view after the previous admission commits.
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `gateway-admission:${context.project.id}`,
      ]);
      const [authoritativeProject, authoritativeToken] = await Promise.all([
        manager.findOneBy(ProjectEntity, { id: context.project.id, status: 'ACTIVE' }),
        manager.findOneBy(ProjectTokenEntity, {
          id: context.token.id,
          projectId: context.project.id,
          status: 'ACTIVE',
          expiresAt: MoreThan(new Date()),
        }),
      ]);
      if (!authoritativeProject || !authoritativeToken || authoritativeToken.revokedAt) {
        throw coded(HttpStatus.UNAUTHORIZED, 'TOKEN_REVOKED', 'Project token is no longer active');
      }
      // The admission lock is shared with administrator ban creation and revocation.
      // Database time, not an API instance timer, controls expiry for every node.
      const activeBans = await manager.query<Array<{ id: string }>>(`SELECT id FROM project_api_bans
        WHERE project_id=$1 AND operation=$2 AND revoked_at IS NULL
          AND expires_at>clock_timestamp() LIMIT 1`, [context.project.id, operation]);
      if (activeBans?.length) {
        throw coded(HttpStatus.FORBIDDEN, 'API_TEMP_BANNED', 'This project operation is temporarily unavailable');
      }
      const existing = await manager.findOneBy(IdempotencyRecordEntity, {
        projectId: context.project.id,
        key: idempotencyKey,
      });
      if (existing) {
        if (existing.requestDigest !== digest) {
          throw coded(HttpStatus.CONFLICT, 'IDEMPOTENCY_CONFLICT', 'Idempotency key is bound to another request');
        }
        const request = await manager.findOneBy(GatewayRequestEntity, { id: existing.gatewayRequestId });
        if (!request) throw coded(HttpStatus.SERVICE_UNAVAILABLE, 'AUTHORITY_UNAVAILABLE', 'Authoritative request state is unavailable');
        await this.auditCall(manager, request, entryRequestId, 'IDEMPOTENCY_REPLAY');
        await appendAdmissionEvent(manager, request, entryRequestId, 'IDEMPOTENCY_REPLAY');
        return { request, replay: true as const };
      }

      const policy = await manager.findOne(PolicyVersionEntity, {
        where: { projectId: context.project.id },
        order: { version: 'DESC' },
      });
      const upstream = await manager.findOneBy(UpstreamServiceEntity, {
        projectId: context.project.id,
        kind: 'OPENAI_RESPONSES',
        status: 'ACTIVE',
      });
      if (policy) denialPolicy = { id: policy.id, version: policy.version };
      if (!policy || !upstream) {
        throw coded(HttpStatus.SERVICE_UNAVAILABLE, 'CHANNEL_PAUSED', 'Project channel is not configured');
      }
      await this.automation.assertChannelActive(manager, context.project.id);
      if (policy.allowedEndpoint !== '/v1/responses' || input.model !== policy.allowedModel) {
        throw coded(HttpStatus.FORBIDDEN, 'POLICY_DENIED', 'Request is outside the allowed policy');
      }
      if (input.input.length > policy.maxInputChars) {
        throw coded(HttpStatus.FORBIDDEN, 'POLICY_DENIED', 'Input exceeds the project policy');
      }
      let credential: { id: string; apiKey: string } | undefined;
      if (environment.upstreamMode === 'openai') {
        if (upstream.baseUrl !== 'https://api.openai.com/v1' || upstream.allowedModel !== input.model) {
          throw coded(HttpStatus.SERVICE_UNAVAILABLE, 'CHANNEL_PAUSED', 'Upstream target or model is not approved');
        }
        const activeCredential = await manager.findOne(UpstreamCredentialEntity, {
          where: { projectId: context.project.id, upstreamServiceId: upstream.id, supersededAt: IsNull() },
          order: { createdAt: 'DESC' },
        });
        if (!activeCredential) throw coded(HttpStatus.SERVICE_UNAVAILABLE, 'CHANNEL_PAUSED', 'Project upstream credential is unavailable');
        try {
          credential = {
            id: activeCredential.id,
            apiKey: decryptValue(activeCredential, environment.credentialMasterKey),
          };
        } catch {
          throw coded(HttpStatus.SERVICE_UNAVAILABLE, 'CHANNEL_PAUSED', 'Project upstream credential is unavailable');
        }
      }
      const since = new Date(Date.now() - 60_000);
      const recent = await manager.count(GatewayRequestEntity, {
        where: { projectId: context.project.id, createdAt: MoreThanOrEqual(since) },
      });
      if (recent >= policy.maxRequestsPerMinute) {
        throw coded(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', 'Project request rate is limited');
      }
      const active = await manager.count(GatewayRequestEntity, {
        where: { projectId: context.project.id, state: In(['SENDING']) },
      });
      if (active >= policy.maxConcurrency) {
        throw coded(HttpStatus.TOO_MANY_REQUESTS, 'CONCURRENCY_LIMITED', 'Project concurrency is limited');
      }

      const request = manager.create(GatewayRequestEntity, {
        id: randomUUID(),
        requestId: randomUUID(),
        projectId: context.project.id,
        projectTokenId: context.token.id,
        idempotencyKey,
        requestDigest: digest,
        model: input.model,
        maxOutputTokens: input.max_output_tokens,
        clientRequestId: input.client_request_id ?? null,
        policyVersionId: policy.id,
        policyVersion: policy.version,
        state: 'SENDING',
        upstreamResponseId: null,
        outputText: null,
        usage: null,
        errorCode: null,
      });
      await manager.save(request);
      await this.auditCall(manager, request, entryRequestId, 'ADMITTED');
      await appendAdmissionEvent(manager, request, entryRequestId, 'ADMITTED', active + 1);
      await manager.save(
        manager.create(IdempotencyRecordEntity, {
          id: randomUUID(), projectId: context.project.id, key: idempotencyKey,
          requestDigest: digest, gatewayRequestId: request.id,
        }),
      );
      await manager.save([
        this.transition(manager, request, null, 'RECEIVED', 0, {}),
        this.transition(manager, request, 'RECEIVED', 'READY_TO_SEND', 1, { policy_version: policy.version }),
        this.transition(manager, request, 'READY_TO_SEND', 'SENDING', 2, { instance_id: environment.instanceId }),
      ]);
      return { request, replay: false as const, credential };
      });
    } catch (error) {
      if (error instanceof HttpException) {
        await this.denied(context, entryRequestId, exceptionCode(error), denialPolicy, operation);
      }
      throw error;
    }

    if (prepared.replay) return this.format(prepared.request, true);

    if (environment.upstreamMode === 'openai') {
      if (!prepared.credential) {
        const failed = await this.finalize(prepared.request.id, 'CONFIRMED_NOT_EXECUTED', { errorCode: 'UPSTREAM_CREDENTIAL_UNAVAILABLE' });
        return this.format(failed, false);
      }
      let outcome: Awaited<ReturnType<typeof createOpenAITextResponse>>;
      try {
        outcome = await createOpenAITextResponse({
          model: input.model, input: input.input, maxOutputTokens: input.max_output_tokens,
        }, prepared.credential.apiKey, fetch);
      } catch {
        const unknown = await this.finalize(prepared.request.id, 'EXECUTION_UNKNOWN', {
          errorCode: 'UPSTREAM_RESULT_UNKNOWN', upstreamResponseId: null,
        }, { kind: 'OPENAI_RESPONSES', credentialId: prepared.credential.id });
        return this.format(unknown, false);
      }
      if (outcome.kind === 'confirmed') {
        const completed = await this.finalize(prepared.request.id, 'EXECUTION_CONFIRMED', {
          upstreamResponseId: outcome.responseId, outputText: outcome.outputText, usage: outcome.usage,
        });
        return this.format(completed, false);
      }
      const unknown = await this.finalize(prepared.request.id, 'EXECUTION_UNKNOWN', {
        errorCode: 'UPSTREAM_RESULT_UNKNOWN', upstreamResponseId: outcome.responseId,
      }, { kind: 'OPENAI_RESPONSES', credentialId: prepared.credential.id });
      return this.format(unknown, false);
    }

    const harnessBaseUrl = environment.harnessBaseUrl;
    if (!harnessBaseUrl) throw coded(HttpStatus.SERVICE_UNAVAILABLE, 'CHANNEL_PAUSED', 'Harness target is unavailable');
    let trustedResponseId: string | null = null;
    const upstreamAbort = new AbortController();
    let upstreamTimeout: ReturnType<typeof setTimeout> | undefined;
    const upstreamDeadline = new Promise<never>((_, reject) => {
      upstreamTimeout = setTimeout(() => {
        upstreamAbort.abort();
        reject(new Error('upstream_timeout'));
      }, 5_000);
    });
    try {
      const path = operation === 'HARNESS_ECHO' ? '/v1/echo' : '/v1/responses';
      const response = await Promise.race([fetch(`${harnessBaseUrl.replace(/\/$/, '')}${path}`, {
        method: 'POST',
        redirect: 'error',
        signal: upstreamAbort.signal,
        headers: { 'content-type': 'application/json', 'x-test-run-id': prepared.request.requestId,
          ...(input.client_request_id ? { 'x-client-request-id': input.client_request_id } : {}) },
        body: JSON.stringify({ model: input.model, input: input.input, max_output_tokens: input.max_output_tokens,
          stream: false, store: true, tools: [] }),
      }), upstreamDeadline]);
      const responseIdHeader = response.headers.get('x-harness-response-id');
      if (responseIdHeader && /^hresp_[0-9a-f-]+$/.test(responseIdHeader)) trustedResponseId = responseIdHeader;
      if (!response.ok) {
        await response.body?.cancel();
        const failed = await this.finalize(prepared.request.id, 'CONFIRMED_NOT_EXECUTED', {
          errorCode: `HTTP_${response.status}`,
        });
        return this.format(failed, false);
      }
      const text = await Promise.race([response.text(), upstreamDeadline]);
      if (Buffer.byteLength(text, 'utf8') > 64 * 1024) throw new Error('response_too_large');
      const parsed = parseHarnessResponse(text);
      const completed = await this.finalize(prepared.request.id, 'EXECUTION_CONFIRMED', {
        upstreamResponseId: parsed.id,
        outputText: parsed.output_text,
        usage: parsed.usage,
      });
      return this.format(completed, false);
    } catch {
      const unknown = await this.finalize(prepared.request.id, 'EXECUTION_UNKNOWN', {
        errorCode: 'UPSTREAM_RESULT_UNKNOWN',
        upstreamResponseId: trustedResponseId,
      });
      return this.format(unknown, false);
    } finally {
      if (upstreamTimeout) clearTimeout(upstreamTimeout);
    }
  }

  async get(context: ProjectTokenContext, requestId: string) {
    const request = await this.requests.findOneBy({ requestId, projectId: context.project.id });
    if (!request) throw new NotFoundException('Resource not found');
    return this.format(request, false).payload;
  }

  private async finalize(
    id: string,
    state: Extract<GatewayState, 'EXECUTION_CONFIRMED' | 'EXECUTION_UNKNOWN' | 'CONFIRMED_NOT_EXECUTED'>,
    values: Partial<GatewayRequestEntity>,
    source?: { kind: 'OPENAI_RESPONSES'; credentialId: string },
  ): Promise<GatewayRequestEntity> {
    return this.dataSource.transaction(async (manager) => {
      const request = await manager.findOneBy(GatewayRequestEntity, { id });
      if (!request) throw coded(HttpStatus.SERVICE_UNAVAILABLE, 'AUTHORITY_UNAVAILABLE', 'Authoritative request state is unavailable');
      if (request.state !== 'SENDING') return request;
      assertGatewayTransition(request.state, state);
      const update = await manager.createQueryBuilder().update(GatewayRequestEntity)
        .set({ ...values, state }).where('id = :id AND state = :expected', { id, expected: 'SENDING' }).execute();
      if (update.affected !== 1) return manager.findOneByOrFail(GatewayRequestEntity, { id });
      await manager.save(this.transition(manager, request, 'SENDING', state, 3, { error_code: values.errorCode ?? null }));
      if (state === 'EXECUTION_UNKNOWN') {
        await this.automation.scheduleUnknown(manager, request, values.upstreamResponseId ?? null, source);
      }
      Object.assign(request, values, { state });
      return request;
    });
  }

  private async auditCall(manager: EntityManager, request: GatewayRequestEntity, entryRequestId: string, action: 'ADMITTED' | 'IDEMPOTENCY_REPLAY') {
    await manager.save(manager.create(AuditEventEntity, {
      id: randomUUID(), projectId: request.projectId, actorUserId: null, requestId: entryRequestId,
      action: 'GATEWAY_' + action, outcome: 'SUCCESS', resourceType: 'GATEWAY_REQUEST', resourceId: request.id, metadata: {},
    }));
  }

  private transition(
    manager: EntityManager,
    request: GatewayRequestEntity,
    from: GatewayState | null,
    to: GatewayState,
    sequence: number,
    metadata: Record<string, unknown>,
  ) {
    if (from) assertGatewayTransition(from, to);
    return manager.create(CallTransitionEntity, {
      id: randomUUID(), gatewayRequestId: request.id, projectId: request.projectId,
      fromState: from, toState: to, operationId: `${request.id}:${sequence}:${to}`, metadata,
    });
  }

  private format(request: GatewayRequestEntity, replayed: boolean): GatewayResult {
    const status = request.state.toLowerCase();
    const base: Record<string, unknown> = {
      request_id: request.requestId,
      status,
      replayed,
      status_url: `/api/v1/gateway/requests/${request.requestId}`,
    };
    if (request.state === 'EXECUTION_CONFIRMED') {
      return { httpStatus: HttpStatus.OK, payload: { ...base, output_text: request.outputText, usage: request.usage } };
    }
    if (request.state === 'SENDING' || request.state === 'EXECUTION_UNKNOWN') {
      return { httpStatus: HttpStatus.ACCEPTED, payload: base };
    }
    return { httpStatus: HttpStatus.BAD_GATEWAY, payload: { ...base, code: request.errorCode ?? 'UPSTREAM_REJECTED' } };
  }

  private async denied(context: ProjectTokenContext, requestId: string, code: string,
    policy?: { id: string; version: number }, operation: GatewayOperation = 'RESPONSES'): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const audit = await manager.save(this.auditEvents.create({
        id: randomUUID(), projectId: context.project.id, actorUserId: null, requestId,
        action: 'GATEWAY_REQUEST', outcome: 'DENIED', resourceType: 'PROJECT_TOKEN',
        resourceId: context.token.id, metadata: { code, operation },
      }));
      if (policy) await appendProjectDeniedEvent(manager, audit, policy);
    });
  }
}

function coded(status: number, code: string, message: string): HttpException {
  return new HttpException({ statusCode: status, code, message }, status);
}

function exceptionCode(error: HttpException): string {
  const response = error.getResponse();
  return typeof response === 'object' && response && 'code' in response && typeof response.code === 'string'
    ? response.code : 'REQUEST_REJECTED';
}

function parseHarnessResponse(text: string): {
  id: string;
  output_text: string;
  usage: { input_tokens: number; output_tokens: number; total_tokens: number };
} {
  const value = JSON.parse(text) as Record<string, unknown>;
  const usage = value.usage as Record<string, unknown> | undefined;
  if (
    typeof value.id !== 'string' || !value.id.startsWith('hresp_') ||
    value.status !== 'completed' || typeof value.output_text !== 'string' ||
    !usage || !['input_tokens', 'output_tokens', 'total_tokens'].every((key) => Number.isInteger(usage[key]))
  ) throw new Error('invalid_harness_response');
  return { id: value.id, output_text: value.output_text, usage: usage as { input_tokens: number; output_tokens: number; total_tokens: number } };
}
