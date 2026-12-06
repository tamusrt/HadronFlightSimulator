// Race timing: countdown, ordered checkpoints, splits and finish. Pure logic
// (no DOM); main.js feeds it the CG position every plant tick.
//
// A checkpoint is a vertical rectangle: centre c (pad north, west), crossing
// direction dir, half-width half (along the ground, across dir) and a height
// band lo..hi for the CG. It counts when the CG crosses the plane in the
// right direction inside the rectangle, and only when it is the next one.

export const COUNTDOWN = 3; // [s]

export class Race {
  constructor(course, best = null) {
    this.course = course;
    this.best = best; // [s]
    this.reset();
  }

  reset() {
    this.state = 'READY'; // READY, COUNTDOWN, RUNNING, FINISHED, DNF
    this.goTime = null;
    this.next = 0;
    this.splits = [];
    this.finishTime = null;
    this.reason = null;
    this.prev = null;
  }

  get checkpoints() {
    return this.course.checkpoints;
  }

  get nextCheckpoint() {
    return this.state === 'FINISHED' || this.state === 'DNF' ? null : this.checkpoints[this.next] ?? null;
  }

  /** Start the countdown (from the pad). */
  arm(time) {
    if (this.state !== 'READY') return false;
    this.state = 'COUNTDOWN';
    this.goTime = time + COUNTDOWN;
    return true;
  }

  /** Seconds left in the countdown, or elapsed race time. */
  countdownLeft(time) {
    return this.state === 'COUNTDOWN' ? Math.max(0, this.goTime - time) : 0;
  }

  elapsed(time) {
    if (this.state === 'RUNNING') return time - this.goTime;
    if (this.state === 'FINISHED') return this.finishTime;
    if (this.state === 'DNF') return this.dnfTime ?? 0;
    return 0;
  }

  dnf(reason, time) {
    if (this.state !== 'RUNNING' && this.state !== 'COUNTDOWN') return;
    this.dnfTime = this.state === 'RUNNING' ? time - this.goTime : 0;
    this.state = 'DNF';
    this.reason = reason;
  }

  /**
   * One plant tick. pos: CG [up, north, west]. Returns events:
   * { type: 'go' } | { type: 'gate', index, split, label } | { type: 'finish', time, best, record }
   */
  update(time, pos) {
    const events = [];
    const p = [pos[0], pos[1], pos[2]];
    if (this.state === 'COUNTDOWN' && time >= this.goTime) {
      this.state = 'RUNNING';
      events.push({ type: 'go' });
    }
    if (this.state === 'RUNNING' && this.prev) {
      const cp = this.checkpoints[this.next];
      if (cp && crosses(cp, this.prev, p)) {
        const split = time - this.goTime;
        this.splits.push(split);
        this.next++;
        if (this.next >= this.checkpoints.length) {
          this.state = 'FINISHED';
          this.finishTime = split;
          const record = this.best === null || split < this.best;
          if (record) this.best = split;
          events.push({ type: 'finish', time: split, best: this.best, record });
        } else {
          events.push({ type: 'gate', index: cp.index, split, label: cp.label });
        }
      }
    }
    this.prev = p;
    return events;
  }
}

/** Did the segment a -> b (pad [up, north, west]) pass through checkpoint cp? */
export function crosses(cp, a, b) {
  const d = cp.dir;
  const s0 = (a[1] - cp.c[0]) * d[0] + (a[2] - cp.c[1]) * d[1];
  const s1 = (b[1] - cp.c[0]) * d[0] + (b[2] - cp.c[1]) * d[1];
  if (!(s0 < 0 && s1 >= 0)) return false;
  const t = s0 / (s0 - s1);
  const up = a[0] + (b[0] - a[0]) * t;
  const n = a[1] + (b[1] - a[1]) * t - cp.c[0];
  const w = a[2] + (b[2] - a[2]) * t - cp.c[1];
  const lateral = -n * d[1] + w * d[0];
  return Math.abs(lateral) <= cp.half && up >= cp.lo && up <= cp.hi;
}

export function formatTime(t) {
  if (t === null || t === undefined) return '—';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}
