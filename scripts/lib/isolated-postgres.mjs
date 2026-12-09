import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// PG_BIN points to a local PostgreSQL distribution with pgcrypto. Use a fresh cluster per run.
export async function withIsolatedPostgres(prefix, verify) {
  const root = await mkdtemp(join(process.env.VERIFICATION_TMPDIR || tmpdir(), prefix));
  const data = join(root, 'data');
  const passwordFile = join(root, 'init-password');
  const password = randomBytes(32).toString('hex');
  const run = (name, args) => execFileSync(join(process.env.PG_BIN || '', name), args, { stdio: 'ignore', windowsHide: true });
  let started = false;
  try {
    const listener = createServer();
    await new Promise((ok, fail) => listener.once('error', fail).listen(0, '127.0.0.1', ok));
    const port = listener.address().port;
    await new Promise(ok => listener.close(ok));
    await writeFile(passwordFile, password, { mode: 0o600, flag: 'wx' });
    run('initdb', ['-D', data, '-U', 'postgres', '-A', 'scram-sha-256', '--pwfile', passwordFile, '-E', 'UTF8', '--no-locale']);
    await rm(passwordFile);
    run('pg_ctl', ['-D', data, '-w', '-l', join(root, 'server.log'), '-o', `-p ${port} -h 127.0.0.1`, 'start']);
    started = true;
    Object.assign(process.env, {
      DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`, DATABASE_SSL: 'false',
      TOKEN_PEPPER: randomBytes(32).toString('hex'), CREDENTIAL_MASTER_KEY: randomBytes(32).toString('base64'),
    });
    const { default: db } = await import('../../apps/api/dist/database/data-source.js');
    await db.initialize();
    try {
      await db.runMigrations();
      return await verify(db);
    } finally { await db.destroy(); }
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-w', '-m', 'fast', 'stop']);
    await rm(root, { recursive: true, force: true });
  }
}
