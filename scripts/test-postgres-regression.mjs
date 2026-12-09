import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// This runner always initializes its own cluster. It never consumes DATABASE_URL.
const root = await mkdtemp(
  join(process.env.VERIFICATION_TMPDIR || tmpdir(), "api-regression-"),
);
const bin = (name) => join(process.env.PG_BIN || "", name);
const data = join(root, "data");
const password = randomBytes(32).toString("hex");
const pwfile = join(root, "init-password");
const listener = createServer();
await new Promise((resolve, reject) =>
  listener.once("error", reject).listen(0, "127.0.0.1", resolve),
);
const port = listener.address().port;
await new Promise((resolve) => listener.close(resolve));
const pgctl = (args) =>
  execFileSync(bin("pg_ctl"), ["-D", data, "-w", ...args], {
    stdio: "ignore",
    windowsHide: true,
  });
let started = false;
try {
  await writeFile(pwfile, password, { mode: 0o600, flag: "wx" });
  execFileSync(
    bin("initdb"),
    [
      "-D",
      data,
      "-U",
      "postgres",
      "-A",
      "scram-sha-256",
      "--pwfile",
      pwfile,
      "-E",
      "UTF8",
      "--no-locale",
    ],
    { stdio: "inherit", windowsHide: true },
  );
  await rm(pwfile);
  pgctl([
    "-l",
    join(root, "postgres.log"),
    "-o",
    `-p ${port} -h 127.0.0.1`,
    "start",
  ]);
  started = true;
  Object.assign(process.env, {
    DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`,
    DATABASE_SSL: "false",
    ONLINE_RULE_MODE: "observe",
    ONLINE_RULE_ACTION_MODE: "disabled",
    UPSTREAM_MODE: "disabled",
    CREDENTIAL_MASTER_KEY: randomBytes(32).toString("base64"),
  });
  const { default: db } =
    await import("../apps/api/dist/database/data-source.js");
  await db.initialize();
  try {
    await db.runMigrations();
    const entities = await import("../apps/api/dist/access/access.entities.js");
    const { ProjectsService } =
      await import("../apps/api/dist/projects/projects.service.js");
    const { AuthService } =
      await import("../apps/api/dist/auth/auth.service.js");
    const { OnlineRuleWorker } =
      await import("../apps/api/dist/online-rules/online-rule-worker.js");
    const repo = (name) => db.getRepository(entities[name + "Entity"]);
    const projects = new ProjectsService(
      ...[
        "Project",
        "Membership",
        "User",
        "ProjectToken",
        "UpstreamService",
        "UpstreamCredential",
        "UpstreamProbe",
        "PolicyVersion",
        "AuditEvent",
      ].map(repo),
      db,
      new AuthService(),
    );
    const user = await repo("User").save({
      id: randomUUID(),
      email: "audit@example.invalid",
      passwordHash: "disabled",
      status: "ACTIVE",
      systemRole: "SYSTEM_ADMIN",
    });
    const context = { user, session: { reauthenticatedAt: new Date() } };
    const project = await projects.createProject(
      context,
      { slug: "audit", name: "audit", owner_user_id: user.id },
      randomUUID(),
    );
    const config = {
      kind: "OPENAI_RESPONSES",
      base_url: "https://api.openai.com/v1",
      allowed_model: "fixture",
      api_key: randomUUID(),
    };
    let firstRotation;
    for (let round = 0; round < 3; round++) {
      await projects.upsertUpstream(
        context,
        project.id,
        { ...config, api_key: randomUUID() },
        randomUUID(),
      );
      const [counts] = await db.query(
        "SELECT count(*)::int AS total, count(*) FILTER(WHERE superseded_at IS NULL)::int AS active FROM upstream_credentials WHERE project_id=$1",
        [project.id],
      );
      assert.deepEqual(counts, { total: round + 1, active: 1 });
      if (round === 1)
        firstRotation = (
          await db.query(
            "SELECT superseded_at FROM upstream_credentials WHERE superseded_at IS NOT NULL",
          )
        )[0].superseded_at;
    }
    assert.equal(
      (
        await db.query(
          "SELECT min(superseded_at) AS first FROM upstream_credentials",
        )
      )[0].first.getTime(),
      firstRotation.getTime(),
    );
    assert.equal(
      (await projects.getUpstream(context, project.id)).credential_configured,
      true,
    );
    await db.query(
      "UPDATE upstream_credentials SET superseded_at=now() WHERE superseded_at IS NULL",
    );
    assert.equal(
      (await projects.getUpstream(context, project.id)).credential_configured,
      false,
    );
    await Promise.all(
      [1, 2].map(() =>
        projects.upsertUpstream(
          context,
          project.id,
          { ...config, api_key: randomUUID() },
          randomUUID(),
        ),
      ),
    );
    assert.equal(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM upstream_credentials WHERE superseded_at IS NULL",
        )
      )[0].n,
      1,
    );
    const { ObservabilityService } =
      await import("../apps/api/dist/observability/observability.service.js");
    const obs = new ObservabilityService(
      ...[
        "Project",
        "Membership",
        "GatewayRequest",
        "CallTransition",
        "AutomationTask",
        "AutomationAttempt",
        "ChannelState",
        "AuditEvent",
        "NodeHeartbeat",
        "ManualDisposition",
      ].map(repo),
    );
    assert.equal(
      (await obs.overview(context, project.id, randomUUID())).data_scope
        .upstream,
      "MISSING",
    );
    assert.equal(
      JSON.parse(
        (await obs.export(context, project.id, "json", randomUUID())).body,
      ).upstream_source,
      "MISSING",
    );
    const policy = await repo("PolicyVersion").save({
      id: randomUUID(),
      projectId: project.id,
      version: 1,
      allowedEndpoint: "/v1/responses",
      allowedModel: "fixture",
      maxRequestsPerMinute: 20,
      maxConcurrency: 2,
      maxInputChars: 100,
      effectiveAt: new Date(),
      createdBy: user.id,
    });
    const token = await repo("ProjectToken").save({
      id: randomUUID(),
      projectId: project.id,
      name: "fixture",
      tokenDigest: randomBytes(32),
      displayPrefix: "test",
      displaySuffix: "test",
      expiresAt: new Date(Date.now() + 60000),
      createdBy: user.id,
    });
    const callIds = [];
    for (const [id, kind, aggregate] of [
      ["hresp_abcd", "SIMULATED_HARNESS", "SIMULATED_HARNESS"],
      ["resp_demo", "PROVIDER_RESPONSE_ID", "MIXED"],
      [null, "MISSING", "MIXED"],
    ]) {
      const request = await repo("GatewayRequest").save({
        id: randomUUID(),
        requestId: randomUUID(),
        projectId: project.id,
        projectTokenId: token.id,
        idempotencyKey: randomUUID(),
        requestDigest: "a".repeat(64),
        model: "fixture",
        maxOutputTokens: 12,
        policyVersionId: policy.id,
        policyVersion: 1,
        state: "SENDING",
        upstreamResponseId: id,
      });
      callIds.push(request.id);
      assert.equal(
        (
          await obs.callDetail(
            context,
            project.id,
            request.requestId,
            randomUUID(),
          )
        ).evidence_scope.upstream,
        kind,
      );
      assert.equal(
        (await obs.overview(context, project.id, randomUUID())).data_scope
          .upstream,
        aggregate,
      );
      assert.equal(
        JSON.parse(
          (await obs.export(context, project.id, "json", randomUUID())).body,
        ).upstream_source,
        aggregate,
      );
    }
    for (const [index, minute] of [0, 3].entries()) {
      await db.query(
        "INSERT INTO online_rule_events(id,operation_key,project_id,gateway_request_id,entry_request_id,policy_version_id,policy_version,kind,gateway_inflight,window_start) VALUES ($1,$2,$3,$4,$5,$6,1,'ADMITTED',1,$7)",
        [
          randomUUID(),
          randomUUID(),
          project.id,
          callIds[index],
          randomUUID(),
          policy.id,
          new Date(Date.UTC(2020, 0, 1, 0, minute)),
        ],
      );
    }
    const worker = new OnlineRuleWorker(db);
    assert.equal(await worker.runOne(), true);
    assert.equal(await worker.runOne(), true);
    assert.equal(await worker.runOne(), false);
    assert.equal(await worker.recordOneGap(), true);
    assert.equal(await worker.recordOneGap(), false);
    await db.query(
      "UPDATE gateway_requests SET state='EXECUTION_UNKNOWN' WHERE id=$1",
      [callIds[0]],
    );
    assert.equal(await worker.recheckOne(), true);
    assert.equal(
      (
        await db.query(
          "SELECT status FROM online_rule_windows ORDER BY window_start LIMIT 1",
        )
      )[0].status,
      "LATE_REVISION",
    );
    const [summary] = await db.query(
      "SELECT count(source_hash)::int AS projected,count(last_verified_at)::int AS verified FROM online_rule_windows",
    );
    assert.deepEqual(summary, { projected: 2, verified: 1 });
    assert.equal(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM online_observation_gaps WHERE status='RECORDED'",
        )
      )[0].n,
      1,
    );
    console.log(
      JSON.stringify({
        postgres: (await db.query("SHOW server_version"))[0].server_version,
        serialWrites: 3,
        concurrentWrites: 2,
        receiptCases: 4,
        activeAfterRetirement: 0,
        ...summary,
        gaps: 1,
        lateRevisions: 1,
      }),
    );
  } finally {
    await db.destroy();
  }
} finally {
  if (started) pgctl(["-m", "fast", "stop"]);
  await rm(root, { recursive: true, force: true });
}
