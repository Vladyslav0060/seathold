import { describe, expect, it, vi } from 'vitest'
import { holdDeadline, remainingSeconds, timeoutDelay } from './hold-time'

describe('server hold countdown', () => {
  it('uses the server clock even when the browser wall clock is far ahead or behind', () => {
    const serverNow = '2030-01-01T12:00:00.000Z'
    const expiry = '2030-01-01T12:05:00.000Z'
    const wallClock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(expiry) + 600_000)
    try {
      const deadline = holdDeadline(expiry, serverNow, 500)
      expect(remainingSeconds(deadline, 500)).toBe(300)
      wallClock.mockReturnValue(Date.parse(serverNow) - 600_000)
      expect(remainingSeconds(deadline, 300_499)).toBe(1)
      expect(remainingSeconds(deadline, 300_500)).toBe(0)
      expect(remainingSeconds(deadline, 301_000)).toBe(0)
    } finally { wallClock.mockRestore() }
  })

  it('caps timeout delays for long holds and keeps the remaining delay precise', () => {
    expect(timeoutDelay(3_000_000_000, 0)).toBe(2_147_483_647)
    expect(timeoutDelay(3_000_000_000, 2_147_483_647)).toBe(852_516_353)
    expect(timeoutDelay(5000, 4999.5)).toBe(0.5)
    expect(timeoutDelay(5000, 5001)).toBe(0)
  })

  it('re-anchors the countdown to the latest verification response', () => {
    const deadline = holdDeadline('2030-01-01T12:05:00.000Z', '2030-01-01T12:04:59.001Z', 4_000)
    expect(remainingSeconds(deadline, 4_000)).toBe(1)
    expect(remainingSeconds(deadline, 4_999)).toBe(0)
  })
})
