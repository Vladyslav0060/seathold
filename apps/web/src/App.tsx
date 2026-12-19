import { Link, Navigate, Route, Routes } from 'react-router'
import { Button } from '@/components/ui/button'

function App() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-6 py-12">
      <Routes>
        <Route path="/" element={
          <>
            <h1 className="text-4xl font-semibold tracking-tight">SeatHold Lite</h1>
            <Button asChild className="self-start">
              <Link to="/about">About SeatHold</Link>
            </Button>
          </>
        } />
        <Route path="/about" element={
          <>
            <h1 className="text-3xl font-semibold tracking-tight">About SeatHold</h1>
            <p className="text-muted-foreground">Show discovery and seat reservations.</p>
            <Button asChild variant="outline" className="self-start">
              <Link to="/">Back to home</Link>
            </Button>
          </>
        } />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </main>
  )
}

export default App
