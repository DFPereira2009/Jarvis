import { useEffect, useRef, useState } from 'react';
import type { JarvisDesktopAppInfo, OpenJarvisState } from '../shared/types';

export function useDesktopBridge(state: OpenJarvisState | null) {
  const bridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
  const isDesktop = Boolean(bridge?.isDesktop);
  const [appInfo, setAppInfo] = useState<JarvisDesktopAppInfo | null>(null);
  const seenApprovalsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);

  useEffect(() => {
    if (!bridge) return;
    bridge
      .getAppInfo()
      .then((info) => setAppInfo(info))
      .catch(() => {});
  }, [bridge]);

  // Send native Windows toast notifications for new pending approval requests when window is unfocused
  useEffect(() => {
    if (!bridge || !state) return;

    const pending = state.approvals.filter((item) => item.status === 'pending');
    if (!initializedRef.current) {
      for (const item of pending) {
        seenApprovalsRef.current.add(item.id);
      }
      initializedRef.current = true;
      return;
    }

    const newlyPending = pending.filter((item) => !seenApprovalsRef.current.has(item.id));
    for (const item of pending) {
      seenApprovalsRef.current.add(item.id);
    }

    if (newlyPending.length > 0 && document.hidden) {
      const first = newlyPending[0];
      void bridge.notify({
        title: first.title || 'Jarvis Approval Required',
        body: first.preview || `${first.agentName || 'Jarvis'} requests approval for ${first.action}.`,
      });
    }
  }, [bridge, state]);

  return {
    isDesktop,
    appInfo,
    openDataFolder: () => bridge?.openDataFolder(),
    restartBackend: () => bridge?.restartBackend(),
    notify: (title: string, body: string, silent = false) =>
      bridge?.notify({ title, body, silent }),
  };
}
