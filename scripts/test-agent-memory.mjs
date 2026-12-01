// Impostazioni → Memoria: the memory folders of Claude Code and Codex as the profile and the CLIs keep them, read and
// removed file by file. Everything runs on invented folders: CLAUDE_CONFIG_DIR and CODEX_HOME point into a temporary
// directory before anything is imported, so the real ~/.claude and ~/.codex are never opened.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'vb-agent-memory-')));
process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude');
process.env.CODEX_HOME = join(dir, 'codex');
const { deleteMemory, listable, memoryStores, projectPath, readMemory, withoutPointers } = await import('../src/server/agent-memory.ts');
const { useAccounts } = await import('../src/server/accounts.ts');
const { handleApi } = await import('../src/server/api.ts');
const { Teams } = await import('../src/server/team.ts');
const { DEFAULTS } = await import('../src/server/config.ts');
const { dayLabel, sizeLabel, storeFacts, storeFlags, storeTitle, teamFacts } = await import('../src/ui/settings-memory.ts');
const { useAccountNames } = await import('../src/ui/account-names.ts');

const munge = path => path.replace(/[^a-zA-Z0-9]/g, '-');
const write = (file, text, daysAgo = 0) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text); if (daysAgo) { const at = new Date(Date.now() - daysAgo * 86_400_000); utimesSync(file, at, at); } };

