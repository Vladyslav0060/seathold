export interface Clock {
  now(): Date
}

export const systemClock: Clock = { now: () => new Date() }

export class FakeClock implements Clock {
  private timestamp: number

  constructor(initial: Date) {
    this.timestamp = initial.getTime()
  }

  now(): Date {
    return new Date(this.timestamp)
  }

  advance(milliseconds: number): void {
    this.timestamp += milliseconds
  }
}
