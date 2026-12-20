const holdChanges = 'seathold.hold-changes'

export function notifyHoldChanged(userId: string, showId: string) {
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(holdChanges)
  channel.postMessage({ userId, showId })
  channel.close()
}

export function watchHoldChanges(userId: string, onChange: (showId: string) => void) {
  if (typeof BroadcastChannel === 'undefined') return () => {}
  const channel = new BroadcastChannel(holdChanges)
  channel.onmessage = ({ data }) => {
    if (data?.userId === userId && typeof data.showId === 'string') onChange(data.showId)
  }
  return () => channel.close()
}
