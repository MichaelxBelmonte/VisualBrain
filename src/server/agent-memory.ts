// What the agent CLIs remember between sessions, as the folders and files they really are, so the person can read them
// and remove what is out of date (Impostazioni → Memoria).
// - Claude Code: `<account folder>/projects/<project>/memory/`, one per project and account. MEMORY.md is the index every
//   session reads when it starts (its first 200 lines or 25 KB); the other files are read when the index points to them.
// - A squad set to «Separata»: `memory/node-<n>/team-<t>/` in the profile, same layout.
// - Codex: `<account folder>/memories/`, written only when the person turned its memories on; what it has not yet
//   written as files stays in its own database, which is counted here and never changed.
// Nothing is deleted outright: a removed file moves to `memory-trash/` in the profile and leaves it after 30 days.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { agentHome, listAccounts, type AccountAgent } from './accounts.ts';
import { TeamError } from './team.ts';
import type { MemoryFile, MemoryStore } from '../shared/types.ts';

const MAX_FILES = 400, MAX_DEPTH = 3;
/** What Claude Code loads of MEMORY.md at the start of a session. */
export const STARTUP_LINES = 200, STARTUP_BYTES = 25_000;
const READ_LIMIT = 200_000;
const TRASH_DAYS = 30;
const INDEX = 'MEMORY.md';

const entries = (dir: string): Dirent[] => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

/** The regular files of a memory folder, newest first. Links are never followed: a store only holds what is inside it. */
function filesOf(dir: string): MemoryFile[] {
  const out: MemoryFile[] = [];
  const walk = (sub: string, depth: number) => {
    for (const e of entries(join(dir, sub))) {
      if (out.length >= MAX_FILES) return;
      const name = sub ? `${sub}/${e.name}` : e.name;
      if (e.isDirectory()) { if (depth < MAX_DEPTH) walk(name, depth + 1); continue; }
      if (!e.isFile() || e.name === '.DS_Store') continue;
      try { const s = lstatSync(join(dir, name)); out.push({ name, bytes: s.size, modified: Math.round(s.mtimeMs) }); } catch { /* gone meanwhile */ }
    }
  };
  walk('', 1);
  return out.sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name));
}

/** How Claude Code names a project's folder: its path with every character that is not a letter or a digit as «-». */
const encoded = (name: string) => name.replace(/[^a-zA-Z0-9]/g, '-');

/**
 * Whether the app may list a folder while it looks for a project. macOS asks the person before an app reads Desktop,
 * Documents, Downloads and the like, and refuses until they answer: opening Impostazioni must not raise that question.
 * Such a folder is listed only when a mapped folder is inside it or around it — access the person already gave. Pure.
 */
export function listable(dir: string, roots: readonly string[], home = homedir()): boolean {
  const inside = (path: string, parent: string) => path === parent || path.startsWith(parent + '/');
  const asked = [...['Desktop', 'Documents', 'Downloads', 'Library', 'Pictures', 'Movies', 'Music'].map(name => join(home, name)), '/Volumes'];
  return !asked.some(p => inside(dir, p)) || roots.some(r => inside(dir, r) || inside(r, dir));
}

/** The folders inside a folder, or null when it cannot be read (no permission): «not there» and «not allowed» differ. */
function foldersIn(dir: string): string[] | null {
  try { return readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() || e.isSymbolicLink()).map(e => e.name); }
  catch (error) { const code = (error as NodeJS.ErrnoException).code; return code === 'ENOENT' || code === 'ENOTDIR' ? [] : null; }
}

/**
 * The folder on disk behind a project name of Claude Code: its path, null when no folder matches any more, undefined
 * when that cannot be told (a folder on the way could not be listed, or the walk was cut short). The name loses the
 * difference between «/», spaces and dashes, so the tree is walked from the root keeping only the folders whose own
 * name fits what is left. `list` gives the folders of a folder, or null when it may not be read; at most 400 are read.
 */
