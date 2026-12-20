import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from './app.js'
import { FakeClock } from './clock.js'
import { openDatabase } from './db/database.js'
import { migrate } from './db/schema.js'
import { seed } from './db/seed.js'

let db: DatabaseSync
let clock: FakeClock
let app: ReturnType<typeof createApp>
beforeEach(() => {
  db = openDatabase(':memory:')
  clock = new FakeClock(new Date('2026-01-01T12:00:00Z'))
  migrate(db)
  seed(db, clock)
  app = createApp({ db, clock })
})
afterEach(() => db.close())
const login = (email = 'alice@example.com', password = 'AliceDemo123!') =>
  request(app).post('/auth/login').send({ email, password })

describe('health and authentication', () => {
  it('reports health', async () => {
    const response = await request(app).get('/health')
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ status: 'ok' })
  })
  it.each([
    ['ALICE@example.com', 'AliceDemo123!', 'user-alice'],
    ['bob@example.com', 'BobDemo123!', 'user-bob'],
  ])('authenticates %s and derives identity', async (email, password, id) => {
    const response = await login(email, password)
    expect(response.status).toBe(200)
    expect(response.body.token).toMatch(/^[a-f0-9]{64}$/)
    expect(response.body.expiresAt).toBe('2026-01-02T12:00:00.000Z')
    const me = await request(app).get('/me').auth(response.body.token, { type: 'bearer' })
    expect(me.status).toBe(200)
    expect(me.body).toEqual({ id, email: email.toLowerCase() })
    const stored = db.prepare('SELECT * FROM sessions').get()!
    expect(stored.token_hash).not.toBe(response.body.token)
    expect(JSON.stringify(stored)).not.toContain(response.body.token)
  })
  it('returns indistinguishable errors for unknown users and wrong passwords', async () => {
    const wrong = await login('alice@example.com', 'wrong')
    const unknown = await login('unknown@example.com', 'wrong')
    expect(wrong.status).toBe(401)
    expect(unknown.status).toBe(401)
    expect(unknown.body).toEqual(wrong.body)
    expect(db.prepare('SELECT count(*) AS count FROM sessions').get()?.count).toBe(0)
  })
  it.each([undefined, 'Bearer invalid', `Bearer ${'a'.repeat(64)}`, 'Basic abc'])('rejects invalid authorization %s', async header => {
    const call = request(app).get('/me')
    if (header) call.set('Authorization', header)
    expect((await call).status).toBe(401)
  })
  it('expires exactly at expiresAt using the injected clock', async () => {
    const { body } = await login()
    clock.advance(86_400_000 - 1)
    expect((await request(app).get('/me').auth(body.token, { type: 'bearer' })).status).toBe(200)
    clock.advance(1)
    expect((await request(app).get('/me').auth(body.token, { type: 'bearer' })).status).toBe(401)
  })
  it('rejects identity injection in bodies and queries', async () => {
    expect((await request(app).post('/auth/login').send({ email: 'alice@example.com', password: 'AliceDemo123!', userId: 'user-bob' })).status).toBe(400)
    const { body } = await login()
    expect((await request(app).get('/me?userId=user-bob').auth(body.token, { type: 'bearer' })).status).toBe(400)
    expect((await request(app).get('/me').auth(body.token, { type: 'bearer' }).send({ userId: 'user-bob' })).status).toBe(400)
  })
  it.each([{}, { email: 'bad', password: 'x' }, { email: 'alice@example.com', password: '' }])('validates login %j', async body => {
    expect((await request(app).post('/auth/login').send(body)).status).toBe(400)
  })
  it('returns JSON errors for malformed JSON', async () => {
    const response = await request(app).post('/auth/login').set('Content-Type', 'application/json').send('{')
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('INVALID_INPUT')
  })
  it.each([
    '/shows/%E0%A4%A/seats',
    '/shows/%ZZ/seats',
    '/shows?search=%',
    '/shows?search=%C3%28',
  ])('rejects malformed URL %s as invalid input', async url => {
    const response = await request(app).get(url)
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('INVALID_INPUT')
  })
  it.each([
    ['Content-Type', 'application/json; charset=iso-8859-1'],
    ['Content-Type', 'application/json; charset=utf-invalid'],
    ['Content-Encoding', 'unsupported'],
  ])('rejects unsupported request %s %s', async (header, value) => {
    const response = await request(app).post('/auth/login').type('json').set(header, value).send('{}')
    expect(response.status).toBe(415)
    expect(response.body.error.code).toBe('UNSUPPORTED_ENCODING')
  })
  it('preserves the body size limit for JSON and other content types', async () => {
    for (const type of ['application/json', 'text/plain']) {
      const response = await request(app).post('/auth/login').type(type).send('x'.repeat(16_385))
      expect(response.status).toBe(413)
      expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE')
    }
  })
  it('rejects unexpected GET bodies, including empty JSON objects and non-JSON input', async () => {
    const { body } = await login()
    for (const path of ['/health', '/shows', '/me', '/shows/show-01/seats', '/me/bookings']) {
      for (const [type, content] of [['application/json', '{}'], ['text/plain', 'not empty']]) {
        const response = await request(app).get(path).auth(body.token, { type: 'bearer' }).type(type).send(content)
        expect(response.status).toBe(400)
        expect(response.body.error.code).toBe('INVALID_INPUT')
      }
    }
  })
  it('preserves usable sessions when the database is reopened', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'seathold-auth-'))
    let persisted = openDatabase(join(directory, 'test.sqlite'))
    try {
      migrate(persisted)
      seed(persisted, clock)
      const first = createApp({ db: persisted, clock })
      const response = await request(first).post('/auth/login').send({ email: 'alice@example.com', password: 'AliceDemo123!' })
      expect(response.status).toBe(200)
      persisted.close()
      persisted = openDatabase(join(directory, 'test.sqlite'))
      migrate(persisted)
      const me = await request(createApp({ db: persisted, clock })).get('/me').auth(response.body.token, { type: 'bearer' })
      expect(me.status).toBe(200)
      expect(me.body.id).toBe('user-alice')
    } finally {
      persisted.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe('GET /shows', () => {
  beforeEach(() => {
    // Independent fixtures, including both sides of UTC day boundaries.
    db.exec('DELETE FROM show_seats; DELETE FROM shows;')
    const insert = db.prepare('INSERT INTO shows (id, venue_id, name, type, city, starts_at) VALUES (?, ?, ?, ?, ?, ?)')
    for (const [id, name, type, city, startsAt] of [
      ['a', 'Evening Concert', 'concert', 'Warsaw', '2026-02-01T23:59:59.999Z'],
      ['b', 'Evening Concert 100%_live', 'concert', 'Warsaw', '2026-02-02T00:00:00.000Z'],
      ['c', 'Stage Stories', 'theatre', 'Krakow', '2026-02-02T23:59:59.999Z'],
      ['d', 'Match Night', 'sport', 'Warsaw', '2026-02-03T00:00:00.000Z'],
      ['e', 'Another concert', 'concert', 'Gdansk', '2026-02-02T00:00:00.000Z'],
      ['f', 'Comedy Night', 'stand-up', 'Poznan', '2026-02-03T19:00:00.000Z'],
    ]) insert.run(id, 'venue-1', name, type, city, Date.parse(startsAt))
  })
  it.each([
    [{}, ['a', 'b', 'e', 'c', 'd', 'f']],
    [{ search: 'eVENing' }, ['a', 'b']],
    [{ type: 'concert' }, ['a', 'b', 'e']],
    [{ type: 'theatre' }, ['c']],
    [{ type: 'sport' }, ['d']],
    [{ type: 'stand-up' }, ['f']],
    [{ city: 'Warsaw' }, ['a', 'b', 'd']],
    [{ city: 'warsaw' }, []],
    [{ dateFrom: '2026-02-02', dateTo: '2026-02-02' }, ['b', 'e', 'c']],
    [{ dateFrom: '2026-02-02' }, ['b', 'e', 'c', 'd', 'f']],
    [{ dateTo: '2026-02-02' }, ['a', 'b', 'e', 'c']],
    [{ search: 'evening', type: 'concert', city: 'Warsaw', dateFrom: '2026-02-02', dateTo: '2026-02-02' }, ['b']],
    [{ search: '%_' }, ['b']],
    [{ search: "' OR 1=1 --" }, []],
    [{ search: 'absent' }, []],
  ])('filters %j', async (query, ids) => {
    const response = await request(app).get('/shows').query(query)
    expect(response.status).toBe(200)
    expect(response.body.shows.map((show: { id: string }) => show.id)).toEqual(ids)
    if (ids.length) expect(response.body.shows[0]).toEqual(expect.objectContaining({ startsAt: expect.stringMatching(/Z$/) }))
  })
  it.each([
    'type=opera', 'dateFrom=2026-02-30', 'dateTo=not-a-date',
    'dateFrom=2026-03-01&dateTo=2026-02-01', 'type=concert&type=sport', 'type=cinema',
    'userId=user-alice', 'search=', 'dateFrom=2026-02-02T00:00:00Z',
  ])('rejects invalid query %s', async query => {
    const response = await request(app).get(`/shows?${query}`)
    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('INVALID_INPUT')
  })
})
