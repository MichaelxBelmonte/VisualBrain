import type { TeamTask } from './types.ts';

/** Session ids are stable across a restart and role changes. The most recent owner comes first. */
export function taskSessionIds(task: TeamTask): Set<string> {
  const ids = new Set<string>();
  const add = (id: string | null) => { if (id && id !== 'user' && id !== 'visual-brain') ids.add(id); };
  add(task.assignedTo);
  for (const event of [...(task.history ?? [])].reverse()) { add(event.owner); add(event.actor); }
  add(task.createdBy);
  for (const id of Object.values(task.participants ?? {})) add(id);
  return ids;
}
