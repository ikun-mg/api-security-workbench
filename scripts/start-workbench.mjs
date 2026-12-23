// Starts the isolated workbench stack. Reruns reuse the same secrets, account, project and data.
// --no-build restarts the images built by an earlier run.
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = join(root, '.env.workbench');
const url = 'http://127.0.0.1:18090';
const secret = () => randomBytes(32).toString('hex');
if (!existsSync(envFile)) {
  const values = { JWT_SECRET: secret(), TOKEN_PEPPER: secret(), CREDENTIAL_MASTER_KEY: randomBytes(32).toString('base64'),
    HARNESS_CONTROL_TOKEN: secret(), WORKBENCH_PROJECT_ID: randomUUID(), BOOTSTRAP_ENABLED: 'true', BOOTSTRAP_TOKEN: secret(),
    WORKBENCH_ADMIN_EMAIL: 'admin@example.test', WORKBENCH_ADMIN_PASSWORD: `Wb-${randomBytes(12).toString('base64url')}-7a` };
  writeFileSync(envFile, Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600, flag: 'wx' });
}
const env = Object.fromEntries(readFileSync(envFile, 'utf8').split(/\r?\n/).filter(Boolean).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));

function compose(args, input) {
  const result = spawnSync('docker', ['compose', '--env-file', envFile, '-f', 'deploy/compose.yaml', '-f', 'deploy/compose.workbench.yaml', ...args],
    { cwd: root, stdio: [input === undefined ? 'ignore' : 'pipe', 'inherit', 'inherit'], input, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`docker compose ${args[0]} 失败。请确认 Docker Desktop 已启动，再看上方输出`);
}

if (!process.argv.includes('--no-build')) {
  const experiment = spawnSync(process.execPath, ['scripts/experiments/run.mjs', 'demo'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
  if (experiment.status !== 0) throw new Error('实验数据生成失败');
  // Sequential builds avoid a known BuildKit session problem under non-ASCII Windows paths.
  for (const service of ['api', 'harness', 'web']) compose(['build', service]);
}
compose(['up', '-d', '--wait', 'postgres']);
compose(['--profile', 'tools', 'run', '--rm', 'migrate']);
compose(['up', '-d', 'harness', 'api', 'worker', 'web']);

const deadline = Date.now() + 90_000;
while (!(await fetch(`${url}/api/v1/health/ready`).then(response => response.ok, () => false))) {
  if (Date.now() > deadline) throw new Error('网关 90 秒内未就绪');
  await new Promise(resolve => setTimeout(resolve, 1_000));
}
const bootstrap = await fetch(`${url}/api/v1/auth/bootstrap`, { method: 'POST',
  headers: { 'content-type': 'application/json', 'x-bootstrap-token': env.BOOTSTRAP_TOKEN },
  body: JSON.stringify({ email: env.WORKBENCH_ADMIN_EMAIL, password: env.WORKBENCH_ADMIN_PASSWORD }) });
if (!bootstrap.ok && bootstrap.status !== 409) throw new Error(`管理员初始化失败（${bootstrap.status}）`);
compose(['exec', '-T', 'api', 'node', '--input-type=module', '-'], readFileSync(join(root, 'scripts/seed-workbench.mjs')));

console.log(`\n工作台已就绪：${url}\n账号和初始密码保存在 ${envFile}\n首次登录需要用验证器应用绑定动态验证码。`);
