// Small durable boards per node, shared by independent CLI providers: one per squad of the node, plus the Main Brain's.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentName, AgentRole, BoardColumn, ClaudeMemory, InboxColumn, InboxItem, InboxKind, SavedSquad, SwarmProposal, TeamBoard, TeamInfo, TeamLink, TeamMessage, TeamSummary, TeamTask, TaskEvent, TerminalInfo } from '../shared/types.ts';

export class TeamError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export function boundedText(value: unknown, max: number, required = false): string {
  if (value !== undefined && typeof value !== 'string') throw new TeamError(400, 'Testo non valido');
  const text = (value as string | undefined)?.trim() ?? '';
  if (text.length > max || (required && !text)) throw new TeamError(400, `Testo richiesto, massimo ${max} caratteri`);
  return text;
}

/**
 * The fields of a task the person and the orchestrator may write, checked here so a board file never holds odd values.
 * Empty description, normal priority and no labels are stored as absent. Pure, apart from throwing.
 */
export function taskFields(body: { title?: unknown; description?: unknown; scope?: unknown; priority?: unknown; labels?: unknown; order?: unknown; column?: unknown }): Partial<Pick<TeamTask, 'title' | 'description' | 'scope' | 'priority' | 'labels' | 'order' | 'column'>> & { clear?: Array<'description' | 'priority' | 'labels' | 'column'> } {
  const out: ReturnType<typeof taskFields> = {}, clear: Array<'description' | 'priority' | 'labels' | 'column'> = [];
  if (body.title !== undefined) out.title = boundedText(body.title, 1000, true);
  if (body.description !== undefined) { const text = boundedText(body.description, 4000); if (text) out.description = text; else clear.push('description'); }
  if (body.scope !== undefined) {
    if (!Array.isArray(body.scope) || body.scope.length > 16 || body.scope.some(p => typeof p !== 'string' || p.length > 500)) throw new TeamError(400, 'scope: massimo 16 percorsi');
    out.scope = (body.scope as string[]).map(p => p.trim()).filter(Boolean);
  }
  if (body.priority !== undefined) {
    if (body.priority !== 'high' && body.priority !== 'low' && body.priority !== 'normal' && body.priority !== null) throw new TeamError(400, 'Priorità non valida');
    if (body.priority === 'high' || body.priority === 'low') out.priority = body.priority; else clear.push('priority');
  }
  if (body.labels !== undefined) {
    if (!Array.isArray(body.labels) || body.labels.length > 8 || body.labels.some(l => typeof l !== 'string' || !l.trim() || l.trim().length > 24)) throw new TeamError(400, 'Etichette: al massimo 8, di 24 caratteri');
    const seen = new Set<string>(), labels = (body.labels as string[]).map(l => l.trim()).filter(l => !seen.has(l.toLowerCase()) && seen.add(l.toLowerCase()));
    if (labels.length) out.labels = labels; else clear.push('labels');
  }
  if (body.order !== undefined) { if (typeof body.order !== 'number' || !Number.isFinite(body.order)) throw new TeamError(400, 'Ordine non valido'); out.order = body.order; }
  if (body.column !== undefined) {
    if (body.column === null || body.column === '') clear.push('column');
    else if (typeof body.column === 'string' && COLUMN_ID.test(body.column)) out.column = body.column;
    else throw new TeamError(400, 'Colonna non valida');
  }
  if (clear.length) out.clear = clear;
  return out;
}

const COLUMN_ID = /^c[a-z0-9]{1,12}$/;
/**
 * The columns a person adds to a squad board: at most 4, a name of up to 24 characters, each resting on a status.
 * New ones get an id here. Pure, so the rules are testable.
 */
export function boardColumns(value: unknown): BoardColumn[] {
  if (!Array.isArray(value) || value.length > 4) throw new TeamError(400, 'Colonne: al massimo 4');
  const seen = new Set<string>();
  return value.map(c => {
    const name = typeof c?.name === 'string' ? c.name.trim() : '';
    if (!name || name.length > 24) throw new TeamError(400, 'Nome della colonna: da 1 a 24 caratteri');
    if (!['pending', 'working', 'done'].includes(c.status)) throw new TeamError(400, 'Stato della colonna: pending, working o done');
    let id = typeof c.id === 'string' && COLUMN_ID.test(c.id) ? c.id : '';
    while (!id || seen.has(id)) id = 'c' + randomUUID().replace(/-/g, '').slice(0, 8);
    seen.add(id);
    return { id, name, status: c.status as BoardColumn['status'] };
  });
}

