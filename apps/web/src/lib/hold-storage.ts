import type { Hold } from './api'

export function holdStorageKey(userId: string, showId: string) {
  return `seathold.hold.${userId}.${showId}`
}

export function readHold(key: string): Hold | null {
  try {
    const hold = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Hold | null
    return hold && typeof hold.id === 'string' && Array.isArray(hold.seatIds) && Number.isFinite(Date.parse(hold.expiresAt)) ? hold : null
  } catch { return null }
}

export function clearStoredHold(userId: string, showId: string, holdId: string) {
  const key = holdStorageKey(userId, showId)
  if (readHold(key)?.id === holdId) sessionStorage.removeItem(key)
}

const holdChanges = 'seathold.hold-changes'

export function notifyHoldChanged(userId: string, holdId: string) {
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(holdChanges)
  channel.postMessage({ userId, holdId })
  channel.close()
}

export function watchHoldChanges(userId: string, onChange: (holdId: string) => void) {
  if (typeof BroadcastChannel === 'undefined') return () => {}
  const channel = new BroadcastChannel(holdChanges)
  channel.onmessage = ({ data }) => {
    if (data?.userId === userId && typeof data.holdId === 'string') onChange(data.holdId)
  }
  return () => channel.close()
}
