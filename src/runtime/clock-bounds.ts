/**
 * Clock-boundary helpers for processes that exchange wall-clock timestamps.
 *
 * A zero measured round trip does not imply zero uncertainty. Millisecond wall
 * clocks and scheduler delivery can quantise a sub-millisecond exchange while
 * the final child record is still delivered after the parent samples its end.
 * Callers must freeze the resolution and scheduling allowance before running.
 */
export interface ClockBoundConfig {
  /** Frozen wall-clock timestamp resolution in milliseconds. */
  timestampResolutionMs: number;
  /** Frozen delivery and scheduler allowance in milliseconds. */
  schedulingAllowanceMs: number;
}

export interface ClockBound {
  roundTripMs: number;
  halfRoundTripMs: number;
  uncertaintyMs: number;
  config: ClockBoundConfig;
}

const integer = (value: unknown, label: string, minimum = 0): number => {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) {
    throw new TypeError(`${label} must be a safe integer >= ${minimum}`);
  }
  return value as number;
};

/** Freeze a conservative uncertainty bound before consuming child timestamps. */
export function deriveClockBound(roundTripMs: number, config: ClockBoundConfig): ClockBound {
  const rtt = integer(roundTripMs, 'roundTripMs');
  const timestampResolutionMs = integer(config?.timestampResolutionMs, 'timestampResolutionMs', 1);
  const schedulingAllowanceMs = integer(config?.schedulingAllowanceMs, 'schedulingAllowanceMs');
  const halfRoundTripMs = Math.ceil(rtt / 2);
  return Object.freeze({
    roundTripMs: rtt,
    halfRoundTripMs,
    uncertaintyMs: Math.max(halfRoundTripMs, timestampResolutionMs + schedulingAllowanceMs),
    config: Object.freeze({ timestampResolutionMs, schedulingAllowanceMs }),
  });
}

/**
 * Close a run after all observer output has drained. The returned bound keeps
 * the last accepted observer timestamp inside the same run even when the host
 * samples its local end clock before processing that final output chunk.
 */
export function anchorRunEndAtMs(hostEndAtMs: number, latestObserverAtMs: number, bound: ClockBound): number {
  const hostEnd = integer(hostEndAtMs, 'hostEndAtMs');
  const latestObserver = integer(latestObserverAtMs, 'latestObserverAtMs');
  integer(bound?.uncertaintyMs, 'uncertaintyMs');
  return Math.max(hostEnd, latestObserver + bound.uncertaintyMs);
}

/** Check a timestamp against a closed run using its frozen uncertainty bound. */
export function isWithinClockBound(atMs: number, startAtMs: number, endAtMs: number, bound: ClockBound): boolean {
  const at = integer(atMs, 'atMs');
  const start = integer(startAtMs, 'startAtMs');
  const end = integer(endAtMs, 'endAtMs');
  if (end < start) throw new RangeError('endAtMs must be >= startAtMs');
  const uncertainty = integer(bound?.uncertaintyMs, 'uncertaintyMs');
  return at >= start - uncertainty && at <= end + uncertainty;
}
