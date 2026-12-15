/**
 * SIGUSR2 is a test hook: it fakes a newer library version so the frontend's
 * Refresh control lights up without running an index rebuild.
 */

export const FAKE_REFRESH_SIGNAL = 'SIGUSR2' as const;

export interface VersionBumper {
  fakeVersionBump(): number;
}

export interface SignalRegistry {
  on(event: typeof FAKE_REFRESH_SIGNAL, listener: () => void): unknown;
}

export function installFakeRefreshSignal(
  library: VersionBumper,
  registry: SignalRegistry = process,
  log: (message: string) => void = console.log,
): void {
  registry.on(FAKE_REFRESH_SIGNAL, () => {
    const version = library.fakeVersionBump();
    log(
      `[server] ${FAKE_REFRESH_SIGNAL} received: faking library version ${version}`,
    );
  });
}
