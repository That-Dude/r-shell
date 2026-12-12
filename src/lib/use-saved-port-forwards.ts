import { useEffect, useRef } from 'react';
import { ConnectionStorageManager } from './connection-storage';
import { completeForward, type PortForward } from './ssh-options';
import { currentSocksProxies, startSocksProxy, type SocksProxyInfo } from './socks-proxy-store';
import type { TerminalTab } from './terminal-group-types';

/** A saved forward that is switched on and complete enough to start. */
export function usableForward(forward: PortForward): boolean {
  return forward.enabled && completeForward(forward);
}

/**
 * The saved forwards to start for a connection. One already listening on the
 * same local address and port is skipped: another tab of the same connection
 * owns it, or session restore brought it back.
 */
export function forwardsToStart(forwards: PortForward[] | undefined, running: SocksProxyInfo[]): PortForward[] {
  return (forwards ?? []).filter(forward => usableForward(forward) && !running.some(p =>
    p.bind_port === forward.bindPort && p.bind_address === forward.bindAddress.trim()));
}

function isSshTerminal(tab: TerminalTab): boolean {
  return (tab.tabType === undefined || tab.tabType === 'terminal') && (tab.protocol ?? 'SSH') === 'SSH';
}

/**
 * Start each SSH connection's saved port forwards once its tab connects, and
 * again after every reconnect (a disconnect stops them in the backend).
 */
export function useSavedPortForwards(
  tabs: TerminalTab[],
  onError: (forward: PortForward, error: string) => void,
): void {
  const started = useRef(new Set<string>());
  const report = useRef(onError);
  useEffect(() => { report.current = onError; }, [onError]);

  useEffect(() => {
    const live = new Set<string>();
    for (const tab of tabs) {
      if (tab.connectionStatus !== 'connected' || !isSshTerminal(tab)) continue;
      const key = `${tab.id}#${tab.reconnectCount}`;
      live.add(key);
      if (started.current.has(key)) continue;
      started.current.add(key);
      const connection = ConnectionStorageManager.getConnection(tab.originalConnectionId || tab.id);
      if (connection?.protocol !== 'SSH') continue;
      void (async () => {
        for (const forward of forwardsToStart(connection.portForwards, currentSocksProxies())) {
          const res = await startSocksProxy(tab.id, forward.bindAddress.trim(), forward.bindPort,
            { host: forward.targetHost.trim(), port: forward.targetPort });
          if (!res.ok) report.current(forward, res.error ?? '');
        }
      })();
    }
    for (const key of started.current) if (!live.has(key)) started.current.delete(key);
  }, [tabs]);
}
