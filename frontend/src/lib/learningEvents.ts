import {randomUuid} from './uuid.ts';
export type LearningEvent = {
  event_id: string;
  revision: number;
  active_seconds: number;
  ranges: [number, number][];
  last_position: number;
  confirm: boolean;
};

export class LearningEvents {
  private pending: LearningEvent | null = null;
  private savedPosition: number | null = null;
  private tail: Promise<void> = Promise.resolve();
  private scheduled = 0;
  private seconds = 0;
  private ranges: [number, number][] = [];
  private confirmationRequested = false;
  private readonly revision: number;
  private readonly send: (event: LearningEvent) => Promise<void>;
  private readonly newId: () => string;

  constructor(revision: number, send: (event: LearningEvent) => Promise<void>, newId: () => string = () => randomUuid()) {
    this.revision = revision;
    this.send = send;
    this.newId = newId;
  }

  addSeconds(seconds: number) {
    this.seconds = Math.min(30, this.seconds + seconds);
  }

  addRange(from: number, to: number) {
    const last = this.ranges[this.ranges.length - 1];
    if (last && Math.abs(last[1] - from) < 0.1 && to > last[1]) last[1] = to;
    else if (this.ranges.length < 32) this.ranges.push([from, to]);
  }

  flush(position: number, confirm = false, final = false): Promise<void> {
    if (confirm) this.confirmationRequested = true;
    if (this.scheduled && !confirm && !final) return Promise.resolve();
    this.scheduled++;
    const task = this.tail.then(async () => {
      if (this.pending) {
        const previous = this.pending;
        await this.send(previous);
        this.savedPosition = previous.last_position;
        this.pending = null;
        if (previous.confirm && confirm) this.confirmationRequested = false;
      }
      if (!this.confirmationRequested && !this.seconds && !this.ranges.length && this.savedPosition === position) return;
      this.pending = {
        event_id: this.newId(), revision: this.revision,
        active_seconds: this.seconds, ranges: this.ranges,
        last_position: position, confirm: this.confirmationRequested,
      };
      this.seconds = 0;
      this.ranges = [];
      this.confirmationRequested = false;
      await this.send(this.pending);
      this.savedPosition = position;
      this.pending = null;
    }).finally(() => { this.scheduled--; });
    this.tail = task.catch(() => {});
    return task;
  }
}
