import { createApp } from './app.js'
import { systemClock } from './clock.js'
import { databasePath, openDatabase } from './db/database.js'
import { migrate } from './db/schema.js'

const db = openDatabase(databasePath())
try {
  migrate(db)
} catch (error) {
  db.close()
  throw error
}
const app = createApp({
  db, clock: systemClock,
  holdDurationSeconds: Number(process.env.HOLD_DURATION_SECONDS ?? 300),
})
const port = Number(process.env.PORT ?? 3000)
const server = app.listen(port, () => {
  console.log(`SeatHold API listening on http://localhost:${port}`)
})
server.on('error', error => {
  db.close()
  console.error(error)
  process.exitCode = 1
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.close(() => {
    db.close()
    process.exit(0)
  }))
}
