import { api } from './api.ts';
import { t as tr, ui } from './i18n.ts';
import { isLogPath, type RemoteFolder, type RemoteSnapshot } from '../shared/remote-folder.ts';

/** A single read at a time, only while SSH is visible. Navigating away cancels the SSH child on the server. */
export function mountRemoteView(root: HTMLElement): (show: boolean) => void {
  root.classList.add('remote-view');
  root.innerHTML = ui`<header class="remote-head">
    <strong data-address></strong><span data-status role="status"></span>
    <button class="btn small ghost" data-retry hidden>Riprova</button>
    <button class="btn small ghost" data-change hidden>Cambia cartella</button>
    <button class="btn small ghost" data-cursor hidden>Apri in Cursor</button>
  </header>
  <form class="remote-form" hidden>
    <label>Alias SSH<input name="host" required maxlength="128" spellcheck="false" autocapitalize="off"></label>
    <label>Cartella sulla VM<input name="root" required maxlength="4096" placeholder="/…" spellcheck="false" autocapitalize="off"></label>
    <button class="btn small primary">Collega</button><button type="button" class="btn small ghost" data-cancel>Annulla</button>
  </form>
  <div class="remote-layout code-view" hidden>
    <aside class="code-side"><header class="remote-path"><button class="btn small ghost" data-up aria-label="Cartella superiore">↑</button><span data-dir></span></header>
    <div class="code-explorer" aria-label="File e cartelle"></div><small data-limit></small></aside>
    <section class="code-main"><header class="remote-path"><strong data-file></strong><small data-part></small></header>
    <div class="code-scroll" tabindex="0"><pre class="code-text"></pre></div></section>
  </div>`;
  const q = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const form = q<HTMLFormElement>('form'), host = q<HTMLInputElement>('[name=host]'), path = q<HTMLInputElement>('[name=root]');
  const address = q('[data-address]'), status = q('[data-status]'), change = q<HTMLButtonElement>('[data-change]');
  const layout = q('.remote-layout'), list = q('.code-explorer'), scroll = q('.code-scroll'), preview = q('pre');
  const retry = q<HTMLButtonElement>('[data-retry]'), up = q<HTMLButtonElement>('[data-up]');
  const cursor = q<HTMLButtonElement>('[data-cursor]');
  const cancel = q<HTMLButtonElement>('[data-cancel]'), submit = q<HTMLButtonElement>('button.primary');
  let folder: RemoteFolder | null = null, loaded = false, editing = false, visible = false;
  let dir = '', file = '', revision = '', rendered = '', firstRead = true;
  let timer: number | undefined, request: AbortController | null = null, delay = 5000;

  function stop() {
    window.clearTimeout(timer); request?.abort(); request = null; submit.disabled = false;
  }
  function frame() {
    address.textContent = folder ? folder.host + ' · ' + folder.root : tr('Cartella SSH');
    cursor.hidden = change.hidden = !folder || editing;
    form.hidden = !editing; cancel.hidden = !folder;
    layout.hidden = !folder || editing;
    q('[data-dir]').textContent = dir || '/'; up.disabled = !dir;
    q('[data-file]').textContent = file || tr('Seleziona un file');
  }
  function resetFile() {
    revision = ''; firstRead = true; preview.textContent = ''; q('[data-part]').textContent = ''; scroll.scrollTop = 0;
  }
  function paint(snapshot: RemoteSnapshot) {
    const key = JSON.stringify([dir, file, snapshot.entries, snapshot.truncated]);
    if (rendered !== key) {
      rendered = key;
      const rows = document.createDocumentFragment();
      for (const entry of snapshot.entries) {
        const button = document.createElement('button'), name = document.createElement('span');
        const rel = dir ? dir + '/' + entry.name : entry.name;
        button.className = 'code-row' + (entry.directory ? ' dir' : '') + (rel === file ? ' active' : '');
        button.dataset[entry.directory ? 'directory' : 'path'] = rel;
        name.className = 'code-name'; name.textContent = entry.name + (entry.directory ? '/' : '');
        button.title = name.textContent; button.append(name);
        if (!entry.directory) {
          const time = document.createElement('time'); time.className = 'code-dir';
          time.textContent = new Date(entry.modified).toLocaleString(tr('it-IT'), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
          button.append(time);
        }
        rows.append(button);
      }
      if (!snapshot.entries.length) rows.append(tr('Cartella vuota'));
      const focused = list.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
      list.replaceChildren(rows);
      if (focused) {
        const match = [...list.querySelectorAll('button')].find(b => b.dataset.path === focused.dataset.path && b.dataset.directory === focused.dataset.directory);
        match?.focus({ preventScroll: true });
      }
      q('[data-limit]').textContent = snapshot.truncated ? tr('Elenco parziale') : '';
    }
    const next = snapshot.file;
    if (!next || (next.revision && next.revision === revision)) return;
    const bottom = firstRead || scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 24;
    revision = next.revision ?? ''; firstRead = false;
    preview.textContent = next.text ?? '';
    q('[data-part]').textContent = next.missing ? tr('File non disponibile') : next.secret ? tr('File riservato') : next.binary ? tr('File binario')
      : next.part === 'tail' ? tr('Ultimi 128 KiB') : next.part === 'head' ? tr('Primi 128 KiB') : '';
    if (bottom && isLogPath(file)) scroll.scrollTop = scroll.scrollHeight;
  }
  function configure() {
    stop(); editing = true; host.value = folder?.host ?? ''; path.value = folder?.root ?? '';
    status.textContent = ''; retry.hidden = true; frame(); host.focus();
  }
  async function refresh(connect?: RemoteFolder) {
    stop();
    if (!visible || document.hidden) return;
    const current = new AbortController(); request = current;
    retry.hidden = true;
    try {
      if (!loaded) {
        const saved = await api.remoteFolder(current.signal);
        if (current.signal.aborted) return;
        if (saved?.host !== folder?.host || saved?.root !== folder?.root) {
          dir = ''; file = ''; rendered = ''; list.replaceChildren(); resetFile();
        }
        loaded = true; folder = saved;
        if (!folder && !connect) { configure(); return; }
      }
      if (connect) {
        submit.disabled = true; status.textContent = tr('Connessione…');
        const snapshot = await api.connectRemoteFolder(connect, current.signal);
        if (current.signal.aborted) return;
        folder = connect; editing = false; dir = ''; file = ''; rendered = ''; resetFile(); frame(); paint(snapshot);
      } else {
        frame();
        if (editing || !folder) return;
        if (!rendered) status.textContent = tr('Caricamento…');
        const snapshot = await api.readRemoteFolder(folder, dir, file, revision, current.signal);
        if (current.signal.aborted) return;
        paint(snapshot);
      }
      delay = 5000;
      status.textContent = tr('Sola lettura') + ' · ' + new Date().toLocaleTimeString(tr('it-IT'));
    } catch (e) {
      if (current.signal.aborted) return;
      if (!editing) { loaded = false; delay = Math.min(delay * 2, 60_000); }
      status.textContent = tr(e instanceof Error ? e.message : String(e)); retry.hidden = editing;
    } finally {
      if (request === current) {
        request = null; submit.disabled = false;
        if (visible && !document.hidden && !editing && folder) timer = window.setTimeout(() => void refresh(), delay);
      }
    }
  }

  form.onsubmit = e => {
    e.preventDefault();
    void refresh({ host: host.value.trim(), root: path.value.trim().replace(/\/+$/g, '') || (path.value.trim().startsWith('/') ? '/' : '') });
  };
  cursor.onclick = async () => {
    if (!folder) return;
    cursor.disabled = true;
    try { await api.openRemoteCursor(folder); }
    catch (e) { status.textContent = tr(e instanceof Error ? e.message : String(e)); }
    finally { cursor.disabled = false; }
  };
  change.onclick = configure;
  cancel.onclick = () => { editing = false; frame(); void refresh(); };
  retry.onclick = () => void refresh();
  function navigate(next: string) {
    dir = next; rendered = ''; list.replaceChildren(); q('[data-limit]').textContent = ''; frame(); void refresh();
  }
  up.onclick = () => navigate(dir.split('/').slice(0, -1).join('/'));
  list.onclick = e => {
    const row = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (row?.dataset.directory) navigate(row.dataset.directory);
    else if (row?.dataset.path) { file = row.dataset.path; resetFile(); frame(); void refresh(); }
  };
  document.addEventListener('visibilitychange', () => {
    if (!visible) return;
    if (document.hidden) stop(); else if (!editing) void refresh();
  });
  return show => {
    if (show === visible) return;
    visible = show;
    if (!visible) stop(); else if (!editing) { loaded = false; void refresh(); }
  };
}
