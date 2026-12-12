import type { TerminalTab } from './terminal-group-types';

/**
 * A Web connection tab. It is `connected` from the start: there is no backend
 * session to establish, and the viewer creates the page's web view when the
 * tab is first shown.
 */
export function createWebTab(args: {
  id: string;
  name: string;
  url: string;
  host?: string;
  originalConnectionId?: string;
}): TerminalTab {
  return {
    id: args.id,
    name: args.name,
    tabType: 'web',
    protocol: 'Web',
    host: args.host,
    webUrl: args.url,
    ...(args.originalConnectionId ? { originalConnectionId: args.originalConnectionId } : {}),
    connectionStatus: 'connected',
    reconnectCount: 0,
  };
}
