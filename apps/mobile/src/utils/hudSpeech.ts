import { previewText, type HudEvent, type HudMessage } from "./hudFeed";
import { MIN_MOVING_SPEED_MPS, type HudMarkerView } from "./hudNavigation";

export type SpeakResult = "done" | "busy" | "unavailable";
export type SpeechPriority = 0 | 1 | 2;
export const PRIORITY_CRITICAL: SpeechPriority = 2;
export const PRIORITY_NORMAL: SpeechPriority = 1;
export const PRIORITY_MARKER: SpeechPriority = 0;

const ROUTINE_TTL_MS = 30_000;
const CRITICAL_TTL_MS = 120_000;
const BUSY_RETRY_MS = 5_000;
const MAX_SPOKEN_LENGTH = 200;
/** A marker is announced again only after leaving this multiple of the announcement distance. */
const MARKER_REARM_FACTOR = 1.5;

interface QueuedSpeech {
  key: string;
  text: string;
  priority: SpeechPriority;
  expiresAt: number;
}

/** Speaks one text at a time, highest priority first, each key at most once. */
export class SpeechQueue {
  private readonly spoken = new Set<string>();
  private queue: QueuedSpeech[] = [];
  private current: QueuedSpeech | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(
    private readonly speak: (text: string) => Promise<SpeakResult>,
    private readonly stopSpeaking: () => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** `repeatable` keys (markers) are deduplicated by their own hysteresis instead. */
  announce(key: string, text: string, priority: SpeechPriority, repeatable = false): void {
    if (this.closed || this.spoken.has(key)) {
      return;
    }
    if (!repeatable) {
      this.spoken.add(key);
    }
    const ttl = priority === PRIORITY_CRITICAL ? CRITICAL_TTL_MS : ROUTINE_TTL_MS;
    this.queue.push({ key, text, priority, expiresAt: this.now() + ttl });
    if (this.current && priority === PRIORITY_CRITICAL && this.current.priority < PRIORITY_CRITICAL) {
      this.stopSpeaking();
    }
    void this.pump();
  }

  close(): void {
    this.closed = true;
    this.queue = [];
    clearTimeout(this.retryTimer);
    this.stopSpeaking();
  }

  private takeNext(): QueuedSpeech | undefined {
    const now = this.now();
    this.queue = this.queue.filter((item) => item.expiresAt > now);
    const best = this.queue.reduce<QueuedSpeech | undefined>(
      (chosen, item) => (!chosen || item.priority > chosen.priority ? item : chosen), undefined);
    this.queue = this.queue.filter((item) => item !== best);
    return best;
  }

  private async pump(): Promise<void> {
    if (this.current || this.closed) {
      return;
    }
    const next = this.takeNext();
    if (!next) {
      return;
    }
    clearTimeout(this.retryTimer);
    this.current = next;
    const result = await this.speak(next.text).catch((): SpeakResult => "unavailable");
    this.current = null;
    if (this.closed) {
      return;
    }
    // A phone or radio call owns the audio: routine speech is dropped, critical speech waits.
    if (result === "busy" && next.priority === PRIORITY_CRITICAL) {
      this.queue.unshift(next);
      this.retryTimer = setTimeout(() => void this.pump(), BUSY_RETRY_MS);
      return;
    }
    void this.pump();
  }
}

/** Speech engines read "/" and "+" aloud; a full stop gives the pause we want. */
function sentence(...parts: string[]): string {
  return parts
    .map((part) => part.replace(/\s*[/+·]\s*/g, ", ").replace(/[\s.]+$/, "").trim())
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}.`)
    .join(" ");
}

export function messageSpeech(message: HudMessage, hideContent: boolean): string {
  return sentence(`Message from ${message.sender}`, hideContent ? "" : previewText(message.text, MAX_SPOKEN_LENGTH));
}

export function eventSpeech(event: HudEvent): string {
  return sentence(`Event from ${event.callsign}`, event.severity, event.category,
    event.title === event.category ? "" : event.title, previewText(event.details, MAX_SPOKEN_LENGTH));
}

export function markerSpeech(marker: Pick<HudMarkerView, "name" | "distanceM">): string {
  const metres = Math.max(50, Math.round(marker.distanceM / 50) * 50);
  return sentence(`Approaching ${marker.name}`,
    `Distance ${metres < 1000 ? `${metres} metres` : `${(metres / 1000).toFixed(1)} kilometres`}`);
}

/** Decides which markers are newly approached. GPS jitter around the threshold cannot retrigger one. */
export class MarkerApproach {
  private readonly announced = new Set<string>();

  update(ahead: readonly HudMarkerView[], all: readonly { key: string; distanceM: number }[],
    speedMps: number | undefined, thresholdM: number): HudMarkerView[] {
    for (const { key, distanceM } of all) {
      if (distanceM > thresholdM * MARKER_REARM_FACTOR) {
        this.announced.delete(key);
      }
    }
    if (speedMps === undefined || speedMps < MIN_MOVING_SPEED_MPS) {
      return [];
    }
    const due = ahead.filter((marker) => marker.distanceM <= thresholdM && !this.announced.has(marker.key));
    due.forEach((marker) => this.announced.add(marker.key));
    return due;
  }
}
