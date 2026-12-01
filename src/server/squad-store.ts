// The squads a profile keeps, across every node, and removing one for good (Impostazioni → Memoria, Lavoro → ···).
// Archiving only hides a squad: its board, its register and its memory stay and nothing ever cleared them.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ApiCtx } from './api.ts';
import { forgetSquadMemory } from './agent-memory.ts';
import { forgetModelChange } from './model-switch.ts';
import { forgetSessionModel } from './session-model.ts';
import { cancelRoleChange } from './sessions.ts';
import { BRAIN_TEAM, DEFAULT_TEAM, TeamError } from './team.ts';
import { forgetRecords } from './work-records.ts';
import { removeWorktree } from './worktrees.ts';
import type { SavedNode, SavedTeam, TerminalInfo } from '../shared/types.ts';

/** The sessions filed under a squad of a node, running or ended. */
const sessionsOf = (ctx: ApiCtx, nodeId: number, team: string): TerminalInfo[] =>
  ctx.terms.list().filter(s => s.nodeId === nodeId && s.agent !== 'shell' && s.role && s.role !== 'brain' && ctx.teams.teamOf(nodeId, s) === team);

/**
 * Every node with squads in the profile, the nodes still in the index first. A first squad nobody ever used (no task,
 * message, objective or session) is not listed: there is nothing of it to delete.
 */
export function savedSquads(ctx: ApiCtx): SavedNode[] {
  const out: SavedNode[] = [];
  for (const nodeId of ctx.teams.nodeIds()) {
    const node = ctx.cache.nodes.get(nodeId);
    const teams: SavedTeam[] = [];
    for (const info of ctx.teams.teams(nodeId)) {
      const board = ctx.teams.get(nodeId, info.id), own = sessionsOf(ctx, nodeId, info.id);
      const used = board.tasks.length || board.messages.length || board.inbox?.length || board.summary || info.objective || info.archived || own.length;
      if (info.id === DEFAULT_TEAM && !used) continue;
      teams.push({
        id: info.id, name: info.name, color: info.color, archived: !!info.archived, ...(info.objective ? { objective: info.objective } : {}),
        sessions: own.length, alive: own.filter(s => s.alive).length,
        tasks: board.tasks.length, open: board.tasks.filter(t => t.status !== 'done').length, messages: board.messages.length,
        updatedAt: Math.max(info.createdAt, ...board.tasks.map(t => t.updatedAt), ...board.messages.map(m => m.createdAt)),
        memory: existsSync(join(ctx.cfg.dataDir, 'memory', `node-${nodeId}`, `team-${info.id}`)),
        ...(info.worktree ? { branch: info.worktree.branch } : {}),
      });
    }
    if (teams.length) out.push({ nodeId, name: node?.name ?? `#${nodeId}`, path: node?.path ?? null, teams });
  }
  return out.sort((a, b) => Number(!a.path) - Number(!b.path) || a.name.localeCompare(b.name));
}

/**
 * Deletes a squad: its board, its ended sessions, its register, its own memory and its worktree. Refused while one of
 * its sessions runs, and while its worktree holds changes Git would lose (the branch always stays). The first squad of
 * a node comes back as an empty board. Returns the squad's name and how many ended sessions went with it.
 */
export async function deleteSquad(ctx: ApiCtx, nodeId: number, team: string): Promise<{ deleted: string; name: string; sessions: number }> {
  const info = team === BRAIN_TEAM ? undefined : ctx.teams.team(nodeId, team);
  if (!info) throw new TeamError(404, 'Squadra non trovata');
  const own = sessionsOf(ctx, nodeId, team);
  if (own.some(s => s.alive)) throw new TeamError(409, 'Chiudi prima le sessioni della squadra');
  if (info.worktree && existsSync(info.worktree.path) && !(await removeWorktree(ctx.cfg.dataDir, info.worktree.path)))
    throw new TeamError(409, `La copia di lavoro della squadra ha modifiche non salvate: ${info.worktree.path}. Salvale o scartale, poi elimina la squadra.`);
  for (const s of own) {
    ctx.terms.kill(s.id);
    forgetModelChange(s.id); forgetSessionModel(s.id); cancelRoleChange(s.id);
    // An ended operator's own worktree goes only when Git can remove it without losing anything.
    if (s.cwd) void removeWorktree(ctx.cfg.dataDir, s.cwd);
  }
  const gone = new Set(own.map(s => s.id));
  for (const link of ctx.teams.getLinks()) if ((link.srcSessionId && gone.has(link.srcSessionId)) || (link.dstSessionId && gone.has(link.dstSessionId))) ctx.teams.unlink(link.id);
  ctx.teams.deleteTeam(nodeId, team);
  forgetSquadMemory(ctx.cfg.dataDir, nodeId, team);
  forgetRecords(ctx.cfg.dataDir, nodeId, team);
  // The last squad of a folder that left the map: its node keeps nothing more in the profile.
  if (!ctx.cache.nodes.has(nodeId) && !ctx.terms.list().some(s => s.nodeId === nodeId)) ctx.teams.forgetNode(nodeId);
  return { deleted: team, name: info.name, sessions: own.length };
}
