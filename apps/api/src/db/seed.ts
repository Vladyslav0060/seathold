import { randomBytes, scryptSync } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Clock } from '../clock.js'
import { writeTransaction } from './database.js'

// Stored format for T03: scrypt:<hex salt>:<hex 64-byte derived key>.
function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex')
  return `scrypt:${salt}:${scryptSync(password, salt, 64).toString('hex')}`
}

export function seed(db: DatabaseSync, clock: Clock): void {
  writeTransaction(db, () => {
    if (db.prepare("SELECT id FROM seed_runs WHERE id = 'demo-v1'").get()) return

    const user = db.prepare('INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)')
    user.run('user-alice', 'alice@example.com', hashPassword('AliceDemo123!'))
    user.run('user-bob', 'bob@example.com', hashPassword('BobDemo123!'))
    db.prepare('INSERT INTO venues (id, name) VALUES (?, ?)').run('venue-1', 'Demo Hall')
    const seat = db.prepare('INSERT INTO seats (id, venue_id, row_number, seat_number) VALUES (?, ?, ?, ?)')
    for (let row = 1; row <= 10; row++) {
      for (let number = 1; number <= 10; number++) {
        seat.run(`seat-${row}-${number}`, 'venue-1', row, number)
      }
    }

    const now = clock.now()
    const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    const catalogue = [
      { type: 'concert', name: 'Evening Concert' },
      { type: 'theatre', name: 'Stage Stories' },
      { type: 'sport', name: 'Sports Match' },
      { type: 'concert', name: 'Evening Concert' },
      { type: 'theatre', name: 'Stage Stories' },
      { type: 'stand-up', name: 'Comedy Night' },
    ] as const
    const cities = ['Warsaw', 'Krakow', 'Gdansk', 'Wroclaw', 'Poznan']
    const show = db.prepare('INSERT INTO shows (id, venue_id, name, type, city, starts_at) VALUES (?, ?, ?, ?, ?, ?)')
    const layout = db.prepare('INSERT INTO show_seats (show_id, seat_id, venue_id) SELECT ?, id, venue_id FROM seats WHERE venue_id = ? ORDER BY row_number, seat_number')
    for (let index = 0; index < 50; index++) {
      const id = `show-${String(index + 1).padStart(2, '0')}`
      // Days 1..30 after the initial UTC date, at 19:00 UTC.
      const startsAt = day + (1 + index % 30) * 86_400_000 + 19 * 3_600_000
      const event = catalogue[index % catalogue.length]
      show.run(id, 'venue-1', `${event.name} ${index + 1}`, event.type, cities[index % 5], startsAt)
      layout.run(id, 'venue-1')
    }
    db.prepare("INSERT INTO seed_runs (id) VALUES ('demo-v1')").run()
  })
}
