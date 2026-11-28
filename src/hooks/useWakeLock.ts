import { useEffect } from 'react';

/**
 * Keeps the tablet screen awake while the user is actively practicing,
 * using MIDI/Mic sensors, or running playback, and re-acquires on tab focus.
 */
export function useWakeLock(shouldLock: boolean): void {
  useEffect(() => {
    if (!shouldLock || typeof navigator === 'undefined') return;
    const wakeLockApi = (
      navigator as unknown as {
        wakeLock?: {
          request: (type: 'screen') => Promise<{ release: () => Promise<void> }>;
        };
      }
    ).wakeLock;

    if (!wakeLockApi) return;

    let sentinel: { release: () => Promise<void> } | null = null;
    let cancelled = false;

    const acquire = async () => {
      try {
        if (document.visibilityState !== 'visible' || cancelled) return;
        sentinel = await wakeLockApi.request('screen');
      } catch {
        // Silently ignore on unsupported/battery-saver modes
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        acquire();
      }
    };

    acquire();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      sentinel?.release().catch(() => {});
    };
  }, [shouldLock]);
}
