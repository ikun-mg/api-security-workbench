import assert from 'node:assert/strict';
import path from 'node:path';

export function assertStorageConfig(config, project) {
  assert.match(project, /^codex-verify-[a-z0-9-]+$/);
  assert.equal(config.name, project, 'unexpected Compose project');
  const volumes = config.services.postgres.volumes;
  assert.equal(volumes.length, 1, 'PostgreSQL must have exactly one declared mount');
  assert.equal(volumes[0].type, 'volume');
  assert.equal(volumes[0].target, '/var/lib/postgresql', 'PG18 parent mount required');
  assert.equal(volumes[0].source, 'gateway-postgres');
  const volume = config.volumes['gateway-postgres'];
  assert.notEqual(volume.external, true, 'external volume forbidden');
  assert.equal(volume.name, `${project}_gateway-postgres`, 'volume must belong to this new project');
}

export function assertRuntimeStorage(container, project, dataDirectory) {
  assert.match(project, /^codex-verify-[a-z0-9-]+$/);
  assert.equal(container.Config.Labels['com.docker.compose.project'], project);
  assert.equal(container.Config.Labels['com.docker.compose.service'], 'postgres');
  assert.equal(container.Mounts.length, 1, 'unexpected extra or anonymous mount');
  const mount = container.Mounts[0];
  assert.equal(mount.Type, 'volume');
  assert.equal(mount.Name, `${project}_gateway-postgres`);
  assert.equal(mount.Destination, '/var/lib/postgresql');
  assert.equal(mount.RW, true);
  const relative = path.posix.relative(mount.Destination, dataDirectory);
  assert.ok(relative && relative !== '..' && !relative.startsWith('../') && !path.posix.isAbsolute(relative),
    'actual data directory must be inside the named volume');
  return { volume: mount.Name, target: mount.Destination, data_directory: dataDirectory };
}