try {
  // --- The folder behind a project name (pure with an injected tree): «/», spaces, dots and dashes all read «-».
  const tree = { '/': ['Users', 'private'], '/Users': ['mike'], '/Users/mike': ['Desktop', '.claude'], '/Users/mike/Desktop': ['Jet HR', 'Jet', 'vm'], '/Users/mike/Desktop/Jet': ['HR-old'], '/Users/mike/Desktop/Jet HR': ['visual-brain'], '/Users/mike/.claude': ['skills'] };
  const list = d => tree[d] ?? [];
  assert.equal(projectPath('-Users-mike-Desktop-vm', list), '/Users/mike/Desktop/vm');
  assert.equal(projectPath('-Users-mike-Desktop-Jet-HR-visual-brain', list), '/Users/mike/Desktop/Jet HR/visual-brain', 'a folder with a space, past a shorter sibling that fits the start');
  assert.equal(projectPath('-Users-mike-Desktop-Jet-HR-old', list), '/Users/mike/Desktop/Jet/HR-old');
  assert.equal(projectPath('-Users-mike--claude-skills', list), '/Users/mike/.claude/skills', 'a hidden folder reads as two dashes');
  assert.equal(projectPath('-Users-mike-Desktop-gone', list), null, 'moved or deleted');
  assert.equal(projectPath('-Users-mike-Desk', list), null, 'half a name is not a folder');
  assert.equal(projectPath('Users-mike', list), null);
  let reads = 0;
  assert.equal(projectPath('-a' + '-a'.repeat(900), () => { reads++; return ['a', 'a-a']; }), undefined, 'cut short: it cannot be told');
  assert.ok(reads <= 400, 'a deep tree of look-alikes stops after 400 folders');
  // A folder the app may not list is not «gone»: only what could be looked at is called missing.
  const closed = d => d === '/Users/mike/Desktop' ? null : list(d);
  assert.equal(projectPath('-Users-mike-Desktop-vm', closed), undefined);
  assert.equal(projectPath('-Users-mike--claude-skills', closed), '/Users/mike/.claude/skills', 'found elsewhere, whatever is closed');
  assert.equal(projectPath('-Users-mike-altro', closed), null, 'the closed folder was never on its way');
  const home = '/Users/mike';
  for (const dir of ['/', '/Users', home, home + '/.claude/projects', home + '/progetti/x', '/private/tmp/x']) assert.ok(listable(dir, [], home), dir);
  for (const dir of [home + '/Desktop', home + '/Documents/lavoro', home + '/Downloads', home + '/Library/Mail', '/Volumes/Disco']) assert.ok(!listable(dir, [], home), `macOS would ask for ${dir}`);
  assert.ok(listable(home + '/Desktop', [home + '/Desktop/JetHR'], home), 'around a mapped folder');
  assert.ok(listable(home + '/Desktop/JetHR/strumenti', [home + '/Desktop/JetHR'], home), 'inside a mapped folder');
  assert.ok(listable(home + '/Desktop/altro', [home + '/Desktop'], home));
  assert.ok(!listable(home + '/Documents', [home + '/Desktop'], home), 'a mapped Desktop opens nothing else');
  assert.ok(listable(home + '/Desktop-vecchio/x', [], home), 'a look-alike name is not the protected folder');
  console.log('PASS project folders found again from Claude Code’s names; missing ones told apart from those macOS keeps closed');

  assert.equal(withoutPointers('# Memoria\n- [Menu](menu.md) — a sinistra\n- [Tema](tema.md) — scuro\n', 'menu.md'), '# Memoria\n- [Tema](tema.md) — scuro\n');
  assert.equal(withoutPointers('- [Note](note di lavoro.md)\n- [Altro](altro.md)', 'note di lavoro.md'), '- [Altro](altro.md)');
  assert.equal(withoutPointers('- [Note](note%20di%20lavoro.md)\nresto', 'note di lavoro.md'), 'resto', 'a link written with %20');
  assert.equal(withoutPointers('- [Menu](menu.md.bak)\n', 'menu.md'), '- [Menu](menu.md.bak)\n', 'another file with a longer name stays');
  console.log('PASS the index loses only the lines that point to the removed file');

  // --- An invented machine: the main Claude folder, an extra account, a squad memory, Codex.
  const project = join(dir, 'work', 'Jet HR'), profile = join(dir, 'profile');
  mkdirSync(project, { recursive: true });
  const mainMemory = join(dir, 'claude', 'projects', munge(project), 'memory');
  write(join(mainMemory, 'MEMORY.md'), '- [Menu](menu.md) — a sinistra\n- [Tema](tema.md) — scuro\n');
  write(join(mainMemory, 'menu.md'), 'Il menu sta a sinistra.\n', 3);
  write(join(mainMemory, 'tema.md'), 'Tema scuro.\n', 90);
  write(join(mainMemory, 'archivio', 'vecchio.md'), 'Una nota in una sottocartella.\n', 120);
  write(join(dir, 'secret.txt'), 'fuori dalla memoria');
  symlinkSync(join(dir, 'secret.txt'), join(mainMemory, 'link.md'));
  const lost = join(dir, 'claude', 'projects', '-Users-nessuno-Desktop-sparito', 'memory');
  write(join(lost, 'MEMORY.md'), Array.from({ length: 230 }, (_, i) => `- riga ${i}`).join('\n') + '\n', 200);
  mkdirSync(join(dir, 'claude', 'projects', '-vuoto', 'memory'), { recursive: true });
  const extra = join(profile, 'accounts', 'claude-lavoro');
  write(join(extra, 'projects', munge(project), 'memory', 'MEMORY.md'), 'Account di lavoro.\n', 10);
  useAccounts([{ id: 'lavoro', agent: 'claude', label: 'Lavoro', home: extra }]);
  write(join(profile, 'memory', 'node-7', 'team-2', 'MEMORY.md'), 'Memoria della squadra.\n', 1);
  write(join(profile, 'memory', 'node-7', 'altro', 'x.md'), 'non è una squadra');
  write(join(dir, 'codex', 'memories', 'MEMORY.md'), 'Codex ricorda.\n', 5);
  write(join(dir, 'codex', 'memories', 'rollout_summaries', 'a.md'), 'Riassunto.\n', 5);
  const codexDb = new DatabaseSync(join(dir, 'codex', 'memories_1.sqlite'));
  codexDb.exec("CREATE TABLE stage1_outputs (thread_id TEXT PRIMARY KEY, raw_memory TEXT NOT NULL); INSERT INTO stage1_outputs VALUES ('t1','a'),('t2','b')");
  codexDb.close();

  let stores = memoryStores(profile);
  const by = id => stores.find(s => s.id === id);
  const mainId = `claude:main:${munge(project)}`, lostId = 'claude:main:-Users-nessuno-Desktop-sparito', extraId = `claude:lavoro:${munge(project)}`;
  assert.deepEqual(stores.map(s => s.id).sort(), [lostId, extraId, mainId, 'codex:main', 'squad:7:2'].sort(), 'only folders with something in them, of every account');
  assert.equal(stores[0].id, mainId, 'the most recently written first');
  const main = by(mainId);
  assert.deepEqual(main.files.map(f => f.name), ['MEMORY.md', 'menu.md', 'tema.md', 'archivio/vecchio.md'], 'newest first, sub-folders with «/», no symbolic link');
  assert.equal(main.project, project); assert.equal(main.account, null); assert.equal(main.kind, 'project');
  assert.deepEqual(main.startup, { lines: 2, bytes: Buffer.byteLength(readFileSync(join(mainMemory, 'MEMORY.md'))) });
  assert.equal(main.bytes, main.files.reduce((n, f) => n + f.bytes, 0));
  assert.equal(by(lostId).project, null); assert.equal(by(lostId).startup.lines, 230);
  assert.equal(by(extraId).account, 'lavoro');
  assert.deepEqual([by('squad:7:2').nodeId, by('squad:7:2').team, by('squad:7:2').kind], [7, '2', 'squad']);
  assert.deepEqual([by('codex:main').pending, by('codex:main').files.map(f => f.name).sort()], [2, ['MEMORY.md', 'rollout_summaries/a.md']]);
  console.log('PASS memories listed per project and account, per squad and for Codex, with what a session reads at start');

  // --- Reading: only a file the list gave.
  assert.deepEqual(readMemory(profile, mainId, 'menu.md'), { text: 'Il menu sta a sinistra.\n', truncated: false });
  for (const name of ['../../../../secret.txt', 'link.md', '/etc/hosts', 'MEMORY.md/..', '']) assert.throws(() => readMemory(profile, mainId, name), /File di memoria non trovato/, name);
  assert.throws(() => readMemory(profile, 'claude:main:../..', 'MEMORY.md'), /Memoria non trovata/);
  write(join(mainMemory, 'lungo.md'), 'x'.repeat(250_000));
  assert.deepEqual([readMemory(profile, mainId, 'lungo.md').text.length, readMemory(profile, mainId, 'lungo.md').truncated], [200_000, true]);
  rmSync(join(mainMemory, 'lungo.md'));
  console.log('PASS a memory file is read by the name the list gave, never by a path');

  // --- Removing one file: to the trash, its line out of the index, the old index kept beside.
  const now = Date.now();
  const one = deleteMemory(profile, mainId, 'menu.md', now);
  assert.deepEqual(one.removed, ['menu.md']);
  assert.ok(!existsSync(join(mainMemory, 'menu.md')));
  assert.equal(readFileSync(join(one.trash, 'menu.md'), 'utf8'), 'Il menu sta a sinistra.\n', 'the file waits in the profile’s trash');
  assert.equal(readFileSync(join(mainMemory, 'MEMORY.md'), 'utf8'), '- [Tema](tema.md) — scuro\n');
  assert.match(readFileSync(join(one.trash, 'MEMORY.md.prima'), 'utf8'), /menu\.md/, 'the index as it was');
  assert.ok(one.trash.startsWith(join(profile, 'memory-trash') + '/'));
  assert.throws(() => deleteMemory(profile, mainId, '../../../../secret.txt'), /File di memoria non trovato/);
  assert.equal(readFileSync(join(dir, 'secret.txt'), 'utf8'), 'fuori dalla memoria');
  deleteMemory(profile, mainId, 'archivio/vecchio.md', now + 1000);
  assert.ok(!existsSync(join(mainMemory, 'archivio')), 'a sub-folder left empty goes');
  console.log('PASS one file removed: kept 30 days in the trash, its pointer taken out of MEMORY.md');

  // --- Emptying a memory, and the trash losing what is older than 30 days.
  const old = join(profile, 'memory-trash', '2020-01-01T00-00-00-000Z-vecchio');
  write(join(old, 'x.md'), 'vecchio');
  const all = deleteMemory(profile, mainId, undefined, now + 2000);
  assert.deepEqual(all.removed.sort(), ['MEMORY.md', 'tema.md']);
  assert.deepEqual(readdirSync(mainMemory), ['link.md'], 'the folder stays for the CLI; what was never listed is not touched');
  assert.ok(!existsSync(old), 'trash older than 30 days is gone');
  assert.ok(existsSync(one.trash), 'recent trash stays');
  stores = memoryStores(profile);
  assert.ok(!by(mainId), 'an emptied memory is no longer listed');
  assert.ok(by(extraId), 'the other account’s memory of the same project is untouched');
  deleteMemory(profile, 'codex:main', 'rollout_summaries/a.md', now + 3000);
  assert.deepEqual(memoryStores(profile).find(s => s.id === 'codex:main').files.map(f => f.name), ['MEMORY.md']);
  assert.equal(new DatabaseSync(join(dir, 'codex', 'memories_1.sqlite'), { readOnly: true }).prepare('SELECT count(*) AS n FROM stage1_outputs').get().n, 2, 'Codex’s database is only counted');
  console.log('PASS a whole memory emptied; old trash cleared; Codex’s database never written');

  // --- The routes: the page only.
  const ctx = { cfg: { ...DEFAULTS, dataDir: profile, language: 'it' }, cache: { nodes: new Map(), incident: () => [], evidence: () => new Map(), children: new Map(), areas: [] },
    db: { get: () => undefined, all: () => [] }, teams: new Teams(profile), terms: { list: () => [], get: () => undefined } };
  async function call(method, path, payload, headers = { 'sec-fetch-site': 'same-origin' }) {
    const req = Readable.from(method === 'GET' ? [] : [Buffer.from(JSON.stringify(payload ?? {}))]);
    req.method = method; req.url = path; req.headers = headers;
    let status, body;
    await handleApi(ctx, req, { writeHead(s) { status = s; }, end(text) { body = JSON.parse(text); } });
    return { status, body };
  }
  for (const headers of [{}, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-origin', authorization: 'Bearer x' }]) {
    assert.equal((await call('GET', '/api/memory', undefined, headers)).status, 403);
    assert.equal((await call('GET', `/api/memory/file?store=${encodeURIComponent(extraId)}&name=MEMORY.md`, undefined, headers)).status, 403);
    assert.equal((await call('DELETE', '/api/memory', { store: extraId }, headers)).status, 403);
  }
  assert.deepEqual((await call('GET', '/api/memory')).body.stores.map(s => s.id).sort(), [lostId, extraId, 'codex:main', 'squad:7:2'].sort());
  assert.equal((await call('GET', `/api/memory/file?store=${encodeURIComponent(extraId)}&name=MEMORY.md`)).body.text, 'Account di lavoro.\n');
  assert.equal((await call('GET', `/api/memory/file?store=${encodeURIComponent(extraId)}&name=..%2Fx`)).status, 404);
  assert.equal((await call('DELETE', '/api/memory', { store: extraId, name: 7 })).status, 400);
  assert.equal((await call('DELETE', '/api/memory', { store: 'nessuna' })).status, 404);
  assert.deepEqual((await call('DELETE', '/api/memory', { store: extraId, name: 'MEMORY.md' })).body.removed, ['MEMORY.md']);
  assert.equal((await call('POST', '/api/memory', {})).status, 405);
  console.log('PASS /api/memory: listed, read and removed by the page only');

  // --- What the section writes (pure): sizes, days, the line on a squad, names and flags of a memory.
  assert.deepEqual([sizeLabel(340, 'it-IT'), sizeLabel(1240, 'it-IT'), sizeLabel(20_480, 'it-IT'), sizeLabel(2_100_000, 'en-GB')], ['340 B', '1,2 KB', '20 KB', '2.1 MB']);
  const at = Date.UTC(2026, 10, 24, 12);
  assert.equal(dayLabel(at, at, 'it-IT'), '24 nov'); assert.equal(dayLabel(Date.UTC(2025, 2, 3, 12), at, 'it-IT'), '3 mar 2025'); assert.equal(dayLabel(0), '');
  assert.equal(teamFacts({ alive: 0, sessions: 2, tasks: 9, open: 8, messages: 120, updatedAt: at, memory: true }, at), 'ferma · 8 aperti su 9 incarichi · 120 messaggi · 2 sessioni terminate · memoria separata · ultima attività 24 nov');
  assert.equal(teamFacts({ alive: 0, sessions: 1, tasks: 1, open: 1, messages: 1, updatedAt: 0, memory: false }, at), 'ferma · 1 incarico aperto · 1 messaggio · 1 sessione terminata', 'one of each reads in the singular');
  assert.equal(teamFacts({ alive: 2, sessions: 2, tasks: 4, open: 0, messages: 0, updatedAt: 0, memory: false }, at), '2 sessioni attive · 4 incarichi, tutti chiusi');
  assert.equal(teamFacts({ alive: 1, sessions: 1, tasks: 0, open: 0, messages: 0, updatedAt: 0, memory: false }, at), '1 sessione attiva · nessun incarico');
  const nodes = [{ nodeId: 7, name: 'Fixture', path: '/x', teams: [{ id: '2', name: 'Beta' }] }];
  stores = memoryStores(profile);
  assert.equal(storeTitle({ kind: 'project', project: '/Users/mike/Desktop/vm', folder: '-Users-mike-Desktop-vm' }, nodes), '~/Desktop/vm');
  assert.equal(storeTitle(by(lostId), nodes), '-Users-nessuno-Desktop-sparito', 'no folder: Claude Code’s own name');
  assert.equal(storeTitle(by('squad:7:2'), nodes), 'Squadra Beta · Fixture');
  assert.equal(storeTitle({ kind: 'squad', nodeId: 8, team: '3' }, nodes), 'Squadra 3 · #8');
  assert.deepEqual(storeFlags(by(lostId), nodes).map(f => f.text), ['cartella non trovata', 'indice troppo lungo', 'ferma da tempo']);
  assert.deepEqual(storeFlags(by('squad:7:2'), nodes), []);
  assert.deepEqual(storeFlags({ ...by(lostId), project: undefined, startup: { lines: 3, bytes: 90 }, modified: Date.now() }, nodes), [], 'a folder that could not be looked at is not called missing');
  assert.deepEqual(storeFlags({ ...by('squad:7:2'), team: '5' }, nodes).map(f => f.text), ['squadra eliminata']);
  useAccountNames({ accounts: [{ id: 'lavoro', agent: 'claude', label: 'Lavoro' }], main: { claude: 'Personale' } });
  assert.equal(storeFacts({ agent: 'claude', account: null, files: [{}, {}], bytes: 2048, modified: at, startup: { lines: 37, bytes: 900 } }, at), 'Claude · Personale · 2 file · 2 KB · scritta il 24 nov · all’avvio: 37 righe');
  assert.equal(storeFacts({ agent: 'codex', account: 'lavoro', files: [], bytes: 0, modified: 0, pending: 3 }, at), 'Codex · Lavoro · 0 file · 3 nel database di Codex');
  assert.match(storeFacts({ agent: 'claude', account: null, files: [{}], bytes: 40, modified: 0, startup: { lines: 1, bytes: 40 } }, at), /1 file · 40 B · all’avvio: 1 riga$/);
  // Every sentence of the section has its English: nothing is left half translated.
  const { en } = await import('../src/ui/locales/en.ts');
  const section = readFileSync(join(import.meta.dirname, '..', 'src', 'ui', 'settings-memory.ts'), 'utf8') + readFileSync(join(import.meta.dirname, '..', 'src', 'ui', 'confirm.ts'), 'utf8');
  const sentences = [...section.matchAll(/\btr\('((?:[^'\\]|\\.)*)'\)/g)].map(m => m[1]);
  assert.ok(sentences.length > 40);
  for (const text of sentences) assert.ok(en[text] !== undefined, `no English for: ${text}`);
  console.log('PASS the section’s lines: sizes, days, squads, names and flags of a memory, all with their English');

  // --- No native confirm() is left in the interface: the Mac app's web view answers «no» without showing it.
  const ui = join(import.meta.dirname, '..', 'src', 'ui');
  for (const name of readdirSync(ui).filter(n => n.endsWith('.ts'))) {
    const code = readFileSync(join(ui, name), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(code, /(?<![\w.])(?:window\.)?(?:confirm|alert|prompt)\(/, `${name}: use askConfirm (confirm.ts), not the browser’s dialog`);
  }
  console.log('PASS the interface asks with its own dialog, never with the browser’s confirm()');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
