// A server timestamp sampled in the response anchors the timer to the browser's monotonic clock.
export function holdDeadline(expiresAt: string, serverNow: string, receivedAt: number) {
  return receivedAt + (Date.parse(expiresAt) - Date.parse(serverNow))
}

export function remainingSeconds(deadline: number, now: number) {
  return Math.max(0, Math.ceil((deadline - now) / 1000))
}
