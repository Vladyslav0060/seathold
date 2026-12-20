import { useCallback, useEffect, useState } from 'react'
import { errorMessage } from '@/lib/api'

export function useRemote<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{
    load: typeof load; revision: number; data: T | null; error: string
  } | null>(null)
  const reload = useCallback(() => {
    setRevision(value => value + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal).then(result => {
      if (!controller.signal.aborted) setResult({ load, revision, data: result, error: '' })
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ load, revision, data: null, error: errorMessage(error) })
    })
    return () => controller.abort()
  }, [load, revision])

  const current = result?.load === load && result.revision === revision ? result : null
  return { data: current?.data ?? null, error: current?.error ?? '', loading: !current, reload }
}
