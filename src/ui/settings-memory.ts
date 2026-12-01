// Impostazioni → Memoria: what stays between one session and the next, and the way to clear it.
// - Squadre: every squad the profile still keeps, node by node, archived ones included. «Elimina» removes its board,
//   register, ended sessions and own memory; «Archivia» in Lavoro only hides it.
// - Memoria degli agenti: the folders where Claude Code and Codex write what they remember, one per project and
//   account, with what each session reads when it starts. A file can be read and removed, a whole memory emptied.
// Everything here is read when the section opens and after each change; nothing is polled.
import { api } from './api.ts';
import { accountNames, mainAccountName } from './account-names.ts';
import { askConfirm, askDeleteSquad } from './confirm.ts';
import { t as tr } from './i18n.ts';
import { fill } from './work-tasks.ts';
import type { MemoryStore, SavedNode, SavedTeam } from '../shared/types.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** What Claude Code reads of MEMORY.md when a session starts (src/server/agent-memory.ts). */
const STARTUP_LINES = 200, STARTUP_BYTES = 25_000;
/** A memory nobody wrote to for this long is shown as old. */
const OLD_DAYS = 60;

/** 1,2 KB · 340 KB · 2,1 MB, with the decimal mark of the language. Pure. */
export function sizeLabel(bytes: number, locale = tr('it-IT')): string {
  if (bytes < 1000) return `${bytes} B`;
  const [value, unit] = bytes < 1_000_000 ? [bytes / 1000, 'KB'] : [bytes / 1_000_000, 'MB'];
  return `${value.toLocaleString(locale, { maximumFractionDigits: value < 10 ? 1 : 0 })} ${unit}`;
}

/** The day, with the year only when it is not this one. */
export function dayLabel(at: number, now = Date.now(), locale = tr('it-IT')): string {
  if (!at) return '';
  const d = new Date(at);
  return d.toLocaleDateString(locale, { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) });
}

const home = (path: string) => path.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');

/** One line on what a squad still holds. Pure. */
export function teamFacts(t: Pick<SavedTeam, 'alive' | 'sessions' | 'tasks' | 'open' | 'messages' | 'updatedAt' | 'memory'>, now = Date.now()): string {
  const ended = t.sessions - t.alive;
  const tasks = !t.tasks ? tr('nessun incarico')
    : t.tasks === 1 ? (t.open ? tr('1 incarico aperto') : tr('1 incarico chiuso'))
    : !t.open ? fill(tr('{n} incarichi, tutti chiusi'), { n: t.tasks })
    : fill(t.open === 1 ? tr('1 aperto su {n} incarichi') : tr('{o} aperti su {n} incarichi'), { o: t.open, n: t.tasks });
  const parts = [
    t.alive ? (t.alive === 1 ? tr('1 sessione attiva') : fill(tr('{n} sessioni attive'), { n: t.alive })) : tr('ferma'),
    tasks,
    t.messages ? (t.messages === 1 ? tr('1 messaggio') : fill(tr('{n} messaggi'), { n: t.messages })) : '',
    ended > 0 ? (ended === 1 ? tr('1 sessione terminata') : fill(tr('{n} sessioni terminate'), { n: ended })) : '',
    t.memory ? tr('memoria separata') : '',
    t.updatedAt ? fill(tr('ultima attività {d}'), { d: dayLabel(t.updatedAt, now) }) : '',
  ];
  return parts.filter(Boolean).join(' · ');
}

/** The name of a memory: the folder it belongs to, the squad, or Codex. Pure. */
export function storeTitle(s: MemoryStore, nodes: SavedNode[]): string {
  if (s.kind === 'codex') return tr('Memorie di Codex');
  if (s.kind === 'squad') {
    const node = nodes.find(n => n.nodeId === s.nodeId), team = node?.teams.find(t => t.id === s.team);
    return fill(tr('Squadra {t} · {n}'), { t: team?.name ?? s.team ?? '', n: node?.name ?? `#${s.nodeId}` });
  }
  return s.project ? home(s.project) : s.folder ?? s.dir;
}

