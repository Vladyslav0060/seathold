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