export function projectPath(folder: string, list: (dir: string) => string[] | null = foldersIn): string | null | undefined {
  if (!folder.startsWith('-')) return null;
  let budget = 400, unsure = false;
  const seen = new Map<string, string[]>();
  const names = (dir: string) => {
    let n = seen.get(dir);
    if (!n) { const read = budget-- > 0 ? list(dir) : null; if (!read) unsure = true; n = read ?? []; seen.set(dir, n); }
    return n;
  };
  const walk = (dir: string, rest: string): string | null => {
    for (const name of names(dir)) {
      const part = '-' + encoded(name);
      if (rest === part) return join(dir, name);
      if (rest.startsWith(part + '-')) { const found = walk(join(dir, name), rest.slice(part.length)); if (found) return found; }
    }
    return null;
  };
  return walk('/', folder) ?? (unsure ? undefined : null);
}

function startupOf(dir: string, files: MemoryFile[]): MemoryStore['startup'] {
  if (!files.some(f => f.name === INDEX)) return undefined;
  try { const text = readFileSync(join(dir, INDEX), 'utf8'); return { lines: text ? text.replace(/\n$/, '').split('\n').length : 0, bytes: Buffer.byteLength(text) }; }
  catch { return undefined; }
}

/** Memories Codex keeps in its database and has not written as files. Read-only; undefined when it cannot be read. */
function codexPending(home: string): number | undefined {
  const file = join(home, 'memories_1.sqlite');
  if (!existsSync(file)) return undefined;
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try { return Number((db.prepare('SELECT count(*) AS n FROM stage1_outputs').get() as { n: number }).n); } finally { db.close(); }
  } catch { return undefined; }
}

const homes = (agent: AccountAgent) => [{ account: null as string | null, home: agentHome(agent) }, ...listAccounts().filter(a => a.agent === agent).map(a => ({ account: a.id as string | null, home: a.home }))];

/**
 * Every memory folder with something in it, the most recently written first. With `roots` (the mapped folders) each
 * project's folder is looked for on disk; with null it is not.
 */
export function memoryStores(dataDir: string, roots: readonly string[] | null = []): MemoryStore[] {
  const locate = (folder: string) => { const path = projectPath(folder, dir => listable(dir, roots!) ? foldersIn(dir) : null); return path === undefined ? {} : { project: path }; };
  const out: MemoryStore[] = [];
  const add = (store: Omit<MemoryStore, 'files' | 'bytes' | 'modified'>, files: MemoryFile[]) =>
    out.push({ ...store, files, bytes: files.reduce((n, f) => n + f.bytes, 0), modified: Math.max(0, ...files.map(f => f.modified)) });
  for (const { account, home } of homes('claude')) for (const e of entries(join(home, 'projects'))) {
    if (!e.isDirectory()) continue;
    const dir = join(home, 'projects', e.name, 'memory'), files = filesOf(dir);
    if (files.length) add({ id: `claude:${account ?? 'main'}:${e.name}`, agent: 'claude', kind: 'project', account, dir, folder: e.name, ...(roots ? locate(e.name) : {}), startup: startupOf(dir, files) }, files);
  }
  for (const node of entries(join(dataDir, 'memory'))) {
    const n = /^node-([1-9]\d*)$/.exec(node.name);
    if (!n || !node.isDirectory()) continue;
    for (const team of entries(join(dataDir, 'memory', node.name))) {
      const t = /^team-([1-9]\d{0,3}|brain)$/.exec(team.name);
      if (!t || !team.isDirectory()) continue;
      const dir = join(dataDir, 'memory', node.name, team.name), files = filesOf(dir);
      if (files.length) add({ id: `squad:${n[1]}:${t[1]}`, agent: 'claude', kind: 'squad', account: null, dir, nodeId: Number(n[1]), team: t[1], startup: startupOf(dir, files) }, files);
    }
  }
  for (const { account, home } of homes('codex')) {
    const dir = join(home, 'memories'), files = filesOf(dir), pending = codexPending(home);
    if (files.length || pending) add({ id: `codex:${account ?? 'main'}`, agent: 'codex', kind: 'codex', account, dir, ...(pending ? { pending } : {}) }, files);
  }
  return out.sort((a, b) => b.modified - a.modified);
}