/** What is wrong or worth knowing about a memory, as short flags: a folder that is gone, an index too long, old. Pure. */
export function storeFlags(s: MemoryStore, nodes: SavedNode[], now = Date.now()): Array<{ text: string; hint: string }> {
  const flags: Array<{ text: string; hint: string }> = [];
  if (s.kind === 'project' && s.project === null) flags.push({ text: tr('cartella non trovata'), hint: tr('La cartella di questo progetto non esiste più, o è stata spostata: nessuna sessione nuova legge questa memoria.') });
  if (s.kind === 'squad' && !nodes.find(n => n.nodeId === s.nodeId)?.teams.some(t => t.id === s.team)) flags.push({ text: tr('squadra eliminata'), hint: tr('La squadra non c’è più: nessuna sessione legge questa memoria.') });
  if (s.startup && (s.startup.lines > STARTUP_LINES || s.startup.bytes > STARTUP_BYTES)) flags.push({ text: tr('indice troppo lungo'), hint: tr('Claude legge solo le prime 200 righe (o 25 KB) di MEMORY.md: il resto non arriva alle sessioni.') });
  if (s.modified && now - s.modified > OLD_DAYS * 86_400_000) flags.push({ text: tr('ferma da tempo'), hint: fill(tr('Nessun file modificato da più di {n} giorni.'), { n: OLD_DAYS }) });
  return flags;
}

/** Who it belongs to, how big it is and what every new session reads of it. Pure. */
export function storeFacts(s: MemoryStore, now = Date.now()): string {
  const account = s.account ? accountNames().accounts.find(a => a.id === s.account)?.label ?? s.account : mainAccountName(s.agent);
  const parts = [
    `${s.agent === 'claude' ? 'Claude' : 'Codex'} · ${account}`,
    s.files.length === 1 ? tr('1 file') : fill(tr('{n} file'), { n: s.files.length }),
    s.files.length ? sizeLabel(s.bytes) : '',
    s.modified ? fill(tr('scritta il {d}'), { d: dayLabel(s.modified, now) }) : '',
    s.startup ? (s.startup.lines === 1 ? tr('all’avvio: 1 riga') : fill(tr('all’avvio: {n} righe'), { n: s.startup.lines })) : '',
    s.pending ? fill(tr('{n} nel database di Codex'), { n: s.pending }) : '',
  ];
  return parts.filter(Boolean).join(' · ');
}

