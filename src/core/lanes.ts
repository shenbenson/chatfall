interface Lane {
  spawn: number;
  /** px per ms */
  speed: number;
  width: number;
  /** When the previous comment's tail leaves the left edge. */
  exit: number;
}

/**
 * Analytic lane allocation. Duration and width fix a comment's speed at spawn, so whether two
 * comments ever touch can be decided once, with no per-frame collision checks.
 */
export class LaneAllocator {
  private lanes: (Lane | null)[] = [];

  configure(count: number): void {
    if (count !== this.lanes.length) this.lanes = new Array<Lane | null>(count).fill(null);
  }

  reset(): void {
    this.lanes.fill(null);
  }

  /** Moves lane timelines forward after the animations were paused for `ms`. */
  shift(ms: number): void {
    for (const lane of this.lanes) {
      if (lane) {
        lane.spawn += ms;
        lane.exit += ms;
      }
    }
  }

  /** Returns the topmost lane that fits and reserves it, or -1 if none does. */
  allocate(now: number, width: number, containerWidth: number, duration: number, gap: number): number {
    const speed = (containerWidth + width) / duration;
    for (let i = 0; i < this.lanes.length; i++) {
      const lane = this.lanes[i];
      if (lane && !fits(lane, now, speed, containerWidth, gap)) continue;
      this.lanes[i] = { spawn: now, speed, width, exit: now + duration };
      return i;
    }
    return -1;
  }
}

function fits(previous: Lane, now: number, speed: number, containerWidth: number, gap: number): boolean {
  if (now >= previous.exit) return true;
  // The previous tail must be fully on screen, with a gap, before the new head enters.
  if ((now - previous.spawn) * previous.speed < previous.width + gap) return false;
  // A faster comment closes the gap as it flies, and the gap is smallest when the previous tail exits.
  return speed <= previous.speed || now + (containerWidth - gap) / speed >= previous.exit;
}