/** A store and one of its files by the names the list gave: nothing else on disk can be reached through them. */
function find(dataDir: string, id: unknown, name?: unknown): { store: MemoryStore; file?: MemoryFile } {
  const store = typeof id === 'string' ? memoryStores(dataDir, null).find(s => s.id === id) : undefined;
  if (!store) throw new TeamError(404, 'Memoria non trovata');
  if (name === undefined) return { store };
  const file = store.files.find(f => f.name === name);
  if (!file) throw new TeamError(404, 'File di memoria non trovato');
  return { store, file };
}

export function readMemory(dataDir: string, id: unknown, name: unknown): { text: string; truncated: boolean } {
  const { store, file } = find(dataDir, id, name);
  const text = readFileSync(join(store.dir, file!.name), 'utf8');
  return text.length > READ_LIMIT ? { text: text.slice(0, READ_LIMIT), truncated: true } : { text, truncated: false };
}

/** The index without the lines that point to a removed file («- [Titolo](file.md) — …»). Pure. */
export function withoutPointers(index: string, name: string): string {
  const target = `](${name})`, encodedTarget = `](${encodeURI(name)})`;
  return index.split('\n').filter(line => !line.includes(target) && !line.includes(encodedTarget)).join('\n');
}

const stamp = (at: number) => new Date(at).toISOString().replace(/[:.]/g, '-');

/** Entries of the profile's memory trash older than 30 days. The folder name starts with the day it was filled. */
function emptyOldTrash(trash: string, now: number): void {
  for (const e of entries(trash)) {
    const day = Date.parse(e.name.slice(0, 10));
    if (e.isDirectory() && Number.isFinite(day) && now - day > (TRASH_DAYS + 1) * 86_400_000) rmSync(join(trash, e.name), { recursive: true, force: true });
  }
}

/**
 * Removes one file of a store, or all of it when no file is named. The files move to `memory-trash/<when>-<store>/` in
 * the profile, where they stay 30 days. Removing one file of a Claude memory also takes its line out of MEMORY.md, so no
 * session is pointed to a file that is not there. Sessions already running keep what they read when they started.
 */
export function deleteMemory(dataDir: string, id: unknown, name?: unknown, now = Date.now()): { removed: string[]; trash: string } {
  const { store, file } = find(dataDir, id, name);
  const targets = file ? [file] : store.files;
  const trashRoot = join(dataDir, 'memory-trash');
  const trash = join(trashRoot, `${stamp(now)}-${store.id.replace(/[^a-zA-Z0-9-]+/g, '_').slice(0, 80)}`);
  const removed: string[] = [];
  for (const f of targets) {
    const from = join(store.dir, f.name), to = join(trash, f.name);
    try {
      if (!lstatSync(from).isFile()) continue;
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      try { renameSync(from, to); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error; copyFileSync(from, to); unlinkSync(from); }
      removed.push(f.name);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  // Folders left empty inside the store go; the store's own folder stays for the CLI to write in again.
  for (const sub of [...new Set(removed.map(n => dirname(n)).filter(d => d !== '.'))].sort((a, b) => b.length - a.length)) {
    for (let d = sub; d !== '.'; d = dirname(d)) { try { rmdirSync(join(store.dir, d)); } catch { break; } }
  }
  if (file && store.agent === 'claude' && file.name !== INDEX && removed.length) {
    const index = join(store.dir, INDEX);
    try {
      const before = readFileSync(index, 'utf8'), after = withoutPointers(before, file.name);
      if (after !== before) { mkdirSync(trash, { recursive: true, mode: 0o700 }); writeFileSync(join(trash, `${INDEX}.prima`), before, { mode: 0o600 }); writeFileSync(index, after); }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  try { emptyOldTrash(trashRoot, now); } catch { /* the next removal tries again */ }
  return { removed, trash };
}

/** The memory of a deleted squad goes with it (to the same trash), and the node's folder when nothing else is in it. */
export function forgetSquadMemory(dataDir: string, nodeId: number, team: string, now = Date.now()): void {
  const id = `squad:${nodeId}:${team}`;
  if (memoryStores(dataDir, null).some(s => s.id === id)) deleteMemory(dataDir, id, undefined, now);
  const node = join(dataDir, 'memory', `node-${nodeId}`);
  rmSync(join(node, `team-${team}`), { recursive: true, force: true });
  try { rmdirSync(node); } catch { /* other squads keep theirs, or it was never there */ }
}
