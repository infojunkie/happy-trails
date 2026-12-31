/**
 * Shared Screen Wake Lock manager.
 *
 * Each consumer (native playback, full-screen Cover Flow) acquires a hold and
 * releases it when done. The browser sentinel is requested when the count
 * rises above zero and released when it returns to zero, so one consumer
 * releasing never turns off the lock while another still needs it.
 *
 * The browser also drops the sentinel while the page is hidden; the manager
 * re-requests it when the page becomes visible again if holds remain.
 */

let holdCount = 0;
let sentinel: WakeLockSentinel | null = null;
let pending = false;
let listening = false;

function ensureVisibilityListener(): void {
  if (listening || typeof document === 'undefined') return;
  listening = true;
  document.addEventListener('visibilitychange', syncWakeLock);
}

function requestWakeLock(): void {
  if (pending || sentinel !== null) return;
  if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;

  pending = true;
  let request: Promise<WakeLockSentinel>;
  try {
    request = navigator.wakeLock.request('screen');
  } catch {
    pending = false;
    return;
  }

  void request
    .then((lock) => {
      pending = false;
      // Holds or visibility may have changed while the request was in flight.
      if (holdCount === 0 || document.visibilityState !== 'visible') {
        void lock.release().catch(() => {});
        return;
      }
      sentinel = lock;
      lock.addEventListener('release', () => {
        if (sentinel === lock) sentinel = null;
      });
    })
    .catch(() => {
      pending = false;
    });
}

function releaseSentinel(): void {
  const lock = sentinel;
  sentinel = null;
  if (lock) void lock.release().catch(() => {});
}

function syncWakeLock(): void {
  if (
    holdCount > 0 &&
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible'
  ) {
    requestWakeLock();
  } else {
    releaseSentinel();
  }
}

/** Register one consumer's need for the screen wake lock. */
export function acquireScreenWakeLock(): void {
  ensureVisibilityListener();
  holdCount += 1;
  syncWakeLock();
}

/** Release one consumer's hold; the sentinel is released at zero holds. */
export function releaseScreenWakeLock(): void {
  if (holdCount === 0) return;
  holdCount -= 1;
  if (holdCount === 0) releaseSentinel();
}
