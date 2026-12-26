import { notifyOperationalUpdate, type NotificationExtra } from "./notifications";

export type OperationalNotificationScope = "eam" | "event" | "chat" | "checklist" | "video";

/** Scopes with no screen to open (Essential mode). Set from composables/useAppMode. */
const mutedScopes = new Set<OperationalNotificationScope>();

export function setMutedOperationalNotificationScopes(scopes: readonly OperationalNotificationScope[]): void {
  mutedScopes.clear();
  scopes.forEach((scope) => mutedScopes.add(scope));
}

const seenByScope = new Map<OperationalNotificationScope, Set<string>>();

function getScopeSet(scope: OperationalNotificationScope): Set<string> {
  const existing = seenByScope.get(scope);
  if (existing) {
    return existing;
  }
  const created = new Set<string>();
  seenByScope.set(scope, created);
  return created;
}

export function primeOperationalNotificationScope(
  scope: OperationalNotificationScope,
  keys: Iterable<string>,
): void {
  const bucket = getScopeSet(scope);
  for (const key of keys) {
    const normalized = key.trim();
    if (normalized) {
      bucket.add(normalized);
    }
  }
}

export async function notifyOperationalUpdateOnce(
  scope: OperationalNotificationScope,
  key: string,
  title: string,
  body: string,
  extra: NotificationExtra = {},
): Promise<boolean> {
  const normalizedKey = key.trim();
  if (!normalizedKey) {
    return false;
  }

  const bucket = getScopeSet(scope);
  if (bucket.has(normalizedKey)) {
    return false;
  }
  bucket.add(normalizedKey);
  // Marked as seen above, so switching back to Full does not replay old notifications.
  if (mutedScopes.has(scope)) {
    return false;
  }
  await notifyOperationalUpdate(title, body, extra).catch((error: unknown) => {
    console.warn(
      `[notifications] ${scope} update failed: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  });
  return true;
}

export function truncateNotificationBody(value: string, maxLength = 120): string {
  const normalized = value.trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}
