import { $ } from './dom.js';

const DEFAULT_DURATION_MS = 4_000;

const toast = $('#toast');
const supportsPopover = typeof toast.showPopover === 'function';
if (!supportsPopover) toast.hidden = true;

let timer = 0;
let visible = false;

function setVisible(show: boolean): void {
  if (show === visible) return;
  visible = show;
  if (supportsPopover) {
    if (show) toast.showPopover();
    else toast.hidePopover();
  } else {
    toast.hidden = !show;
  }
}

/**
 * Show one transient status message. Repeated calls replace the visible text
 * and restart the timer instead of stacking messages. The toast is a popover
 * so it stays visible above an open modal album dialog.
 */
export function showToast(
  message: string,
  durationMs = DEFAULT_DURATION_MS,
): void {
  window.clearTimeout(timer);
  toast.textContent = message;
  setVisible(true);
  timer = window.setTimeout(() => {
    setVisible(false);
    toast.textContent = '';
  }, durationMs);
}
