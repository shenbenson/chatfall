export class Stats {
  received = 0;
  shown = 0;
  deduped = 0;
  filtered = 0;
  dropped = 0;
  ignored = 0;
  moderated = 0;
  longTasks = 0;
  batches = 0;
  batchMsAvg = 0;
  batchMsMax = 0;
  private observer: PerformanceObserver | null = null;

  recordBatch(ms: number): void {
    this.batches++;
    this.batchMsAvg += (ms - this.batchMsAvg) * 0.05;
    if (ms > this.batchMsMax) this.batchMsMax = ms;
  }

  /** Long tasks include Twitch's own work, so this describes the page rather than just this extension. */
  observeLongTasks(): void {
    try {
      this.observer = new PerformanceObserver((list) => {
        this.longTasks += list.getEntries().length;
      });
      this.observer.observe({ entryTypes: ['longtask'] });
    } catch {
      this.observer = null;
    }
  }

  destroy(): void {
    this.observer?.disconnect();
  }
}
