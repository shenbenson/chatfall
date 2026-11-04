import { t } from '../shared/i18n';

/** Twitch's chat component picks up the editor's value a moment after the editor has it. */
const SETTLE_MS = 120;
const CONFIRM_TIMEOUT_MS = 1500;
const CONFIRM_POLL_MS = 50;
/** Slate reads the DOM selection on a 100ms throttle. */
const SELECTION_SYNC_MS = 150;
const IDLE_CLOSE_MS = 4000;
const TOAST_MS = 1800;

type SendResult = 'sent' | 'unavailable' | 'failed';

const readInput = (input: HTMLElement): string =>
  input instanceof HTMLTextAreaElement ? input.value : (input.textContent ?? '').replace(/﻿/g, '');

/**
 * Twitch's fullscreen player hides its chat, so this types into Twitch's real input and presses
 * its real send button. That keeps login, emotes and chat rules Twitch's job, and means no token
 * ever passes through the extension. Success is only reported once Twitch has emptied the input.
 */
export async function sendThroughTwitch(text: string): Promise<SendResult> {
  const input = document.querySelector<HTMLElement>('[data-a-target="chat-input"]');
  if (!input || input.getAttribute('contenteditable') === 'false' || input.hasAttribute('disabled')) {
    return 'unavailable';
  }
  input.focus();
  if (input instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    // Twitch's Slate editor ignores text written into its DOM, including execCommand's, but handles
    // a paste itself. Selecting everything first makes the paste replace any draft.
    const range = document.createRange();
    range.selectNodeContents(input);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    await new Promise((resolve) => setTimeout(resolve, SELECTION_SYNC_MS));
    const data = new DataTransfer();
    data.setData('text/plain', text);
    const paste = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    input.dispatchEvent(paste);
    if (!paste.defaultPrevented) return 'failed';
  }
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

  const send = document.querySelector<HTMLButtonElement>('[data-a-target="chat-send-button"]');
  if (send && !send.disabled) {
    send.click();
  } else {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
  }
  // Twitch empties the input once it accepts the message, which can take a round trip.
  for (let waited = 0; waited < CONFIRM_TIMEOUT_MS; waited += CONFIRM_POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, CONFIRM_POLL_MS));
    if (readInput(input).trim() === '') return 'sent';
  }
  return 'failed';
}

export class ChatBox {
  readonly el = document.createElement('div');
  /** Says whether a message went out, since the box has already closed by then. */
  readonly toast = document.createElement('div');
  private input = document.createElement('input');
  private sending = false;
  private idleTimer = 0;
  private toastTimer = 0;

  constructor() {
    this.el.className = 'tpd-chatbox';
    this.el.hidden = true;
    this.toast.className = 'tpd-toast';
    this.toast.setAttribute('role', 'status');
    this.input.type = 'text';
    this.input.maxLength = 500;
    this.input.placeholder = t('chatPlaceholder');
    this.input.setAttribute('aria-label', t('chatPlaceholder'));
    this.el.append(this.input);

    // Otherwise typing here would trigger Twitch's player hotkeys (f, m, k...).
    for (const type of ['keydown', 'keyup', 'keypress'] as const) {
      this.el.addEventListener(type, (event) => event.stopPropagation());
    }
    this.input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') this.close();
      else if (event.key === 'Enter') void this.submit();
    });
    this.input.addEventListener('input', () => this.closeWhenIdle());
    // Sending moves focus to Twitch's input for a moment, which isn't leaving the box.
    this.input.addEventListener('blur', () => {
      if (!this.sending) this.closeIfEmpty();
    });
  }

  private closeIfEmpty(): void {
    if (!this.input.value.trim() && !this.sending) this.close();
  }

  /** Stays out of the video unless there's a draft worth keeping on screen. */
  private closeWhenIdle(): void {
    window.clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => this.closeIfEmpty(), IDLE_CLOSE_MS);
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  open(): void {
    this.el.hidden = false;
    this.input.focus();
    this.closeWhenIdle();
  }

  close(): void {
    window.clearTimeout(this.idleTimer);
    this.el.hidden = true;
    this.input.blur();
  }

  private showToast(text: string, failed: boolean): void {
    window.clearTimeout(this.toastTimer);
    this.toast.textContent = text;
    this.toast.classList.toggle('tpd-toast--failed', failed);
    this.toast.classList.add('tpd-toast--visible');
    this.toastTimer = window.setTimeout(() => this.toast.classList.remove('tpd-toast--visible'), TOAST_MS);
  }

  private async submit(): Promise<void> {
    const text = this.input.value.trim();
    if (!text) {
      this.close();
      return;
    }
    if (this.sending) return;
    // Sending takes a few hundred ms, so the box gets out of the way first. A message that didn't
    // go through stays as the draft, so the next Enter brings it back to retry.
    this.sending = true;
    this.input.value = '';
    this.close();
    const result = await sendThroughTwitch(text);
    this.sending = false;
    // Focus is still in Twitch's input, where the next Enter wouldn't reach us.
    const twitchInput = document.activeElement as HTMLElement | null;
    if (twitchInput !== this.input) twitchInput?.blur();
    if (result === 'sent') {
      this.showToast(t('chatSent'), false);
      return;
    }
    if (!this.input.value.trim()) this.input.value = text;
    this.showToast(t(result === 'unavailable' ? 'chatUnavailable' : 'chatFailed'), true);
  }
}
