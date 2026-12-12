/** Options shared by saved connections, the editor and SSH/SFTP requests. */
export interface SshIdentityOptions {
  managedKeyId?: string;
  identityFiles?: string[];
  identityAgent?: string;
  identitiesOnly?: boolean;
  connectTimeout?: number;
}

export interface SshJumpHost extends SshIdentityOptions {
  host: string;
  port: number;
  username: string;
  authMethod: 'auto' | 'password' | 'publickey';
  password?: string;
  privateKeyPath?: string;
  passphrase?: string;
  requireKnownHostKey?: boolean;
  compression?: boolean;
  keepAlive?: boolean;
  keepAliveInterval?: number;
  serverAliveCountMax?: number;
}

export interface OpenSshSnapshot extends SshJumpHost {
  jumpHosts: SshJumpHost[];
}

export interface SshConfigSource {
  path: string;
  alias: string;
  snapshot: OpenSshSnapshot;
}

/**
 * A local port forward (`ssh -L`) saved with an SSH connection: while the
 * connection is open, `bindAddress:bindPort` on this computer reaches
 * `targetHost:targetPort` as seen from the SSH server.
 */
export interface PortForward {
  id: string;
  bindAddress: string;
  bindPort: number;
  targetHost: string;
  targetPort: number;
  /** Started when the connection opens; a disabled one is kept but skipped. */
  enabled: boolean;
}

export interface SshExtendedOptions extends SshIdentityOptions {
  tunnelManagedKeyId?: string;
  syncKeyRequirements?: import('./config-sync/key-bindings').LocalKeyRequirements;
  requireKnownHostKey?: boolean;
  jumpHosts?: SshJumpHost[];
  sshConfigSource?: SshConfigSource;
  portForwards?: PortForward[];
}

export function validPort(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/** A forward with both ends filled in; only those are saved. */
export function completeForward(f: PortForward): boolean {
  return validPort(f.bindPort) && validPort(f.targetPort) && f.bindAddress.trim() !== '' && f.targetHost.trim() !== '';
}

/** Keep every explicit mapping path in sync without copying runtime secrets. */
export function sshExtendedOptions(source: SshExtendedOptions): SshExtendedOptions {
  return {
    managedKeyId: source.managedKeyId,
    tunnelManagedKeyId: source.tunnelManagedKeyId,
    syncKeyRequirements: source.syncKeyRequirements,
    identityFiles: source.identityFiles,
    identityAgent: source.identityAgent,
    identitiesOnly: source.identitiesOnly,
    connectTimeout: source.connectTimeout,
    requireKnownHostKey: source.requireKnownHostKey,
    jumpHosts: source.jumpHosts,
    sshConfigSource: source.sshConfigSource,
    portForwards: source.portForwards?.filter(completeForward).map(f => ({
      ...f, bindAddress: f.bindAddress.trim(), targetHost: f.targetHost.trim(),
    })),
  };
}

export interface SshAuthRequired {
  attempt_id: string;
  endpoint: string;
  key_path: string;
  managed_key_id?: string;
  key_digest?: string;
  reason: 'encrypted_key' | 'incorrect_passphrase';
}

export interface SshAuthReply {
  attempt_id?: string;
  endpoint: string;
  key_path: string;
  managed_key_id?: string;
  key_digest?: string;
  passphrase?: string;
  skip?: boolean;
  remember?: boolean;
}

export interface SshIdentityRequest {
  managed_key_id?: string;
  tunnel_managed_key_id?: string;
  identity_files?: string[];
  identity_agent?: string;
  identities_only?: boolean;
  jump_hosts?: SshJumpHost[];
  attempt_id?: string;
  auth_responses?: SshAuthReply[];
}

export function sshIdentityRequest(source: SshExtendedOptions): SshIdentityRequest {
  return {
    identity_files: source.managedKeyId ? undefined : source.identityFiles,
    identity_agent: source.identityAgent,
    identities_only: source.identitiesOnly,
    jump_hosts: source.jumpHosts?.map(hop => {
      if (!hop.managedKeyId) return hop;
      const { privateKeyPath: _path, identityFiles: _files, passphrase: _phrase, ...managed } = hop;
      return managed;
    }),
  };
}
