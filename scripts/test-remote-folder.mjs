// Exercise the fixed remote reader on a temporary filesystem, without needing a configured SSH host.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, appendFile, readFile, symlink, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { remoteFolder, saveRemoteFolder, savedRemoteFolder, remoteSnapshot } from '../src/server/remote-folder.ts';
import { isLogPath } from '../src/shared/remote-folder.ts';
import { DEFAULTS } from '../src/server/config.ts';
import { handleApi } from '../src/server/api.ts';

const temp = await mkdtemp(join(tmpdir(), 'vb-ssh-'));
try {
  const root = join(temp, 'files'), log = join(root, 'log'), profile = join(temp, 'profile');
  await mkdir(log, { recursive: true });
  const reader = await readFile(new URL('../src/server/remote-reader.py', import.meta.url), 'utf8');
  function snapshot(dir = [], file = [], revision = '') {
    const data = { root, dir, file, revision, tail: isLogPath(file.join('/')), excluded: ['.ssh'] };
    const source = `import base64, json\nrequest=json.loads(base64.b64decode('${Buffer.from(JSON.stringify(data)).toString('base64')}'))\n${reader}`;
    return JSON.parse(execFileSync('python3', ['-IB', '-'], { input: source, encoding: 'utf8' }));
  }
  await writeFile(join(log, 'run.txt'), 'a'.repeat(140000) + 'first');
  await writeFile(join(root, 'large.ts'), 'b'.repeat(140000));
  await writeFile(join(root, 'bin'), Buffer.from([1, 0, 3]));
  await symlink(temp, join(root, 'outside'));
  await mkdir(join(root, '.ssh'));
  const listed = snapshot().entries.map(e => e.name);
  assert.equal(listed[0], 'log'); assert.ok(!listed.includes('outside') && !listed.includes('.ssh'));
  const first = snapshot(['log'], ['log', 'run.txt']).file;
  assert.equal(first.part, 'tail'); assert.equal(first.text.length, 128 * 1024); assert.ok(first.text.endsWith('first'));
  assert.equal(snapshot(['log'], ['log', 'run.txt'], first.revision).file.text, undefined);
  await appendFile(join(log, 'run.txt'), '\nsecond');
  assert.ok(snapshot(['log'], ['log', 'run.txt'], first.revision).file.text.endsWith('second'));
  assert.equal(snapshot([], ['large.ts']).file.part, 'head');
  assert.equal(snapshot([], ['bin']).file.binary, true);
  assert.equal(snapshot([], ['gone']).file.missing, true);
  assert.equal(snapshot(['outside']).error, 'directory');
  assert.equal(snapshot([], ['outside', 'files', 'large.ts']).file.missing, true);
  const target = remoteFolder({ host: 'dev-box', root: '/srv/project/' });
  assert.equal(target.root, '/srv/project');
  for (const host of ['-x', 'alias with spaces']) assert.throws(() => remoteFolder({ host, root }), /alias/);
  assert.throws(() => remoteFolder({ host: 'dev-box', root: 'relative' }), /assoluto/);
  for (const file of ['/absolute', '../file', '.ssh/id']) await assert.rejects(() => remoteSnapshot(DEFAULTS, target, { file }), /Percorso/);
  assert.equal(await savedRemoteFolder(profile), null);
  await saveRemoteFolder(profile, target); assert.deepEqual(await savedRemoteFolder(profile), target);
  assert.equal((await stat(join(profile, 'remote-folder.json'))).mode & 0o777, 0o600);
  async function api(url, method, headers, body) {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { url, method, headers });
    let status;
    await handleApi({ cfg: { dataDir: profile } }, req, { writeHead(n) { status = n; }, end() {} });
    return status;
  }
  const page = { 'sec-fetch-site': 'same-origin' };
  assert.equal(await api('/api/remote-folder', 'GET', page), 200);
  assert.equal(await api('/api/remote-folder', 'GET', {}), 403);
  assert.equal(await api('/api/remote-folder', 'GET', { ...page, authorization: 'Bearer fixture' }), 403);
  assert.equal(await api('/api/remote-folder/read', 'POST', page, { ...target, root: '/elsewhere' }), 409);
  assert.equal(await api('/api/remote-folder/read', 'POST', page, { ...target, host: 'other' }), 409);
  assert.equal(await api('/api/remote-folder/cursor', 'POST', page, target), 404);
  console.log('PASS remote folders, bounded log tail, follow, binary, missing file, symlinks, saved connection and UI-only routes');
} finally { await rm(temp, { recursive: true, force: true }); }