export async function memorySection(root: HTMLElement): Promise<void> {
  let nodes: SavedNode[] = [], stores: MemoryStore[] = [];
  let open: string | null = null;
  let reading: { store: string; name: string; text: string; truncated: boolean } | null = null;
  let error = '';
  const load = async () => { const [a, b] = await Promise.all([api.squads(), api.memory()]); nodes = a.nodes; stores = b.stores; };
  /** One change at a time; then everything is read again, also when it failed (the list may have changed anyway). */
  let busy = false;
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    busy = true; error = '';
    try { await work(); } catch (e) { error = e instanceof Error ? e.message : String(e); }
    try { await load(); } catch (e) { error ||= e instanceof Error ? e.message : String(e); }
    busy = false;
    if (root.isConnected) paint();
  };

  const teamRow = (node: SavedNode, t: SavedTeam) => {
    const running = t.alive > 0;
    // A squad of a folder that left the map can only be deleted: there is no board to bring it back to.
    const actions = (t.archived && node.path ? `<button type="button" class="btn small ghost" data-restore="${node.nodeId}:${esc(t.id)}">${esc(tr('Ripristina'))}</button>` : '')
      + `<button type="button" class="btn small ghost danger-text" data-delete-team="${node.nodeId}:${esc(t.id)}" ${running ? `disabled title="${esc(tr('Chiudi prima le sessioni della squadra'))}"` : ''} aria-label="${esc(fill(tr('Elimina la squadra {n}'), { n: t.name }))}">${esc(tr('Elimina'))}</button>`;
    return `<div class="cli-row"><div class="cli-summary static"><span class="dot team-swatch" data-team-color="${t.color}" aria-hidden="true"></span><span class="cli-name"><b>${esc(t.name)}${t.archived ? ` <em class="tag">${esc(tr('archiviata'))}</em>` : ''}</b><small title="${esc(t.objective ?? '')}">${esc(teamFacts(t))}</small></span></div><span class="cli-actions">${actions}</span></div>`;
  };
  const nodeBlock = (node: SavedNode) => `<div class="mem-node"><b>${esc(node.name)}</b><small>${esc(node.path ? home(node.path) : tr('cartella non più nella mappa'))}</small></div>${node.teams.map(t => teamRow(node, t)).join('')}`;

  const storeRow = (s: MemoryStore) => {
    const title = storeTitle(s, nodes), isOpen = open === s.id;
    // Under the facts, not beside the name: three of them would leave a long path no room.
    const found = storeFlags(s, nodes);
    const flags = found.length ? `<span class="mem-flags">${found.map(f => `<span class="cli-state" data-tone="warn" title="${esc(f.hint)}">${esc(f.text)}</span>`).join('')}</span>` : '';
    const files = !isOpen ? '' : `<div class="cli-open"><p class="muted mem-dir">${esc(home(s.dir))}</p>${s.files.length ? `<ul class="mem-files">${s.files.map(f => {
      const shown = reading?.store === s.id && reading.name === f.name;
      return `<li><span class="mem-file-name">${esc(f.name)}${f.name === 'MEMORY.md' && s.agent === 'claude' ? ` <em class="tag" title="${esc(tr('Letto da ogni sessione all’avvio.'))}">${esc(tr('indice'))}</em>` : ''}</span><small>${esc(sizeLabel(f.bytes))} · ${esc(dayLabel(f.modified))}</small><span class="mem-file-actions"><button type="button" class="btn small ghost" data-read="${esc(f.name)}" data-of="${esc(s.id)}" aria-expanded="${shown}" aria-label="${esc(fill(tr('Leggi {n}'), { n: f.name }))}">${esc(shown ? tr('Chiudi') : tr('Leggi'))}</button><button type="button" class="btn small ghost danger-text" data-delete-file="${esc(f.name)}" data-of="${esc(s.id)}" aria-label="${esc(fill(tr('Elimina {n}'), { n: f.name }))}">${esc(tr('Elimina'))}</button></span>${shown ? `<pre class="mem-text" tabindex="0">${esc(reading!.text)}${reading!.truncated ? `\n… ${esc(tr('(il resto del file non è mostrato)'))}` : ''}</pre>` : ''}</li>`;
    }).join('')}</ul>` : `<p class="muted">${esc(tr('Nessun file: Codex tiene queste memorie nel suo database, che Visual Brain non modifica.'))}</p>`}</div>`;
    return `<div class="cli-row"><button type="button" class="cli-summary" data-store="${esc(s.id)}" aria-expanded="${isOpen}"><span class="cli-name"><b>${esc(title)}</b><small>${esc(storeFacts(s))}</small>${flags}</span></button><span class="cli-actions">${s.files.length ? `<button type="button" class="btn small ghost danger-text" data-empty="${esc(s.id)}" aria-label="${esc(fill(tr('Svuota la memoria di {n}'), { n: title }))}">${esc(tr('Svuota'))}</button>` : ''}</span>${files}</div>`;
  };

  function paint(): void {
    // The scroll position survives the repaint: a list read to its middle must not jump back to the top.
    const scroller = root.closest<HTMLElement>('.settings-body'), top = scroller?.scrollTop ?? 0;
    const lost = stores.filter(s => storeFlags(s, nodes).some(f => f.text === tr('cartella non trovata') || f.text === tr('squadra eliminata'))).length;
    const total = stores.reduce((n, s) => n + s.bytes, 0);
    const summary = stores.length ? fill(lost ? tr('{n} memorie, {s} in tutto; {l} di cartelle o squadre che non ci sono più.') : tr('{n} memorie, {s} in tutto.'), { n: stores.length, s: sizeLabel(total), l: lost }) : '';
    root.innerHTML = `<p class="work-launch-error" role="alert">${esc(error)}</p>
      <div class="settings-subhead"><h4>${esc(tr('Squadre'))}</h4></div>
      <p class="muted">${esc(tr('Ogni squadra lascia nel profilo bacheca, messaggi, registro e sessioni terminate. «Archivia» la nasconde soltanto; «Elimina» la toglie per sempre, e libera gli agenti da ciò che non serve più.'))}</p>
      ${nodes.length ? `<div class="cli-list mem-list">${nodes.map(nodeBlock).join('')}</div>` : `<p class="muted mem-empty">${esc(tr('Nessuna squadra salvata.'))}</p>`}
      <div class="settings-subhead"><h4>${esc(tr('Memoria degli agenti'))}</h4></div>
      <p class="muted">${esc(tr('Claude Code tiene una memoria per progetto e per account: ogni sessione legge MEMORY.md all’avvio (le prime 200 righe) e gli altri file quando servono. Togli qui ciò che è superato. I file eliminati restano 30 giorni nel cestino del profilo; le sessioni già avviate tengono ciò che hanno letto.'))}</p>${summary ? `<p class="mem-total">${esc(summary)}</p>` : ''}
      ${stores.length ? `<div class="cli-list mem-list">${stores.map(storeRow).join('')}</div>` : `<p class="muted mem-empty">${esc(tr('Nessuna memoria salvata dagli agenti.'))}</p>`}`;
    if (scroller) scroller.scrollTop = top;
    bind();
  }

  function bind(): void {
    const pair = (value: string): [number, string] => { const at = value.indexOf(':'); return [Number(value.slice(0, at)), value.slice(at + 1)]; };
    root.querySelectorAll<HTMLButtonElement>('[data-store]').forEach(b => b.onclick = () => { open = open === b.dataset.store ? null : b.dataset.store!; reading = null; paint(); root.querySelector<HTMLElement>(`[data-store="${CSS.escape(b.dataset.store!)}"]`)?.focus(); });
    root.querySelectorAll<HTMLButtonElement>('[data-restore]').forEach(b => b.onclick = () => { const [node, team] = pair(b.dataset.restore!); void run(() => api.updateTeam(node, { archived: false }, team)); });
    root.querySelectorAll<HTMLButtonElement>('[data-delete-team]').forEach(b => b.onclick = async () => {
      const [node, team] = pair(b.dataset.deleteTeam!);
      const name = nodes.find(n => n.nodeId === node)?.teams.find(t => t.id === team)?.name ?? team;
      if (await askDeleteSquad(name, team === '1')) void run(() => api.deleteTeam(node, team));
    });
    root.querySelectorAll<HTMLButtonElement>('[data-read]').forEach(b => b.onclick = async () => {
      const store = b.dataset.of!, name = b.dataset.read!;
      if (reading?.store === store && reading.name === name) { reading = null; paint(); return; }
      try { reading = { store, name, ...(await api.memoryFile(store, name)) }; error = ''; }
      catch (e) { reading = null; error = e instanceof Error ? e.message : String(e); }
      if (root.isConnected) paint();
    });
    root.querySelectorAll<HTMLButtonElement>('[data-delete-file]').forEach(b => b.onclick = async () => {
      const store = stores.find(s => s.id === b.dataset.of), name = b.dataset.deleteFile!;
      if (!store) return;
      const pointer = store.agent === 'claude' && name !== 'MEMORY.md' ? ' ' + tr('La riga che lo cita in MEMORY.md viene tolta.') : '';
      if (!await askConfirm(fill(tr('Eliminare «{n}» dalla memoria?'), { n: name }), { detail: tr('Resta 30 giorni nel cestino del profilo, poi sparisce.') + pointer })) return;
      if (reading?.store === store.id && reading.name === name) reading = null;
      void run(() => api.deleteMemory(store.id, name));
    });
    root.querySelectorAll<HTMLButtonElement>('[data-empty]').forEach(b => b.onclick = async () => {
      const store = stores.find(s => s.id === b.dataset.empty);
      if (!store) return;
      const count = store.files.length === 1 ? tr('1 file') : fill(tr('{n} file'), { n: store.files.length });
      if (!await askConfirm(fill(tr('Svuotare la memoria di «{n}»?'), { n: storeTitle(store, nodes) }), { action: tr('Svuota'), detail: fill(tr('{c}: restano 30 giorni nel cestino del profilo, poi spariscono. Le sessioni già avviate tengono ciò che hanno letto.'), { c: count }) })) return;
      if (reading?.store === store.id) reading = null;
      void run(() => api.deleteMemory(store.id));
    });
  }

  root.innerHTML = `<p class="muted">${esc(tr('Leggo squadre e memorie…'))}</p>`;
  await load();
  if (root.isConnected) paint();
}
