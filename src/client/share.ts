/**
 * Share a link through the Web Share API, falling back to the clipboard.
 * Both paths are triggered directly by a click so the browser keeps the
 * user-activation the APIs require.
 */

export type ShareOutcome = 'shared' | 'cancelled' | 'copied' | 'failed';

export interface SharePayload {
  title: string;
  url: string;
  text?: string;
}

export interface ShareEnvironment {
  share?: (data: ShareData) => Promise<void>;
  clipboard?: Pick<Clipboard, 'writeText'>;
  copyFallback?: (text: string) => boolean;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/** Copy through a hidden textarea; works on plain-HTTP LAN origins. */
function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-1000px';
  textarea.style.opacity = '0';
  document.body.append(textarea);
  textarea.select();
  let copied = false;
  try {
    copied =
      typeof document.execCommand === 'function' &&
      document.execCommand('copy');
  } catch {
    // execCommand can throw on some embedded browsers; treat it as failure.
  } finally {
    textarea.remove();
  }
  return copied;
}

function browserEnvironment(): ShareEnvironment {
  if (typeof navigator === 'undefined') {
    return { copyFallback: legacyCopy };
  }
  const share =
    typeof navigator.share === 'function'
      ? (data: ShareData) => navigator.share(data)
      : undefined;
  const clipboard =
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
      ? navigator.clipboard
      : undefined;
  return { share, clipboard, copyFallback: legacyCopy };
}

async function copyToClipboard(
  text: string,
  environment: ShareEnvironment,
): Promise<boolean> {
  if (environment.clipboard) {
    try {
      await environment.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy path.
    }
  }
  return environment.copyFallback?.(text) ?? false;
}

export async function shareLink(
  payload: SharePayload,
  environment: ShareEnvironment = browserEnvironment(),
): Promise<ShareOutcome> {
  if (environment.share) {
    const data: ShareData = { title: payload.title, url: payload.url };
    if (payload.text !== undefined) data.text = payload.text;
    try {
      await environment.share(data);
      return 'shared';
    } catch (error) {
      if (isAbortError(error)) return 'cancelled';
      // A failed native share still allows the clipboard fallback.
    }
  }
  return (await copyToClipboard(payload.url, environment))
    ? 'copied'
    : 'failed';
}
