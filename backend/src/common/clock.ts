/** Injectable time source so time-dependent rules (past slots, same-day check-in) are testable. */
export const CLOCK = Symbol('CLOCK');

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