/** Codes name team sessions for people and agents alike: one prefix per role and a number that is never reused in the node. */
const CODE_PREFIX: Record<AgentRole, string> = { orchestrator: 'ORC', operator: 'OP', reviewer: 'REV', brain: 'BRAIN' };
const KEEP_CODES = 300;
/** The node's first squad: its board is the node file that existed before squads, so nothing older changes. */
export const DEFAULT_TEAM = '1';
/** The Main Brain's board: squad summaries, its messages, the proposals it makes and what orchestrators report to it. */
export const BRAIN_TEAM = 'brain';
export const TEAM_COLORS = 8;
const TEAM_NAMES = ['Alfa', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda', 'Mu'];
const KEEP_INBOX = 300;
const teamName = (n: number) => TEAM_NAMES[(n - 1) % TEAM_NAMES.length] + (n > TEAM_NAMES.length ? ` ${n}` : '');
export const isTeamId = (value: unknown): value is string => typeof value === 'string' && /^(?:[1-9]\d{0,3}|brain)$/.test(value);
const emptyBoard = (): TeamBoard => ({ summary: '', messages: [], tasks: [], policy: { autoSpawn: false, maxAgents: 4 } });
const INBOX_KINDS: InboxKind[] = ['result', 'blocked', 'question', 'note'];
export const MEMORY_MODES: ClaudeMemory[] = ['leaders', 'all', 'squad', 'off'];

/**
 * Claude Code auto memory for one session of a squad: undefined keeps the project's memory (one per Git repository, shared by
 * its worktrees), 'off' disables it, a path gives the session that directory. Orchestrators and the Main Brain lead; operators
 * and reviewers report through the board, so by default only the leader writes to memory.
 */
export function memoryFor(policy: TeamBoard['policy'], role: AgentRole | undefined, dataDir: string, nodeId: number, team: string): string | undefined {
  if (!role) return undefined;
  const mode = policy.memory ?? 'leaders', leader = role === 'orchestrator' || role === 'brain';
  if (mode === 'all') return undefined;
  if (mode === 'off' || !leader) return 'off';
  return mode === 'squad' ? join(dataDir, 'memory', `node-${nodeId}`, `team-${team}`) : undefined;
}
const INBOX_COLUMNS: InboxColumn[] = ['new', 'ready', 'forwarded', 'archived'];
const KIND_WORDS: Record<'it' | 'en', Record<InboxKind, string>> = {
  it: { result: 'Risultato', blocked: 'Bloccato', question: 'Domanda', note: 'Nota' },
  en: { result: 'Result', blocked: 'Blocked', question: 'Question', note: 'Note' },
};
/** By rule, no model: a finished task is a result, a blocked one a block, a message ending in a question a question. */
export const classify = (text: string): InboxKind => /\?\s*$|\?\s/.test(text) ? 'question' : 'note';

export class Teams {
  private readonly boards = new Map<string, TeamBoard>();
  private readonly dir: string;
  private links: TeamLink[] | null = null;
  /** Hears every saved board with its tasks before and after (local Stats). It must not throw, nor slow the save. */
  onTasks?: (nodeId: number, team: string, before: readonly TeamTask[], after: readonly TeamTask[]) => void;
  /** Hears every saved board (the window shows it again at once). It must not throw. */
  onSave?: (nodeId: number, team: string) => void;
  constructor(dataDir: string) { this.dir = join(dataDir, 'teams'); }
  getLinks(): TeamLink[] {
    if (this.links === null) {
      try { this.links = JSON.parse(readFileSync(join(this.dir, 'links.json'), 'utf8')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; this.links = []; }
    }
    return this.links!;
  }
  private saveLinks(links: TeamLink[]): void {
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, 'links.json');
    writeFileSync(file + '.tmp', JSON.stringify(links), { mode: 0o600 });
    renameSync(file + '.tmp', file); this.links = links;
  }
  link(endpoints: Omit<TeamLink, 'id'>): TeamLink {
    const links = this.getLinks();
    const equal = (a: TeamLink, b: Omit<TeamLink, 'id'>) => a.srcNodeId === b.srcNodeId && a.dstNodeId === b.dstNodeId && a.srcSessionId === b.srcSessionId && a.dstSessionId === b.dstSessionId;
    const reverse = { srcNodeId: endpoints.dstNodeId, dstNodeId: endpoints.srcNodeId, srcSessionId: endpoints.dstSessionId, dstSessionId: endpoints.srcSessionId };
    const existing = links.find(l => equal(l, endpoints) || equal(l, reverse));
    if (existing) return existing;
    if (links.length >= 500) throw new TeamError(409, 'Troppi collegamenti tra squadre');
    const link = { id: randomUUID().slice(0, 8), ...endpoints };
    this.saveLinks([...links, link]); return link;
  }
  unlink(id: string): void { this.saveLinks(this.getLinks().filter(l => l.id !== id)); }
  /**
   * Inside a node, a squad talks within itself and the Main Brain with the orchestrators; squads stay apart otherwise.
   * Between nodes (or between squads of a node) only the channels the person created.
   */
  canTalk(a: TerminalInfo, b: TerminalInfo): boolean {
    if (a.nodeId != null && a.nodeId === b.nodeId) {
      if (this.teamOf(a.nodeId, a) === this.teamOf(b.nodeId, b)) return true;
      if ((a.role === 'brain' && b.role === 'orchestrator') || (b.role === 'brain' && a.role === 'orchestrator')) return true;
    }
    return this.getLinks().some(l => {
      const matches = (src: TerminalInfo, dst: TerminalInfo) => src.nodeId === l.srcNodeId && dst.nodeId === l.dstNodeId && (l.srcSessionId ? src.id === l.srcSessionId : src.role === 'orchestrator') && (l.dstSessionId ? dst.id === l.dstSessionId : dst.role === 'orchestrator');
      return matches(a, b) || matches(b, a);
    });
  }
  private key(nodeId: number, team: string): string {
    if (!Number.isSafeInteger(nodeId) || nodeId <= 0) throw new TeamError(400, 'Nodo non valido');
    if (!isTeamId(team)) throw new TeamError(400, 'Squadra non valida');
    return team === DEFAULT_TEAM ? String(nodeId) : `${nodeId}-${team}`;
  }
  private taskEvent(nodeId: number, task: TeamTask, kind: TaskEvent['kind'], actor: string, result?: string): void {
    const codes = this.get(nodeId).codes?.ids ?? {};
    const actorCode = codes[actor], ownerCode = task.assignedTo ? codes[task.assignedTo] ?? task.blockedOwnerCode : undefined;
    const people = task.participants ??= {};
    if (actorCode) people[actorCode] = actor;
    if (ownerCode && task.assignedTo) people[ownerCode] = task.assignedTo;
    (task.history ??= []).push({ at: task.updatedAt, kind, actor, owner: task.assignedTo, status: task.status,
      ...(actorCode && { actorCode }), ...(ownerCode && { ownerCode }), ...(result && { result }) });
  }

  /** The board of a squad (the node's first squad by default). The first squad's file also keeps the node's codes and squads. */
  get(nodeId: number, team = DEFAULT_TEAM): TeamBoard {
    const key = this.key(nodeId, team);
    if (!this.boards.has(key)) {
      let saved = emptyBoard();
      try { saved = JSON.parse(readFileSync(join(this.dir, `${key}.json`), 'utf8')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const codes = (team === DEFAULT_TEAM ? saved : this.get(nodeId)).codes?.ids;
      const notices = new Map<string, TeamMessage>();
      for (const message of saved.messages) {
        const match = /^(?:Incarico|Task) ([a-f0-9]{8}): /.exec(message.text);
        if (match && !notices.has(match[1])) notices.set(match[1], message);
      }
      for (const task of saved.tasks) {
        if (task.status === 'blocked' && task.assignedTo && codes?.[task.assignedTo])
          task.blockedOwnerCode ??= codes[task.assignedTo];
        for (const id of [task.createdBy, task.assignedTo]) {
          const code = id && (codes?.[id] ?? (id === task.assignedTo ? task.blockedOwnerCode : undefined));
          if (id && code) (task.participants ??= {})[code] = id;
        }
        if (task.history) continue;
        task.history = [];
        const notice = notices.get(task.id);
        if (notice && notice.from === task.createdBy) {
          task.prompt = notice.text.slice(notice.text.indexOf(': ') + 2);
          task.promptFromNotice = true;
          const ownerCode = notice.to ? codes?.[notice.to] : undefined;
          if (ownerCode && notice.to) (task.participants ??= {})[ownerCode] = notice.to;
          task.history.push({ kind: 'requested', at: notice.createdAt, actor: notice.from, actorCode: codes?.[notice.from],
            status: 'pending', owner: notice.to, ownerCode });
        }
        task.history.push({ kind: 'snapshot', at: task.updatedAt, status: task.status, owner: task.assignedTo,
          ownerCode: task.assignedTo ? codes?.[task.assignedTo] ?? task.blockedOwnerCode : undefined, actor: '' });
      }
      this.boards.set(key, saved);
    }
    return this.boards.get(key)!;
  }
  private save(nodeId: number, board: TeamBoard, team = DEFAULT_TEAM): void {
    const key = this.key(nodeId, team);
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, `${key}.json`);
    const temp = `${file}.tmp`;
    writeFileSync(temp, JSON.stringify(board), { mode: 0o600 });
    renameSync(temp, file);
    const before = this.boards.get(key)?.tasks ?? [];
    this.boards.set(key, board);
    if (this.onTasks && before !== board.tasks) try { this.onTasks(nodeId, team, before, board.tasks); } catch { /* measurements never stop a board */ }
    try { this.onSave?.(nodeId, team); } catch { /* the window catches up at its next read */ }
  }

  /** The node's squads, oldest first. The first squad exists implicitly: boards from before squads are its board. */
  teams(nodeId: number): TeamInfo[] {
    const list = this.get(nodeId).teams ?? [];
    return list.some(t => t.id === DEFAULT_TEAM) ? list : [{ id: DEFAULT_TEAM, name: teamName(1), color: 0, createdAt: 0 }, ...list];
  }
  team(nodeId: number, id: string): TeamInfo | undefined { return this.teams(nodeId).find(t => t.id === id); }
  createTeam(nodeId: number, body: { name?: unknown; objective?: unknown } = {}): TeamInfo {
    const node = structuredClone(this.get(nodeId));
    const list = this.teams(nodeId);
    if (list.filter(t => !t.archived).length >= 12) throw new TeamError(409, 'Troppe squadre nel nodo: archiviane una');
    const number = Math.max(node.nextTeam ?? 2, ...list.map(t => Number(t.id) + 1).filter(Number.isFinite));
    const name = boundedText(body.name, 40) || teamName(number);
    const team: TeamInfo = { id: String(number), name, color: (number - 1) % TEAM_COLORS, createdAt: Date.now(), ...(boundedText(body.objective, 4000) ? { objective: boundedText(body.objective, 4000) } : {}) };
    node.teams = [...list, team]; node.nextTeam = number + 1;
    this.save(nodeId, node); return team;
  }
  setTeam(nodeId: number, id: string, patch: Partial<Pick<TeamInfo, 'name' | 'objective' | 'archived' | 'worktree'>>): TeamInfo {
    if (!this.team(nodeId, id)) throw new TeamError(404, 'Squadra non trovata');
    const node = structuredClone(this.get(nodeId));
    node.teams = this.teams(nodeId).map(t => {
      if (t.id !== id) return t;
      const next = { ...t, ...patch };
      for (const k of Object.keys(next) as (keyof TeamInfo)[]) if (next[k] === undefined || next[k] === '' || next[k] === false) delete next[k];
      return next;
    });
    this.save(nodeId, node); return this.team(nodeId, id)!;
  }
  /** Forgets a squad created by a launch that failed (never the first squad). */
  removeTeam(nodeId: number, id: string): void {
    if (id === DEFAULT_TEAM) return;
    const node = structuredClone(this.get(nodeId));
    node.teams = this.teams(nodeId).filter(t => t.id !== id);
    this.save(nodeId, node);
  }
  /**
   * Removes a squad for good (the person only, checked by the route): its board with tasks, messages, sorting board,
   * summary, columns and settings, its place among the node's squads and the sessions filed under it. The first squad
   * cannot leave the node, whose codes and squad list live in its file: it goes back to an empty board with its default
   * name. Session codes and squad numbers are never given again. Returns what the squad was.
   */
  deleteTeam(nodeId: number, id: string): TeamInfo {
    const info = this.team(nodeId, id);
    if (!info || id === BRAIN_TEAM) throw new TeamError(404, 'Squadra non trovata');
    const node = structuredClone(this.get(nodeId));
    const rest = this.teams(nodeId).filter(t => t.id !== id);
    // Without its entry the first squad is listed again by default; a list with nothing else is not kept.
    if (rest.length) node.teams = rest; else delete node.teams;
    // The next number is written down before the squad goes: a number is never reused, even after a restart.
    node.nextTeam = Math.max(node.nextTeam ?? 2, Number(id) + 1);
    if (node.members) node.members = Object.fromEntries(Object.entries(node.members).filter(([, team]) => team !== id));
    if (id === DEFAULT_TEAM) { Object.assign(node, { summary: '', messages: [], tasks: [], policy: emptyBoard().policy }); delete node.inbox; }
    this.save(nodeId, node);
    if (id !== DEFAULT_TEAM) {
      const key = this.key(nodeId, id);
      rmSync(join(this.dir, `${key}.json`), { force: true });
      this.boards.delete(key);
    }
    return info;
  }
  /** Whether anything was ever written on a squad's board. */
  private used(nodeId: number, info: TeamInfo): boolean {
    const b = this.get(nodeId, info.id);
    return !!(b.tasks.length || b.messages.length || b.inbox?.length || b.summary || info.objective || info.archived);
  }
  /**
   * Drops the board files of a node that is no longer on the map, once its squads are gone and only an unused first
   * squad is left: nothing in the profile then keeps the node's old id. Returns whether the files were removed.
   */
  forgetNode(nodeId: number): boolean {
    const list = this.teams(nodeId);
    if (list.length !== 1 || this.used(nodeId, list[0]) || this.get(nodeId, BRAIN_TEAM).messages.length || this.get(nodeId, BRAIN_TEAM).proposals?.length) return false;
    for (const key of [this.key(nodeId, DEFAULT_TEAM), this.key(nodeId, BRAIN_TEAM)]) { rmSync(join(this.dir, `${key}.json`), { force: true }); this.boards.delete(key); }
    return true;
  }
  /** Every node with a board file in this profile, for the list of saved squads. Other files of the folder are skipped. */
  nodeIds(): number[] {
    let names: string[] = [];
    try { names = readdirSync(this.dir); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const ids = new Set<number>();
    for (const name of names) { const m = /^([1-9]\d*)(?:-(?:[1-9]\d{0,3}|brain))?\.json$/.exec(name); if (m) ids.add(Number(m[1])); }
    return [...ids].sort((a, b) => a - b);
  }
  /** The squad of a session: the Main Brain has its own board; sessions from before squads belong to the first squad. */
  teamOf(nodeId: number, session: Pick<TerminalInfo, 'id' | 'role'>): string {
    if (session.role === 'brain') return BRAIN_TEAM;
    return this.get(nodeId).members?.[session.id] ?? DEFAULT_TEAM;
  }
  bindTeam(nodeId: number, sessionId: string, team: string): void {
    if (team === BRAIN_TEAM) return;
    const node = structuredClone(this.get(nodeId));
    node.members = Object.fromEntries(Object.entries({ ...node.members, [sessionId]: team }).slice(-KEEP_CODES));
    this.save(nodeId, node);
  }
  /** Whether a folder is a squad's own worktree: closing one of its sessions must not remove it under the others. */
  isTeamWorktree(nodeId: number, cwd: string): boolean {
    return this.teams(nodeId).some(t => t.worktree && (cwd === t.worktree.path || cwd.startsWith(t.worktree.path + '/')));
  }

  update(nodeId: number, body: { summary?: unknown; autoSpawn?: unknown; maxAgents?: unknown; worktrees?: unknown; delivery?: unknown; memory?: unknown; columns?: unknown }, team = DEFAULT_TEAM): TeamBoard {
    const b = structuredClone(this.get(nodeId, team));
    if (body.summary !== undefined) b.summary = boundedText(body.summary, 4000);
    if (body.autoSpawn !== undefined) {
      if (typeof body.autoSpawn !== 'boolean') throw new TeamError(400, 'autoSpawn non valido');
      b.policy.autoSpawn = body.autoSpawn;
    }
    if (body.worktrees !== undefined) {
      if (typeof body.worktrees !== 'boolean') throw new TeamError(400, 'worktrees non valido');
      b.policy.worktrees = body.worktrees;
    }
    if (body.delivery !== undefined) {
      if (body.delivery !== 'auto' && body.delivery !== 'manual') throw new TeamError(400, 'Consegna non valida: auto o manual');
      b.policy.delivery = body.delivery;
    }
    if (body.memory !== undefined) {
      if (!MEMORY_MODES.includes(body.memory as ClaudeMemory)) throw new TeamError(400, 'Memoria non valida: leaders, all, squad o off');
      b.policy.memory = body.memory as ClaudeMemory;
    }
    if (body.maxAgents !== undefined) {
      if (!Number.isInteger(body.maxAgents) || Number(body.maxAgents) < 1 || Number(body.maxAgents) > 8) throw new TeamError(400, 'Limite agenti: da 1 a 8');
      b.policy.maxAgents = Number(body.maxAgents);
    }
    if (body.columns !== undefined) {
      const columns = boardColumns(body.columns);
      if (columns.length) b.policy.columns = columns; else delete b.policy.columns;
      // A task left in a removed column goes back to the column of its status.
      for (const t of b.tasks) if (t.column && !columns.some(c => c.id === t.column)) delete t.column;
    }
    this.save(nodeId, b, team); return b;
  }
  saveSquad(nodeId: number, nodePath: string, name: string, sessions: TerminalInfo[], team = DEFAULT_TEAM): void {
    const members = sessions.filter(s => s.nodeId === nodeId && s.alive && s.agent !== 'shell' && s.role && s.role !== 'brain' && this.teamOf(nodeId, s) === team)
      .map(s => ({ agent: s.agent as AgentName, role: s.role!, model: s.model ?? '', effort: s.effort ?? '', ...(s.account ? { account: s.account } : {}), ...(s.name ? { name: s.name } : {}) }))
      .sort((a, b) => Number(b.role === 'orchestrator') - Number(a.role === 'orchestrator'));
    if (!members.length) return;
    const policy = { ...this.get(nodeId, team).policy };
    const b = structuredClone(this.get(nodeId));
    const squadName = team === DEFAULT_TEAM ? name : `${name} · ${this.team(nodeId, team)?.name ?? team}`;
    const same = (s: SavedSquad) => s.nodePath === nodePath && JSON.stringify(s.members) === JSON.stringify(members) && JSON.stringify(s.policy) === JSON.stringify(policy);
    if (b.savedSquads?.[0] && same(b.savedSquads[0])) return;
    b.savedSquads = [{ id: randomUUID().slice(0, 8), savedAt: Date.now(), nodePath, name: squadName, members, policy }, ...(b.savedSquads ?? []).filter(s => !same(s))].slice(0, 12);
    this.save(nodeId, b);
  }
  message(nodeId: number, from: string, to: string | null, text: unknown, team = DEFAULT_TEAM, max = 1200): TeamMessage {
    const b = structuredClone(this.get(nodeId, team));
    const m: TeamMessage = { id: (b.messages.at(-1)?.id ?? 0) + 1, from, to, text: boundedText(text, max, true), createdAt: Date.now() };
    b.messages.push(m); b.messages = b.messages.slice(-500);
    this.save(nodeId, b, team); return m;
  }
  createTask(nodeId: number, from: string, body: { title?: unknown; scope?: unknown; description?: unknown; prompt?: string; priority?: unknown; labels?: unknown; assignedTo?: string | null; routing?: TeamTask['routing'] }, team = DEFAULT_TEAM): TeamTask {
    const b = structuredClone(this.get(nodeId, team));
    if (b.tasks.filter(t => t.status !== 'done').length >= 100) throw new TeamError(409, 'Troppi incarichi aperti');
    const { clear: _clear, ...fields } = taskFields({ title: body.title ?? '', scope: body.scope, description: body.description, priority: body.priority, labels: body.labels });
    const now = Date.now();
    const task: TeamTask = { id: randomUUID().slice(0, 8), title: fields.title!, scope: fields.scope ?? [], assignedTo: body.assignedTo ?? null, status: 'pending', result: '', createdBy: from, updatedAt: now, createdAt: now,
      ...(fields.description ? { description: fields.description } : {}), ...(fields.priority ? { priority: fields.priority } : {}), ...(fields.labels ? { labels: fields.labels } : {}) };
    task.prompt = body.prompt || [task.title, task.description, ...task.scope].filter(Boolean).join('\n');
    this.taskEvent(nodeId, task, 'created', from);
    if (body.routing) task.routing = body.routing;
    b.tasks.push(task);
    b.tasks = [...b.tasks.filter(t => t.status === 'done').slice(-100), ...b.tasks.filter(t => t.status !== 'done')];
    this.save(nodeId, b, team); return task;
  }
  /** Commit the owner, checkpoint and owner's notice in one board-file rename. No PTY is started or stopped. */
  routeTask(nodeId: number, team: string, taskId: string, assignedTo: string | null, routing: NonNullable<TeamTask['routing']>, message?: string): TeamTask {
    const b = structuredClone(this.get(nodeId,team));
    const task = b.tasks.find(t=>t.id===taskId);
    if (!task || task.status==='done') throw new TeamError(409,'Incarico non disponibile');
    task.assignedTo = assignedTo; task.routing = routing; task.updatedAt = routing.at;
    task.status = routing.handoff && !routing.handoff.to ? 'blocked' : 'pending';
    if (task.status === 'blocked' && assignedTo) task.blockedOwnerCode = this.get(nodeId).codes?.ids[assignedTo];
    else delete task.blockedOwnerCode;
    this.taskEvent(nodeId, task, 'assigned', 'visual-brain');
    if (message && assignedTo) {
      b.messages.push({id:(b.messages.at(-1)?.id ?? 0)+1,from:'visual-brain',to:assignedTo,text:message,createdAt:routing.at});
      b.messages = b.messages.slice(-500);
    }
    this.save(nodeId,b,team); return task;
  }
  /** Title, description, files, priority, labels and position: the person and the orchestrator only. Status, owner and
   *  result stay with changeTask and its rules. Returns the task and whether what the assignee reads has changed. */
  editTask(nodeId: number, taskId: string, actor: string, role: AgentRole | undefined, body: Parameters<typeof taskFields>[0], team = DEFAULT_TEAM): { task: TeamTask; content: boolean } {
    if (actor !== 'user' && role !== 'orchestrator') throw new TeamError(403, 'Solo l’utente o l’orchestratore modificano un incarico');
    const b = structuredClone(this.get(nodeId, team));
    const task = b.tasks.find(t => t.id === taskId);
    if (!task) throw new TeamError(404, 'Incarico non trovato');
    const { clear = [], ...fields } = taskFields(body);
    const prior = JSON.stringify(task);
    const content = (fields.title !== undefined && fields.title !== task.title) || (fields.description ?? (clear.includes('description') ? '' : task.description ?? '')) !== (task.description ?? '')
      || (fields.scope !== undefined && fields.scope.join('\n') !== task.scope.join('\n'));
    Object.assign(task, fields);
    for (const key of clear) delete task[key];
    if (JSON.stringify(task) === prior) return { task, content: false };
    // Moving a card is not news for the agent; a new title or description is.
    if (content || fields.priority !== undefined || fields.labels !== undefined || clear.some(k => k !== 'column')) {
      task.updatedAt = Date.now();
      this.taskEvent(nodeId, task, 'edited', actor);
    }
    this.save(nodeId, b, team);
    return { task, content };
  }
  /** Removes a task from the board (the person only, checked by the route). Returns what it was. */
  deleteTask(nodeId: number, taskId: string, team = DEFAULT_TEAM): TeamTask {
    const b = structuredClone(this.get(nodeId, team));
    const task = b.tasks.find(t => t.id === taskId);
    if (!task) throw new TeamError(404, 'Incarico non trovato');
    b.tasks = b.tasks.filter(t => t.id !== taskId);
    if (b.inbox) b.inbox = b.inbox.filter(i => i.taskId !== taskId || i.column === 'forwarded' || i.column === 'archived');
    this.save(nodeId, b, team);
    return task;
  }
  changeTask(nodeId: number, taskId: string, actor: string, role: AgentRole | undefined, body: { status?: unknown; result?: unknown; assignedTo?: string | null; held?: boolean }, team = DEFAULT_TEAM): TeamTask {
    const b = structuredClone(this.get(nodeId, team));
    const task = b.tasks.find(t => t.id === taskId);
    if (!task) throw new TeamError(404, 'Incarico non trovato');
    const prior = { ...task };
    const manages = actor === 'user' || role === 'orchestrator';
    if (!manages && task.assignedTo !== null && task.assignedTo !== actor) throw new TeamError(409, 'Incarico già assegnato a un altro agente');
    if (!manages && task.status === 'done' && !(body.status === 'done' && task.assignedTo === actor && (body.result === undefined || boundedText(body.result, 2000) === task.result)))
      throw new TeamError(409, 'Incarico già completato');
    if (body.assignedTo !== undefined) {
      if (!manages) throw new TeamError(403, 'Solo l’orchestratore può riassegnare');
      task.assignedTo = body.assignedTo;
      if (task.assignedTo !== prior.assignedTo && (task.status === 'working' || task.status === 'blocked')) task.status = 'pending';
    }
    if (body.status !== undefined) {
      if (!['pending', 'working', 'done', 'blocked'].includes(String(body.status))) throw new TeamError(400, 'Stato non valido');
      if (!manages && body.status === 'pending') throw new TeamError(403, 'Solo l’orchestratore può riaprire');
      task.status = body.status as TeamTask['status'];
      if (task.assignedTo === null && (!manages || (body.status === 'working' && actor !== 'user'))) task.assignedTo = actor;
      // A manager may unblock/assign on another member's behalf. The new owner still has to claim; only the person may
      // start an assigned task for its owner (moving the card to «In corso»): the owner is told to begin.
      if (task.status === 'working' && task.assignedTo !== actor && !(actor === 'user' && task.assignedTo && prior.assignedTo === task.assignedTo)
        && (prior.status !== 'working' || prior.assignedTo !== task.assignedTo)) task.status = 'pending';
    }
    if (body.result !== undefined) task.result = boundedText(body.result, 2000);
    if (body.held !== undefined) { if (body.held) task.held = true; else delete task.held; }
    else if (b.policy.delivery !== 'manual' && task.result !== prior.result) delete task.held;
    if (task.status === prior.status && task.result === prior.result && task.assignedTo === prior.assignedTo && task.held === prior.held) return task;
    if (task.status === 'blocked' && task.assignedTo) {
      task.blockedOwnerCode = this.get(nodeId).codes?.ids[task.assignedTo];
    } else delete task.blockedOwnerCode;
    // An agent changing the status takes the card out of the person's column; the person's own moves set it (editTask).
    if (actor !== 'user' && task.status !== prior.status) delete task.column;
    task.updatedAt = Date.now();
    this.taskEvent(nodeId, task, prior.assignedTo === task.assignedTo ? 'updated' : 'assigned', actor, task.result !== prior.result ? task.result : undefined);
    this.save(nodeId, b, team); return task;
  }
  release(nodeId: number, sessionId: string, team?: string): void {
    for (const id of team ? [team] : this.teams(nodeId).map(t => t.id)) {
      const b = structuredClone(this.get(nodeId, id));
      let changed = false;
      for (const t of b.tasks) if (t.assignedTo === sessionId && t.status !== 'done' && t.status !== 'blocked') {
        if (t.routing) {
          t.status = 'blocked'; t.routing.reason = 'Proprietario terminato: serve un checkpoint verificato'; t.updatedAt = Date.now(); changed = true;
          t.blockedOwnerCode = this.get(nodeId).codes?.ids[sessionId];
        } else {
          t.assignedTo = null; t.status = 'pending'; t.updatedAt = Date.now(); changed = true;
        }
        this.taskEvent(nodeId, t, 'released', sessionId);
      }
      if (changed) this.save(nodeId, b, id);
    }
  }

  /** Puts a report on the sorting board instead of delivering it: the person classifies it and decides whether to forward it. */
  hold(nodeId: number, team: string, item: { kind: InboxKind; from: string; text: string; taskId?: string; taskTitle?: string }): InboxItem {
    const b = structuredClone(this.get(nodeId, team));
    const inbox = b.inbox ?? [];
    const now = Date.now();
    const held: InboxItem = { id: (inbox.at(-1)?.id ?? 0) + 1, column: 'new', createdAt: now, updatedAt: now, ...item, text: item.text.slice(0, 2000) };
    // Old forwarded or archived items go first when the board is full; what still waits for the person is never dropped.
    const done = (i: InboxItem) => i.column === 'forwarded' || i.column === 'archived';
    let list = [...inbox, held];
    while (list.length > KEEP_INBOX && list.some(done)) list.splice(list.findIndex(done), 1);
    b.inbox = list;
    this.save(nodeId, b, team); return held;
  }
  changeInbox(nodeId: number, team: string, id: number, body: { column?: unknown; kind?: unknown; note?: unknown }): InboxItem {
    const b = structuredClone(this.get(nodeId, team));
    const item = b.inbox?.find(i => i.id === id);
    if (!item) throw new TeamError(404, 'Elemento non trovato');
    if (body.column !== undefined) {
      if (!INBOX_COLUMNS.includes(body.column as InboxColumn) || body.column === 'forwarded') throw new TeamError(400, 'Colonna non valida');
      item.column = body.column as InboxColumn;
    }
    if (body.kind !== undefined) {
      if (!INBOX_KINDS.includes(body.kind as InboxKind)) throw new TeamError(400, 'Categoria non valida');
      item.kind = body.kind as InboxKind;
    }
    if (body.note !== undefined) { const note = boundedText(body.note, 1000); if (note) item.note = note; else delete item.note; }
    item.updatedAt = Date.now(); this.save(nodeId, b, team); return item;
  }
  /**
   * The message that carries the chosen items to their recipient, and the items marked as forwarded. `release` lets the
   * squad's orchestrator see the held task results again (only when they are forwarded to it).
   */
  forward(nodeId: number, team: string, ids: unknown, to: string, note: unknown, codeOf: (id: string) => string, language: 'it' | 'en' = 'it', release = false): { text: string; items: InboxItem[] } {
    if (!Array.isArray(ids) || !ids.length || ids.length > 20 || ids.some(id => !Number.isSafeInteger(id))) throw new TeamError(400, 'Scegli da 1 a 20 elementi');
    const comment = boundedText(note, 1000);
    const b = structuredClone(this.get(nodeId, team));
    const items = (ids as number[]).map(id => b.inbox?.find(i => i.id === id));
    if (items.some(i => !i)) throw new TeamError(404, 'Elemento non trovato');
    const words = KIND_WORDS[language];
    const lines = (items as InboxItem[]).map(i => `• [${words[i.kind]} · ${codeOf(i.from)}${i.taskId ? (language === 'en' ? ` · task ${i.taskId}` : ` · incarico ${i.taskId}`) : ''}] ${i.text}${i.note ? (language === 'en' ? ` (note: ${i.note})` : ` (nota: ${i.note})`) : ''}`);
    const head = language === 'en' ? 'Forwarded by the user from the sorting board:' : 'Inoltrato dall’utente dalla bacheca di smistamento:';
    const tail = comment ? (language === 'en' ? `\nUser note: ${comment}` : `\nNota dell’utente: ${comment}`) : '';
    let text = [head, ...lines].join('\n');
    if (text.length + tail.length > 4000) text = text.slice(0, 3990 - tail.length) + '…';
    const now = Date.now();
    for (const i of items as InboxItem[]) { i.column = 'forwarded'; i.forwardedTo = to; i.forwardedAt = now; i.updatedAt = now; }
    if (release) for (const i of items as InboxItem[]) {
      const task = i.taskId ? b.tasks.find(t => t.id === i.taskId) : undefined;
      // Forwarding an older report does not release a newer revision. False retains the manual provenance.
      const latest = task && b.inbox?.findLast(entry => entry.taskId === task.id);
      if (task && latest?.id === i.id && (task.result || task.title) === i.text) task.held = false;
    }
    this.save(nodeId, b, team);
    return { text: text + tail, items: items as InboxItem[] };
  }

  /** A squad the Main Brain asks the person to start. Validated here for shape; models and limits are checked at launch. */
  propose(nodeId: number, from: string, body: { name?: unknown; objective?: unknown; members?: unknown }): SwarmProposal {
    const b = structuredClone(this.get(nodeId, BRAIN_TEAM));
    const proposals = b.proposals ?? [];
    if (proposals.filter(p => p.status === 'pending').length >= 10) throw new TeamError(409, 'Troppe proposte in attesa: aspetta che l’utente le avvii o le scarti');
    const members = body.members;
    if (!Array.isArray(members) || members.length < 1 || members.length > 8) throw new TeamError(400, 'members: da 1 a 8 agenti');
    const clean = members.map(m => {
      if (!m || typeof m !== 'object' || !['claude', 'codex', 'hermes', 'agy'].includes(String(m.agent))) throw new TeamError(400, 'Agente non valido: claude, codex, hermes o agy');
      const role = m.role ?? 'operator';
      if (!['orchestrator', 'operator', 'reviewer'].includes(role)) throw new TeamError(400, 'Ruolo non valido: orchestrator, operator o reviewer');
      return { agent: m.agent as AgentName, role: role as AgentRole, ...(boundedText(m.model, 160) ? { model: boundedText(m.model, 160) } : {}), ...(boundedText(m.effort, 20) ? { effort: boundedText(m.effort, 20) } : {}) };
    });
    if (clean.filter(m => m.role === 'orchestrator').length > 1) throw new TeamError(400, 'Un solo orchestratore per squadra');
    if (!clean.some(m => m.role === 'orchestrator')) clean[0].role = 'orchestrator';
    const proposal: SwarmProposal = { id: randomUUID().slice(0, 8), name: boundedText(body.name, 40, true), objective: boundedText(body.objective, 4000, true), members: clean, createdBy: from, createdAt: Date.now(), status: 'pending' };
    b.proposals = [...proposals.filter(p => p.status === 'pending'), ...proposals.filter(p => p.status !== 'pending').slice(-20), proposal];
    this.save(nodeId, b, BRAIN_TEAM); return proposal;
  }
  proposal(nodeId: number, id: string): SwarmProposal | undefined { return this.get(nodeId, BRAIN_TEAM).proposals?.find(p => p.id === id); }
  settleProposal(nodeId: number, id: string, status: 'launched' | 'discarded', teamId?: string): SwarmProposal {
    const b = structuredClone(this.get(nodeId, BRAIN_TEAM));
    const proposal = b.proposals?.find(p => p.id === id);
    if (!proposal) throw new TeamError(404, 'Proposta non trovata');
    if (proposal.status !== 'pending') throw new TeamError(409, 'Proposta già gestita');
    proposal.status = status; if (teamId) proposal.teamId = teamId;
    this.save(nodeId, b, BRAIN_TEAM); return proposal;
  }

  /** Each squad of the node with its counts: what the board, the map and the Main Brain show. */
  summaries(nodeId: number, sessions: TerminalInfo[], brain?: { id: string; allHandoffs: boolean }): TeamSummary[] {
    return this.teams(nodeId).map(team => {
      const board = this.get(nodeId, team.id);
      const own = sessions.filter(s => s.nodeId === nodeId && s.role && s.role !== 'brain' && this.teamOf(nodeId, s) === team.id);
      const tasks = { pending: 0, working: 0, done: 0, blocked: 0 };
      for (const t of board.tasks) tasks[t.status]++;
      const orchestrator = own.find(s => s.alive && s.role === 'orchestrator');
      const summary: TeamSummary = {
        ...team, summary: board.summary, delivery: board.policy.delivery ?? 'auto', maxAgents: board.policy.maxAgents, sessions: own.length, alive: own.filter(s => s.alive).length,
        orchestrator: orchestrator ? orchestrator.code ?? orchestrator.id : null, tasks,
        inbox: (board.inbox ?? []).filter(i => i.column === 'new' || i.column === 'ready').length,
      };
      if (brain && !team.archived) {
        const reports = board.tasks.filter(t => t.result || t.status === 'blocked' || t.status === 'done')
          .sort((a, b) => b.updatedAt - a.updatedAt);
        summary.handoffsTotal = reports.length;
        const codes = this.get(nodeId).codes?.ids ?? {};
        summary.handoffs = (brain.allHandoffs ? reports : reports.slice(0, 10)).map(task => {
          const owner = own.find(s => s.id === task.assignedTo);
          const receipt = board.inbox?.findLast(i => i.taskId === task.id);
          const sameReport = receipt?.text === (task.result || task.title);
          const manual = task.held !== undefined || board.policy.delivery === 'manual' || sameReport;
          const withheld = manual && !(sameReport && receipt?.forwardedTo === brain.id);
          const result = withheld ? null : task.result || null;
          const sha = result?.match(/\b(?:commit|sha(?:-?1|-?256)?)(?:\s*[:=]\s*|\s+)[`(]?([a-f\d]{64}|[a-f\d]{7,40})\b/i)?.[1] ?? null;
          const reported = result?.match(/\b(?:branch|ramo)(?:\s*[:=]\s*`?|\s+`)([\w./-]+)/i)?.[1]?.replace(/\.+$/, '');
          const terminalState = task.status === 'done' || task.status === 'blocked';
          const contextual = !manual && terminalState ? owner?.branch ?? team.worktree?.branch : undefined;
          const branch = result ? reported ?? contextual ?? null : null;
          return { taskId: task.id, title: task.title, assignedTo: task.assignedTo ? codes[task.assignedTo] ?? task.assignedTo : null,
            status: task.status, updatedAt: task.updatedAt, withheld, result: result?.slice(0, 350) ?? null, branch, sha,
            branchSource: !branch ? null : reported ? 'report' : owner?.branch ? 'session' : 'team' };
        });
      }
      return summary;
    });
  }

  /** The next code of a role in the node (ORC1, OP3, REV1). A launch that fails leaves a gap: numbers are never reused. */
  reserveCode(nodeId: number, role: AgentRole): string {
    const b = structuredClone(this.get(nodeId));
    const codes = b.codes ??= { next: {}, ids: {} };
    codes.next[role] = (codes.next[role] ?? 0) + 1;
    this.save(nodeId, b);
    return CODE_PREFIX[role] + codes.next[role];
  }
  bindCode(nodeId: number, sessionId: string, code: string): void {
    const b = structuredClone(this.get(nodeId));
    const codes = b.codes ??= { next: {}, ids: {} };
    codes.ids[sessionId] = code;
    codes.ids = Object.fromEntries(Object.entries(codes.ids).slice(-KEEP_CODES));
    this.save(nodeId, b);
  }
  /** The session id behind an id or a code (any case) among the given sessions of the node. */
  resolve(nodeId: number, sessions: TerminalInfo[], value: string): TerminalInfo | undefined {
    const ids = this.get(nodeId).codes?.ids ?? {};
    return sessions.find(s => s.id === value) ?? sessions.find(s => ids[s.id]?.toUpperCase() === value.toUpperCase());
  }
  /** Sessions with their code and squad. Live team sessions started before codes existed get one now, oldest first. */
  withCodes(sessions: TerminalInfo[]): TerminalInfo[] {
    const codeOf = (s: TerminalInfo) => s.role && s.nodeId != null ? this.get(s.nodeId).codes?.ids[s.id] : undefined;
    for (const s of sessions.filter(s => s.alive && s.role && s.nodeId != null && !codeOf(s)).sort((a, b) => a.createdAt - b.createdAt)) {
      this.bindCode(s.nodeId!, s.id, this.reserveCode(s.nodeId!, s.role!));
    }
    return sessions.map(s => {
      if (!s.role || s.nodeId == null) return s;
      const code = codeOf(s), teamId = this.teamOf(s.nodeId, s);
      return { ...s, ...(code ? { code } : {}), teamId };
    });
  }
  recover(nodeId: number, sessions: TerminalInfo[]): void {
    for (const team of this.teams(nodeId)) {
      const dead = new Set(this.get(nodeId, team.id).tasks.filter(t => t.status !== 'done' && t.status !== 'blocked' && t.assignedTo && !sessions.some(s => s.id === t.assignedTo && s.alive)).map(t => t.assignedTo!));
      for (const id of dead) this.release(nodeId, id, team.id);
    }
  }
}

/** Role-specific startup card. The full HTTP reference ships beside the server in development and in packaged runtimes. */
export function teamInstructions(base: string, id: string, _token: string, role: AgentRole, task?: string, language: 'it' | 'en' = 'it', persistentTerminals = false, localTools = false, code?: string, squad?: string): string {
  const en = language === 'en';
  const words = (it: string, english: string) => en ? english : it;
  const lines = [
    words('ruolo ', 'role ') + role + (code ? words(', codice ', ', code ') + code : '') + words(', sessione ', ', session ') + id,
  ];
  if (role === 'brain') {
    lines[0] = words('Main Brain del nodo: ', 'Main Brain of the node: ') + lines[0];
    lines.push(words(
      'Coordina gli orchestratori del nodo. Leggi obiettivi e squadre, affida il lavoro agli orchestratori, aggiorna il riepilogo con decisioni e prossimi passi. Per un obiettivo distinto proponi una squadra (un orchestratore, massimo 8 agenti): la avvia l’utente. Non modificare file né assegnare incarichi agli operatori.',
      'Coordinate the node’s orchestrators. Read squad objectives, give work to orchestrators and record decisions and next steps in the summary. For a distinct objective propose a squad (one orchestrator, up to 8 agents); the user starts it. Do not edit files or assign tasks to operators.'));
    lines.push(words('Prima di affidare lavoro, controlla teamList[].handoffs; per i riferimenti più vecchi aggiungi &handoffs=all al GET autenticato.', 'Before assigning work to an orchestrator, check teamList[].handoffs; append &handoffs=all to your authenticated GET for older references.'));
  } else if (role === 'orchestrator') {
    if (squad) lines.push(words('Guidi la squadra ', 'You lead squad ') + squad + '.');
    lines.push(words(
      'Leggi l’obiettivo e assegna agli operatori della tua squadra incarichi indipendenti con scope e risultato atteso. Controlla le consegne, sblocca o riassegna, distribuisci il lavoro rimasto. Riusa le sessioni; spawn solo se autoSpawn e limite lo consentono. Aggiorna il riepilogo; riferisci tappe, blocchi e fine al Main Brain indicato nella bacheca.',
      'Read the objective and assign independent tasks to your squad’s operators with scope and expected result. Verify handoffs, unblock or reassign, then distribute remaining work. Reuse sessions; spawn only within autoSpawn and capacity limits. Update the summary and report milestones, blocks and completion to the Main Brain listed on the board.'));
  } else {
    lines.push(words(
      'Rispondi al tuo orchestratore. Rivendica l’incarico (working) prima di modificare file; resta nel suo scope. Se bloccato, indica cosa manca e chi può sbloccare. Alla consegna indica verifiche, percorsi, residuo e responsabile. Per un commit indica «ramo: …» e «SHA: …». Poi controlla la bacheca: rivendica un incarico libero adatto o segna idle. Non avviare altri agenti.',
      'Report to your orchestrator. Claim the task (working) before editing; stay within scope. If blocked, say what is missing and who can unblock it. At handoff give checks, paths, remaining work and its owner. For a commit include “branch: …” and “SHA: …”. Then check the board: claim suitable pending work or mark idle. Do not spawn agents.'));
    if (role === 'reviewer') lines.push(words('Revisione in sola lettura salvo incarico esplicito di modifica.', 'Review read-only unless explicitly assigned an edit.'));
  }
  if (task) lines.push(words('Obiettivo: ', 'Objective: ') + task);
  else lines.push(words('Nessun incarico iniziale: leggi la bacheca e attendi in idle se libera.', 'No initial task: read the board and mark idle if there is no work.'));
  if (localTools) lines.push(words('Prima azione: visual_brain.team_request {operation:"read"}. Usa lo schema dello strumento per le operazioni successive.', 'First action: visual_brain.team_request {operation:"read"}. Use its tool schema for subsequent operations.'));
  lines.push(`${localTools ? 'HTTP' : words('Prima azione', 'First action')}: GET ${base}?session=${id} · Authorization: Bearer $VB_TEAM_TOKEN · JSON from="${id}".`);
  if (!localTools) {
    const routes = role === 'brain' ? 'POST /proposals; PATCH / {summary}'
      : role === 'orchestrator' ? 'POST /tasks {title,scope,assignedTo,description?,priority?,labels?}; PATCH /tasks/:id {status,result} or {title,description,scope,priority,labels}; PATCH / {summary}; POST /spawn'
      : 'PATCH /tasks/:id {status:"working"|"blocked"|"done",result?}';
    lines.push(`${base} → POST /messages {to,text}; POST /state {state}; ${routes}.`);
  }
  if (code) lines.push(words('L’utente vede solo i codici: usali per nominare le sessioni.', 'The user sees only the codes: use them to name sessions.'));
  lines.push(words(
    'Segna working durante il lavoro, blocked se serve intervento, idle in attesa degli avvisi. Niente polling. Con held attendi l’inoltro dell’utente, senza ripetere il messaggio. Fuori squadra scrivi solo ai peers autorizzati. La bacheca contiene lo stato: non copiarlo nella memoria automatica, in CLAUDE.md o AGENTS.md.',
    'Mark working during work, blocked when intervention is needed and idle to wait for notices. Do not poll. If held, the user forwards it; do not resend. Outside the squad use only authorized peers. Keep board state out of auto memory, CLAUDE.md and AGENTS.md.'));
  lines.push(words('HTTP bloccato dalla sandbox: chiedi accesso mirato allo stesso endpoint, mantenendo le protezioni globali.', 'If the sandbox blocks HTTP, request access to this endpoint and retain global protections.'));
  lines.push(persistentTerminals ? words('App chiusa: bacheca e processi persistono. Riprova alla riapertura con la stessa sessione.', 'When the app closes, board and processes persist. Retry after reopening with the same session.') : words('Alla chiusura la bacheca persiste, i processi terminano.', 'On app quit the board persists and processes end.'));
  if (!localTools) lines.push(words('Dettagli HTTP: ', 'HTTP reference: ') + join(import.meta.dirname, '../../docs/API.md'));
  if (en) lines.push('Respond in English unless instructed otherwise.');
  return lines.join('\n');
}

export function brainInstructions(base: string, id: string, token: string, task?: string, language: 'it' | 'en' = 'it', persistentTerminals = false, localTools = false, code?: string): string {
  return teamInstructions(base, id, token, 'brain', task, language, persistentTerminals, localTools, code);
}
