// The viewer uses the user's OpenSSH alias and known_hosts. Only the fixed reader goes to the remote interpreter.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { globToRegExp, type Config } from './config.ts';
import { TeamError } from './team.ts';
import { isLogPath, type RemoteFolder, type RemoteSnapshot } from '../shared/remote-folder.ts';

const configName = 'remote-folder.json';
const reader = new URL('./remote-reader.py', import.meta.url);
const invalid = () => new TeamError(400, 'Indica un alias SSH e un percorso assoluto sulla VM.');
const safePart = (s: string) => !!s && s !== '.' && s !== '..' && !/[\x00-\x1f\x7f]/.test(s);
export function remoteFolder(body: Record<string, unknown>): RemoteFolder {
  const { host, root } = body;
  if (typeof host !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(host)
    || typeof root !== 'string' || !root.startsWith('/') || root.length > 4096) throw invalid();
  const segments = root.split('/').filter(Boolean);
  if (!segments.every(safePart)) throw invalid();
  return { host, root: '/' + segments.join('/') };
}

export async function savedRemoteFolder(dataDir: string): Promise<RemoteFolder | null> {
  try { return remoteFolder(JSON.parse(await readFile(join(dataDir, configName), 'utf8'))); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
}

export async function saveRemoteFolder(dataDir: string, folder: RemoteFolder): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const path = join(dataDir, configName), temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(folder) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}

const cursorCli = '/Applications/Cursor.app/Contents/Resources/app/bin/cursor';
export async function openRemoteCursor(folder: RemoteFolder): Promise<void> {
  if (!existsSync(cursorCli)) throw new TeamError(404, 'Cursor non è installato in Applicazioni.');
  const uri = 'vscode-remote://ssh-remote+' + folder.host + folder.root.split('/').map(encodeURIComponent).join('/');
  try { await promisify(execFile)(cursorCli, ['--folder-uri', uri], { timeout: 15_000 }); }
  catch { throw new TeamError(502, 'Cursor non ha aperto la cartella SSH.'); }
}

function relativeParts(value: unknown, excluded: string[]): string[] {
  if (value === undefined || value === '') return [];
  if (typeof value !== 'string' || value.length > 4096) throw new TeamError(400, 'Percorso remoto non valido');
  const parts = value.split('/');
  if (!parts.every(s => safePart(s) && !excluded.includes(s))) throw new TeamError(400, 'Percorso remoto non valido');
  return parts;
}

export async function remoteSnapshot(cfg: Pick<Config, 'secretPatterns' | 'excludeNames'>, folder: RemoteFolder, body: Record<string, unknown>, signal?: AbortSignal): Promise<RemoteSnapshot> {
  const dir = relativeParts(body.dir, cfg.excludeNames), file = relativeParts(body.file, cfg.excludeNames);
  const secret = file.some(part => cfg.secretPatterns.some(glob => globToRegExp(glob).test(part)));
  const tail = isLogPath(file.join('/'));
  const input = { root: folder.root, dir, file: secret ? [] : file, revision: typeof body.revision === 'string' ? body.revision.slice(0, 120) : '', tail, excluded: cfg.excludeNames };
  const encoded = Buffer.from(JSON.stringify(input)).toString('base64');
  const program = readFileSync(reader, 'utf8');
  return new Promise((resolve, reject) => {
    const child = execFile('/usr/bin/ssh', ['-T', '-a', '-x', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', 'UpdateHostKeys=no', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no', '-o', 'ConnectTimeout=6',
      '--', folder.host, 'python3 -IB -'], { signal, timeout: 12_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        const reason = /host key verification|host identification has changed/i.test(stderr) ? 'Verifica la chiave dell’host SSH da Terminale.'
          : /permission denied/i.test(stderr) ? 'Autenticazione SSH non riuscita.'
          : /python3:.*not found/i.test(stderr) ? 'Sulla VM serve Python 3.' : 'Connessione SSH non riuscita. Controlla alias, rete e accesso da Terminale.';
        reject(new TeamError(502, reason)); return;
      }
      try {
        const snapshot = JSON.parse(stdout);
        if (!Array.isArray(snapshot.entries)) throw Error();
        if (secret) snapshot.file = { secret: true };
        resolve(snapshot);
      } catch { reject(new TeamError(502, 'Cartella remota non leggibile. Verifica il percorso e i permessi.')); }
    });
    child.stdin?.on('error', () => { /* An early SSH exit is reported by the callback. */ });
    child.stdin?.end("import base64, json\nrequest = json.loads(base64.b64decode('" + encoded + "'))\n" + program);
  });
}
