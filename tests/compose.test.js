import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-compose-'));
process.env.COMPOSE_PROJECTS_ROOT = root;
process.env.NEXUS_DATA_DIR = path.join(root, 'data');
process.env.DOCKER_SOCKET_PATH = path.join(root, 'docker.sock');
const dockerStub = path.join(root, 'docker-cli-stub');
await fs.writeFile(dockerStub, `#!/bin/sh
case " $* " in
  *" ps "*)
    printf '%s\n' '{"Name":"network-web-1","Service":"web","State":"running","Health":"healthy","ExitCode":0,"Publishers":[{"URL":"0.0.0.0","TargetPort":80,"PublishedPort":8080,"Protocol":"tcp"},{"TargetPort":999999,"PublishedPort":-1,"Protocol":"<bad>"}]}'
    ;;
  *)
    printf '%s\n' "$@"
    ;;
esac
`, { mode: 0o755 });
await fs.chmod(dockerStub, 0o755);
process.env.DOCKER_CLI_PATH = dockerStub;
const { listComposeProjects, inspectComposeProject, runComposeProject, listComposeUpdateHistory } = await import('../src/compose.js');

test('Compose project discovery only returns folders with supported Compose files', async () => {
  await fs.mkdir(path.join(root, 'network'), { recursive: true });
  await fs.writeFile(path.join(root, 'network', 'compose.yaml'), 'services: {}\n');
  await fs.mkdir(path.join(root, 'not-a-stack'), { recursive: true });
  await fs.writeFile(path.join(root, 'not-a-stack', 'notes.txt'), 'not a compose project');
  const projects = await listComposeProjects();
  assert.deepEqual(projects.map(item => item.name), ['network']);
  assert.equal(projects[0].fileName, 'compose.yaml');
});

test('Compose runtime inspection returns sanitized container state, health and published ports', async () => {
  await fs.mkdir(path.join(root, 'network'), { recursive: true });
  await fs.writeFile(path.join(root, 'network', 'compose.yaml'), 'services: {}\n');
  const runtime = await inspectComposeProject('network');
  assert.equal(runtime.name, 'network');
  assert.equal(runtime.total, 1);
  assert.equal(runtime.running, 1);
  assert.equal(runtime.stopped, 0);
  assert.equal(runtime.containers[0].service, 'web');
  assert.equal(runtime.containers[0].health, 'healthy');
  assert.equal(runtime.containers[0].ports[0].publishedPort, 8080);
  assert.equal(runtime.containers[0].ports[1].targetPort, null);
  assert.equal(runtime.containers[0].ports[1].publishedPort, null);
  assert.equal(runtime.containers[0].ports[1].protocol, '');
  await assert.rejects(inspectComposeProject('../network'), /Invalid Compose project name/);
});

test('Compose project operation validates names and requires typed confirmation for down', async () => {
  await assert.rejects(runComposeProject({ name: '../network', action: 'up' }), /Invalid Compose project name/);
  await assert.rejects(runComposeProject({ name: 'network', action: 'down' }), /Type DOWN network/);
  const result = await runComposeProject({ name: 'network', action: 'up' });
  assert.equal(result.accepted, true);
  assert.equal(result.project, 'network');
  assert.match(result.output, /compose/);
  const down = await runComposeProject({ name: 'network', action: 'down', confirmation: 'DOWN network' });
  assert.equal(down.action, 'down');
});

test('Compose project discovery rejects a Compose file symlink that escapes the project folder', async () => {
  const outside = path.join(root, 'outside.yaml');
  await fs.writeFile(outside, 'services: {}\n');
  await fs.mkdir(path.join(root, 'escape'), { recursive: true });
  await fs.symlink(outside, path.join(root, 'escape', 'compose.yaml'));
  await assert.rejects(listComposeProjects(), /escapes its project directory/);
});

test.after(async () => { await fs.rm(root, { recursive: true, force: true }); });


test('Compose update validates, pulls, then recreates changed services without down or volume removal', async () => {
  const result = await runComposeProject({ name: 'network', action: 'update' });
  assert.equal(result.accepted, true);
  assert.deepEqual(result.steps, ['validate', 'pull', 'up']);
  assert.match(result.output, /config/);
  assert.match(result.output, /pull/);
  assert.match(result.output, /--detach/);
  assert.match(result.note, /Volumes were not removed/);
  assert.match(result.note, /manual operation/);
  assert.ok(result.historyId);
  const history = await listComposeUpdateHistory({ project: 'network' });
  assert.equal(history.length, 1);
  assert.equal(history[0].outcome, 'success');
  assert.equal(history[0].rollback.automatic, false);
  assert.match(history[0].configSha256, /^[a-f0-9]{64}$/);
  assert.equal(history[0].before.containers[0].name, 'network-web-1');
});
