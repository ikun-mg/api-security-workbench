import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import path from 'node:path';

// A rerun must never replace a historical screenshot or result.
export function createVerificationOutput(args, root, runId) {
  if (args.length && (args.length !== 2 || args[0] !== '--evidence-dir' || !args[1])) throw new Error('Use --evidence-dir <new directory>');
  const directory = path.resolve(root, args[1] ?? `reports/browser/admin-search-${runId}`);
  const roots = ['docs/evidence', 'reports/browser'].map(relative => path.resolve(root, relative));
  if (!roots.some(allowed => { const relative = path.relative(allowed, directory); return relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); })) {
    throw new Error('Evidence directory must be a child of docs/evidence or reports/browser');
  }
  for (let cursor = directory; ; cursor = path.dirname(cursor)) {
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) throw new Error('Evidence directory cannot traverse a symbolic link');
    if (path.dirname(cursor) === cursor) break;
  }
  if (existsSync(directory)) throw new Error('Evidence directory already exists; select a new run directory');
  mkdirSync(directory, { recursive: true });
  return { directory, screenshot: path.join(directory, '管理员搜索.png'), result: path.join(directory, 'result.json') };
}
