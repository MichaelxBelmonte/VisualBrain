// A question before something that cannot be undone, drawn by the page itself. The Mac app's web view has no native
// confirm(): there it answers «no» at once without showing anything, so a delete behind it never ran.
import { t as tr } from './i18n.ts';

export interface ConfirmOptions {
  /** The words on the button that goes ahead (default «Elimina»). */
  action?: string;
  /** A second, quieter line under the question. */
  detail?: string;
  /** False for a choice that destroys nothing: the button is then the plain primary one. */
  danger?: boolean;
}

/**
 * Asks and resolves true only on the action button. Esc, «Annulla» and a click outside answer no. The focus starts on
 * «Annulla», so Enter alone never deletes, and goes back where it was when the dialog closes.
 */
export function askConfirm(question: string, { action = tr('Elimina'), detail, danger = true }: ConfirmOptions = {}): Promise<boolean> {
  return new Promise(resolve => {
    const before = document.activeElement as HTMLElement | null;
    const dialog = document.createElement('dialog');
    dialog.className = 'confirm-dialog';
    dialog.setAttribute('aria-labelledby', 'confirm-question');
    const text = document.createElement('p');
    text.id = 'confirm-question'; text.className = 'confirm-question'; text.textContent = question;
    dialog.append(text);
    if (detail) { const more = document.createElement('p'); more.className = 'confirm-detail muted'; more.textContent = detail; dialog.append(more); }
    const foot = document.createElement('footer');
    const cancel = document.createElement('button'), go = document.createElement('button');
    cancel.type = go.type = 'button';
    cancel.className = 'btn'; cancel.textContent = tr('Annulla');
    go.className = danger ? 'btn danger' : 'btn primary'; go.textContent = action;
    foot.append(cancel, go); dialog.append(foot);
    let answer = false;
    cancel.onclick = () => dialog.close();
    go.onclick = () => { answer = true; dialog.close(); };
    // A click on the dimmed page around the box, not one that started inside it and ended outside.
    dialog.onmousedown = e => { if (e.target === dialog) dialog.close(); };
    // While the question is open the keyboard is the dialog's: the page behind also listens on the document (Esc closes
    // Impostazioni, shortcuts start agents). Caught on the window, before any of them; Tab, Enter and Space still do
    // their own work on the two buttons.
    const keys = (e: KeyboardEvent) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); dialog.close(); } };
    window.addEventListener('keydown', keys, true);
    dialog.onclose = () => { window.removeEventListener('keydown', keys, true); dialog.remove(); if (before?.isConnected) before.focus({ preventScroll: true }); resolve(answer); };
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}

/** The question before a squad is deleted, the same from Lavoro and from Impostazioni → Memoria. */
export function askDeleteSquad(name: string, first: boolean): Promise<boolean> {
  return askConfirm(tr('Eliminare la squadra «{n}»?').replace('{n}', () => name), {
    detail: tr('Spariscono incarichi, messaggi, smistamento, registro delle decisioni, sessioni terminate e la sua memoria separata. Il ramo Git resta. Non si può annullare.')
      + (first ? ' ' + tr('È la prima squadra del nodo: resta come bacheca vuota.') : ''),
  });
}
