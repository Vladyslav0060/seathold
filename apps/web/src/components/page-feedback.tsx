import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

export function ErrorNotice({ message, retry }: { message: string; retry?: () => void }) {
  return <Alert variant="destructive" role="alert">
    <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
      {message}
      {retry && <Button variant="outline" onClick={retry}>Try again</Button>}
    </AlertDescription>
  </Alert>
}

export function LoadingCards() {
  return <div role="status" aria-label="Loading" className="grid gap-3">
    {[1, 2, 3].map(item => <Skeleton className="h-28 w-full" key={item} />)}
  </div>
}
