import type { CommunityStatusProjection } from "./communityStatus";
import { communityEventDetails, communityEventSourceIdentity, isHouseholdWireText, statusLabel } from "./communityStatus";
import type { EventTimelineRecord } from "./eventProjection";

export interface HudMessage {
  key: string;
  sender: string;
  text: string;
  at: number;
}

export interface HudEvent {
  key: string;
  callsign: string;
  /** MECP severity label, or "" for events that are not MECP. */
  severity: string;
  status: "red" | "yellow" | "green" | "unknown";
  category: string;
  categoryCode: string;
  title: string;
  details: string;
  critical: boolean;
  at: number;
}

/** Critical items outrank newer routine ones for this long, even when cards never fade. */
export const CRITICAL_PRIORITY_MS = 15 * 60_000;

/** Same wording and household handling as the Events page; wire text is never shown. */
export function toHudEvent(record: EventTimelineRecord, community?: CommunityStatusProjection): HudEvent {
  const { mecp } = record;
  const household = communityEventSourceIdentity(record.uid) !== "" || isHouseholdWireText(record.summary);
  return {
    key: `${record.uid}:${record.updatedAt}`,
    callsign: record.callsign,
    severity: mecp?.severity ?? "",
    status: (mecp?.severityStatus as HudEvent["status"] | undefined) ?? "unknown",
    category: record.type,
    categoryCode: mecp?.categoryCode ?? "",
    title: household
      ? community ? `Household status: ${statusLabel(community.status)}` : "Household status update"
      : mecp ? mecp.codeLabels.join(" + ") || mecp.category : record.summary,
    details: household
      ? community ? communityEventDetails(community).join(" · ") : ""
      : mecp?.details ?? "",
    critical: mecp?.severityStatus === "red",
    at: record.updatedAt,
  };
}

/**
 * When each item first appeared on the HUD. At opening only the newest item, plus recent
 * critical ones, count as arriving; everything else is history and stays hidden.
 */
export function recordArrivals<T extends { key: string; at: number; critical?: boolean }>(
  arrivals: Map<string, number>,
  items: readonly T[],
  now: number,
  opening: boolean,
): void {
  const newest = newestOf(items);
  for (const item of items) {
    if (!arrivals.has(item.key)) {
      const shown = !opening || item === newest || (item.critical && now - item.at < CRITICAL_PRIORITY_MS);
      arrivals.set(item.key, shown ? now : Number.NEGATIVE_INFINITY);
    }
  }
}

function newestOf<T extends { at: number }>(items: readonly T[]): T | undefined {
  return items.reduce<T | undefined>((best, item) => (!best || item.at > best.at ? item : best), undefined);
}

/** The item a card shows now: a live critical one, else the most recently arrived live one. */
export function selectCard<T extends { key: string; at: number; critical?: boolean }>(
  items: readonly T[],
  arrivals: ReadonlyMap<string, number>,
  now: number,
  visibleMs: number,
): T | undefined {
  const arrivedAt = (item: T): number => arrivals.get(item.key) ?? Number.NEGATIVE_INFINITY;
  const live = items
    .filter((item) => Number.isFinite(arrivedAt(item)) && (visibleMs === 0 || now - arrivedAt(item) < visibleMs))
    .sort((left, right) => arrivedAt(right) - arrivedAt(left) || right.at - left.at);
  return live.find((item) => item.critical && now - arrivedAt(item) < CRITICAL_PRIORITY_MS) ?? live[0];
}

export function previewText(text: string, maxLength: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  const characters = [...line];
  return characters.length <= maxLength ? line : `${characters.slice(0, maxLength - 1).join("").trimEnd()}…`;
}
