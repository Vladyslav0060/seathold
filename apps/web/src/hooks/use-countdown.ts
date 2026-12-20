import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { remainingSeconds, timeoutDelay } from '@/lib/hold-time'

export function useCountdown(deadline: number) {
  const subscribe = useCallback((onChange: () => void) => {
    let timer: number
    function scheduleTick() {
      const remaining = deadline - performance.now()
      if (remaining <= 0) return
      // Update at the next displayed second, including the final fractional second.
      timer = window.setTimeout(tick, Math.max(1, remaining % 1000 || 1000))
    }
    function tick() {
      onChange()
      scheduleTick()
    }
    scheduleTick()
    return () => window.clearTimeout(timer)
  }, [deadline])
  const getSnapshot = useCallback(() => remainingSeconds(deadline, performance.now()), [deadline])
  return useSyncExternalStore(subscribe, getSnapshot)
}

// One page-level timeout verifies the next expiry without updating page state every second.
export function useExpiryRefresh(deadline: number | null, paused: boolean, reload: () => void) {
  useEffect(() => {
    if (paused || deadline === null) return
    const expiry = deadline
    let timer: number
    function schedule() {
      timer = window.setTimeout(verify, Math.ceil(timeoutDelay(expiry, performance.now())))
    }
    function verify() {
      if (performance.now() >= expiry) reload()
      else schedule()
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [deadline, paused, reload])
}
