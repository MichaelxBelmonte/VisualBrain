// Deleting a squad for good: its board, ended sessions, register and own memory go; the first squad of a node comes
// back empty; numbers and codes are never given again; only the person at the app may do it, and never while a session
// of the squad runs. Also the list of saved squads of Impostazioni → Memoria. Temporary profile, simulated sessions.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { handleApi } from '../src/server/api.ts';
import { Teams } from '../src/server/team.ts';
import { workRecords } from '../src/server/work-records.ts';
import { newActivity } from '../src/server/activity.ts';
import { DEFAULTS } from '../src/server/config.ts';

const dir = mkdtempSync(join(tmpdir(), 'vb-squad-delete-'));
try {
  const terminals = new Map(), killed = [];
  const store = {
    persistent: true,
    list: () => [...terminals.values()].map(t => t.info),
    get: id => terminals.get(id),
    kill: id => { killed.push(id); terminals.delete(id); },
  };
  const session = (id, role, alive) => {
    const info = { id, role, agent: 'claude', nodeId: 7, alive, cwd: dir, createdAt: Date.now(), title: role, workState: 'idle' };
    terminals.set(id, { info, activity: newActivity(), teamToken: 'token-' + id, seenMessage: 0, proc: { write() {} } });
  };
  const teams = new Teams(dir);
  const node = { id: 7, name: 'Fixture', path: join(dir, 'project'), kind: 'dir', cls: 'folder', parentId: null, bytes: 0, files: 0 };
  const ctx = { cfg: { ...DEFAULTS, dataDir: dir, language: 'it' },
    cache: { nodes: new Map([[7, node]]), incident: () => [], evidence: () => new Map(), children: new Map(), areas: [] },
    db: { get: () => undefined, all: () => [] }, teams, terms: store };
  async function call(method, path, payload, { agent, page = true } = {}) {
    const req = Readable.from(method === 'GET' ? [] : [Buffer.from(JSON.stringify(agent ? { ...payload, from: agent } : payload ?? {}))]);
    req.method = method; req.url = path;
    req.headers = { ...(agent ? { authorization: 'Bearer ' + terminals.get(agent).teamToken } : {}), ...(page ? { 'sec-fetch-site': 'same-origin' } : {}) };
    let status, body;
    await handleApi(ctx, req, { writeHead(s) { status = s; }, end(text) { body = JSON.parse(text); } });
    return { status, body };
  }
  const ok = async (...args) => { const r = await call(...args); assert.ok(r.status >= 200 && r.status < 300, `${args[0]} ${args[1]} -> ${r.status}: ${r.body?.error ?? ''}`); return r.body; };
  const boardFiles = () => readdirSync(join(dir, 'teams')).filter(n => n.endsWith('.json')).sort();

  // Two squads beside the first, each with work on its board; the second keeps a memory of its own and a register.
  const beta = teams.createTeam(7, { name: 'Beta', objective: 'Rifare il menu' }), gamma = teams.createTeam(7, { name: 'Gamma' });
  assert.deepEqual([beta.id, gamma.id], ['2', '3']);
  for (const team of ['1', '2', '3']) { teams.createTask(7, 'user', { title: `Incarico di ${team}` }, team); teams.message(7, 'user', null, `Messaggio a ${team}`, team); }
  session('orc-beta', 'orchestrator', false); session('op-beta', 'operator', false); session('orc-gamma', 'orchestrator', true); session('orc-alfa', 'orchestrator', false);
  teams.bindTeam(7, 'orc-beta', '2'); teams.bindTeam(7, 'op-beta', '2'); teams.bindTeam(7, 'orc-gamma', '3');
  for (const id of ['orc-beta', 'op-beta', 'orc-gamma', 'orc-alfa']) teams.bindCode(7, id, teams.reserveCode(7, terminals.get(id).info.role));
  teams.link({ srcNodeId: 7, srcSessionId: 'orc-beta', dstNodeId: 9, dstSessionId: null });
  teams.link({ srcNodeId: 7, srcSessionId: null, dstNodeId: 9, dstSessionId: null });
  const memory = join(dir, 'memory', 'node-7', 'team-2');
  mkdirSync(memory, { recursive: true }); writeFileSync(join(memory, 'MEMORY.md'), '- [Menu](menu.md) — scelte\n'); writeFileSync(join(memory, 'menu.md'), 'Il menu è a sinistra.\n');
  const record = team => workRecords({ dataDir: dir, nodeId: 7, project: node.path, team, actor: 'user', author: 'user', canManage: true, shareWithBrain: true, method: 'POST', body: { entryId: 'd1', kind: 'decision', decision: `Decisione di ${team}`, nextOwner: 'ORC' } });
  record('2'); record('3');
  const register = team => workRecords({ dataDir: dir, nodeId: 7, project: node.path, team, actor: 'orc', author: 'orc', canManage: true, shareWithBrain: true, method: 'GET', body: {} }).entries.length;
  assert.deepEqual(boardFiles(), ['7-2.json', '7-3.json', '7.json', 'links.json']);

  // The list of Impostazioni → Memoria: every squad with what it still holds; only the page reads it.
  assert.equal((await call('GET', '/api/squads', undefined, { page: false })).status, 403, 'not without the page’s own header');
  session('spy', 'operator', true);
  assert.equal((await call('GET', '/api/squads', undefined, { agent: 'spy' })).status, 403, 'an agent does not list the squads of the profile');
  terminals.delete('spy');
  let listed = (await ok('GET', '/api/squads')).nodes;
  assert.equal(listed.length, 1); assert.equal(listed[0].name, 'Fixture');
  const row = id => listed[0].teams.find(t => t.id === id);
  assert.deepEqual(listed[0].teams.map(t => t.id), ['1', '2', '3']);
  assert.deepEqual([row('2').name, row('2').sessions, row('2').alive, row('2').tasks, row('2').open, row('2').messages, row('2').memory], ['Beta', 2, 0, 1, 1, 1, true]);
  assert.equal(row('3').alive, 1); assert.equal(row('3').memory, false);
  console.log('PASS saved squads: listed per node with sessions, tasks, messages and own memory; the page only');

  // Who may delete, and when.
  assert.equal((await call('DELETE', '/api/squads', { nodeId: 7, team: '3' }, { agent: 'orc-gamma' })).status, 403, 'an orchestrator does not delete its squad');
  assert.equal((await call('DELETE', '/api/squads', { nodeId: 7, team: '3' }, { page: false })).status, 403, 'nor a request that does not come from the page');
  assert.equal((await call('DELETE', '/api/work/7', { from: 'user', team: '2' })).status, 404, 'the board route deletes no squad');
  const running = await call('DELETE', '/api/squads', { nodeId: 7, team: '3' });
  assert.equal(running.status, 409); assert.match(running.body.error, /Chiudi prima le sessioni/);
  assert.equal((await call('DELETE', '/api/squads', { nodeId: 7, team: '8' })).status, 404);
  assert.equal((await call('DELETE', '/api/squads', { nodeId: 7, team: 'brain' })).status, 404, 'the Main Brain’s board is not a squad');
  assert.equal((await call('DELETE', '/api/squads', { nodeId: '7', team: '2' })).status, 400);
  assert.equal((await call('DELETE', '/api/squads', { nodeId: 7, team: '../2' })).status, 400);
  assert.deepEqual(boardFiles(), ['7-2.json', '7-3.json', '7.json', 'links.json'], 'a refused delete changes nothing');
  console.log('PASS only the person deletes a squad, never one with a running session');

  // Deleting the second squad takes everything of it and nothing else.
  const gone = await ok('DELETE', '/api/squads', { nodeId: 7, team: '2' });
  assert.deepEqual(gone, { deleted: '2', name: 'Beta', sessions: 2 });
  assert.deepEqual(boardFiles(), ['7-3.json', '7.json', 'links.json']);
  assert.deepEqual(killed.sort(), ['op-beta', 'orc-beta'], 'its ended sessions are closed, the others stay');
  assert.deepEqual(teams.teams(7).map(t => t.id), ['1', '3']);
  assert.equal(teams.getLinks().length, 1, 'the link of a removed session goes, the link between nodes stays');
  assert.equal(teams.getLinks()[0].srcSessionId, null);
  assert.ok(!existsSync(memory), 'its own memory leaves the profile’s memory folder');
  const trash = readdirSync(join(dir, 'memory-trash'));
  assert.equal(trash.length, 1); assert.deepEqual(readdirSync(join(dir, 'memory-trash', trash[0])).sort(), ['MEMORY.md', 'menu.md'], 'and waits 30 days in the trash');
  assert.equal(register('2'), 0, 'its register goes'); assert.equal(register('3'), 1, 'another squad keeps its own');
  assert.equal(teams.get(7, '3').tasks.length, 1); assert.equal(teams.get(7).tasks.length, 1);
  assert.equal(teams.get(7).members['orc-beta'], undefined); assert.equal(teams.get(7).members['orc-gamma'], '3');
  assert.equal((await call('GET', '/api/work/7?team=2')).status, 404);
  const again = new Teams(dir);
  assert.deepEqual(again.teams(7).map(t => t.id), ['1', '3'], 'gone after a restart too');
  assert.equal(again.createTeam(7, {}).id, '4', 'a number is never given again');
  assert.equal(again.reserveCode(7, 'orchestrator'), 'ORC4', 'nor a session code');
  console.log('PASS a deleted squad: board, ended sessions, their links, register and own memory go; numbers are not reused');

  // The first squad cannot leave its node: it comes back empty, the rest of the node's file untouched.
  teams.setTeam(7, '1', { name: 'Vecchia', objective: 'Obiettivo superato' });
  teams.update(7, { summary: 'Riepilogo vecchio', memory: 'all' });
  const before = JSON.parse(readFileSync(join(dir, 'teams', '7.json'), 'utf8'));
  await ok('DELETE', '/api/squads', { nodeId: 7, team: '1' });
  const first = JSON.parse(readFileSync(join(dir, 'teams', '7.json'), 'utf8'));
  assert.deepEqual([first.tasks, first.messages, first.summary, first.inbox, first.policy], [[], [], '', undefined, { autoSpawn: false, maxAgents: 4 }]);
  assert.deepEqual(first.codes, before.codes, 'the node’s codes stay');
  assert.equal(first.nextTeam, before.nextTeam);
  assert.ok(killed.includes('orc-alfa'), 'its ended session is closed');
  assert.deepEqual([teams.team(7, '1').name, teams.team(7, '1').objective], ['Alfa', undefined], 'default name, no objective');
  assert.deepEqual(teams.teams(7).map(t => t.id), ['1', '3']);
  listed = (await ok('GET', '/api/squads')).nodes;
  assert.deepEqual(listed[0].teams.map(t => t.id), ['3'], 'an untouched first squad has nothing to delete and is not listed');
  console.log('PASS the first squad is emptied in place; the node keeps its codes and its other squads');

  // A node that left the index is still listed, after the ones on the map; an archived squad is restored from there.
  mkdirSync(join(dir, 'teams'), { recursive: true });
  writeFileSync(join(dir, 'teams', '99.json'), JSON.stringify({ summary: '', messages: [], tasks: [{ id: 'aaaa0001', title: 'Rimasto', scope: [], assignedTo: null, status: 'done', result: '', createdBy: 'user', updatedAt: 5 }], policy: { autoSpawn: false, maxAgents: 4 } }));
  terminals.delete('orc-gamma');
  teams.setTeam(7, '3', { archived: true });
  listed = (await ok('GET', '/api/squads')).nodes;
  assert.deepEqual(listed.map(n => [n.nodeId, n.path === null]), [[7, false], [99, true]]);
  assert.equal(listed[0].teams[0].archived, true);
  assert.deepEqual([listed[1].name, listed[1].teams[0].tasks, listed[1].teams[0].open], ['#99', 1, 0]);
  // Its last squad deleted, a node off the map leaves nothing in the profile; a node on the map keeps its file.
  await ok('DELETE', '/api/squads', { nodeId: 99, team: '1' });
  assert.ok(!existsSync(join(dir, 'teams', '99.json')), 'no board file keeps the old id');
  await ok('DELETE', '/api/squads', { nodeId: 7, team: '3' });
  assert.ok(existsSync(join(dir, 'teams', '7.json')), 'the codes of a node on the map stay');
  assert.deepEqual((await ok('GET', '/api/squads')).nodes, []);
  console.log('PASS archived squads and nodes that left the map are listed and deleted too');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
