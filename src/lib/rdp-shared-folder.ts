/** Drive redirection is served by the macOS and Linux backend only. */
export const SHARED_FOLDERS_SUPPORTED = typeof navigator === 'undefined' || !/Windows/i.test(navigator.userAgent);

/** The name Windows shows the folder under: `\\tsclient\<name>`. */
export function sharedFolderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? 'r-shell';
}
