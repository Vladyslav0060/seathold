import { createHash, randomBytes, scrypt as deriveKey, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { DatabaseSync } from 'node:sqlite'
import type { Session, User } from '@seathold/contracts'
import type { Clock } from './clock.js'

const scrypt = promisify(deriveKey)
const sessionLifetime = 24 * 60 * 60 * 1000
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex')
// Use the same password derivation cost for unknown users.
const dummyHash = `scrypt:${'0'.repeat(32)}:${'0'.repeat(128)}`

export function createAuth(db: DatabaseSync, clock: Clock) {
  return {
    async login(email: string, password: string): Promise<Session | null> {
      const user = db.prepare('SELECT id, email, password_hash FROM users WHERE email = ?')
        .get(email) as { id: string; email: string; password_hash: string } | undefined
      const [algorithm, salt, hash] = (user?.password_hash ?? dummyHash).split(':')
      if (algorithm !== 'scrypt' || !/^[a-f0-9]{32}$/.test(salt ?? '') || !/^[a-f0-9]{128}$/.test(hash ?? '')) {
        throw new Error('Invalid stored password format')
      }
      const derived = await scrypt(password, salt, 64) as Buffer
      const matches = timingSafeEqual(derived, Buffer.from(hash, 'hex'))
      if (!user || !matches) return null
      const token = randomBytes(32).toString('hex')
      const now = clock.now().getTime()
      const expiresAt = now + sessionLifetime
      db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(tokenHash(token), user.id, now, expiresAt)
      return { token, expiresAt: new Date(expiresAt).toISOString(), user: { id: user.id, email: user.email } }
    },
    authenticate(header: string | undefined): User | null | undefined {
      const match = /^Bearer ([a-f0-9]{64})$/.exec(header ?? '')
      if (!match) return null
      return db.prepare(`SELECT users.id, users.email FROM sessions
        JOIN users ON users.id = sessions.user_id
        WHERE token_hash = ? AND expires_at > ?`)
        .get(tokenHash(match[1]), clock.now().getTime()) as User | undefined
    },
  }
}
