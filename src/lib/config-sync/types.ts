export type SyncRecords = Record<string, unknown>;
export interface SyncSnapshot {
  version: 1 | 2;
  vaultId: string;
  revision: number;
  records: SyncRecords;
  tombstones: string[];
  /** When each record last changed (ms since the epoch). */
  modified?: Record<string, number>;
}
export type WebDavTarget = { kind: 'webdav'; url: string; username: string };
export interface S3Target {
  kind: 's3';
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  addressing: 'path' | 'virtualHosted';
  accessKeyId: string;
}
/** A local folder another tool (Dropbox, Syncthing, …) keeps in step between machines. */
export type FolderTarget = { kind: 'folder'; path: string };
export type SyncTarget = WebDavTarget | S3Target | FolderTarget;
export interface ProviderAuth { secret: string; sessionToken?: string }
export interface SyncOptions {
  enabled: boolean;
  paused: boolean;
  target: SyncTarget;
  credentials: boolean;
  managedKeys: boolean;
  rememberPassphrase: boolean;
  /** When both devices changed the same item: ask, or keep the newer change. */
  conflicts?: 'ask' | 'newest';
}
export interface SyncStatus {
  options: SyncOptions;
  hasSecret: boolean;
  hasSessionToken: boolean;
  unlocked: boolean;
  initialized: boolean;
  lastAppliedId: string | null;
}
export interface SyncConflict { key: string; local: unknown; remote: unknown }
export interface SyncPreview {
  planId: string;
  firstSync: boolean;
  upgradeRequired: boolean;
  snapshot: SyncSnapshot;
  conflicts: SyncConflict[];
  /** Conflicts settled by keeping the newer change, and the side kept. */
  autoResolved?: SyncChoices;
  changes: Array<{ key: string; name?: string; action: 'add' | 'delete' | 'update'; target: 'local' | 'remote' }>;
}
export interface SyncBatch { id: string; snapshot: SyncSnapshot }
export type SyncChoices = Record<string, 'local' | 'remote'>;
export const DEFAULT_SYNC_OPTIONS: SyncOptions = {
  enabled: false, paused: false, target: { kind: 'webdav', url: '', username: '' }, credentials: false, managedKeys: false, rememberPassphrase: true, conflicts: 'ask',
};

export const DEFAULT_FOLDER_TARGET: FolderTarget = { kind: 'folder', path: '' };

export const DEFAULT_S3_TARGET: S3Target = {
  kind: 's3', endpoint: '', region: 'us-east-1', bucket: '', prefix: 'r-shell', addressing: 'path', accessKeyId: '',
};

// Mirror the Rust folder identity: the same path, ignoring trailing separators.
function sameFolder(left: SyncTarget, right: SyncTarget): boolean {
  const trim = (value: string) => value.trim().replace(/[/\\]+$/, '');
  return left.kind === 'folder' && right.kind === 'folder' && trim(left.path) === trim(right.path);
}

// Mirror the Rust vault identity: the saved passphrase belongs to this location only.
export function sameVault(left: SyncTarget, right: SyncTarget): boolean {
  const trimEnd = (value: string) => value.replace(/\/+$/, '');
  const trim = (value: string) => value.replace(/^\/+|\/+$/g, '');
  if (left.kind === 'webdav' && right.kind === 'webdav') {
    return left.url === right.url && left.username === right.username;
  }
  if (left.kind === 'folder' || right.kind === 'folder') return sameFolder(left, right);
  return left.kind === 's3' && right.kind === 's3' && trimEnd(left.endpoint) === trimEnd(right.endpoint)
    && left.region === right.region && left.bucket === right.bucket && trim(left.prefix) === trim(right.prefix)
    && left.addressing === right.addressing;
}

// Mirror the Rust credential scope when showing whether a saved secret is available.
export function sameCredentialScope(left: SyncTarget, right: SyncTarget): boolean {
  const trimSlash = (value: string) => value.replace(/\/+$/, '');
  if (left.kind === 'webdav' && right.kind === 'webdav') {
    return left.url === right.url && left.username === right.username;
  }
  if (left.kind === 'folder' || right.kind === 'folder') return sameFolder(left, right);
  return left.kind === 's3' && right.kind === 's3' && trimSlash(left.endpoint) === trimSlash(right.endpoint)
    && left.accessKeyId === right.accessKeyId && left.addressing === right.addressing
    && (left.addressing === 'path' || left.bucket === right.bucket);
}
