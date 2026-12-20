// A server timestamp sampled in the response anchors the timer to the browser's monotonic clock.
export function holdDeadline(expiresAt: string, serverNow: string, receivedAt: number) {
  return receivedAt + (Date.parse(expiresAt) - Date.parse(serverNow))
}

export function remainingSeconds(deadline: number, now: number) {
  return Math.max(0, Math.ceil((deadline - now) / 1000))
}

// Browser timers accept a signed 32-bit delay. Longer holds are scheduled in chunks.
export function timeoutDelay(deadline: number, now: number) {
  return Math.min(2_147_483_647, Math.max(0, deadline - now))
}
