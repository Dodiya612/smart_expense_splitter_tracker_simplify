import { joinPath, normalizeJoinCode } from './joinCode';

// The page a signed-out visitor opened (an invite link or any signed-in screen).
// Login and signup send them back here once, instead of to Home.
let pendingPath: string | null = null;

export function setPendingJoinCode(code: string): void {
  const normalized = normalizeJoinCode(code);
  pendingPath = normalized.length > 0 ? joinPath(normalized) : null;
}

/** Remembers an in-app path ("/groups/abc?x=1"); anything else is ignored. */
export function setPendingReturnPath(path: string): void {
  if (path.startsWith('/') && !path.startsWith('//') && !path.includes('\\')) pendingPath = path;
}

/** Returns the remembered path (join route or return path) and forgets it, or null. */
export function consumePendingJoinPath(): string | null {
  const path = pendingPath;
  pendingPath = null;
  return path;
}
