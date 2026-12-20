import express, { type ErrorRequestHandler, type RequestHandler } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { Clock } from './clock.js'
import { createAuth } from './auth.js'
import { listShows, showFilters } from './shows.js'
import { createHolds, HoldError } from './holds.js'
import { createBookings, CheckoutError } from './bookings.js'

const credentials = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(1).max(1024),
})
const emptyQuery = z.strictObject({})
const emptyBody = z.union([emptyQuery, z.undefined(), z.instanceof(Buffer).refine(body => body.length === 0)])
const identifier = z.string().min(1).max(200).refine(value => value.trim() === value)
const holdInput = z.strictObject({
  showId: identifier,
  seatIds: z.array(identifier).min(1).max(100)
    .refine(ids => new Set(ids).size === ids.length, 'Seat IDs must be unique'),
})
const paymentInput = z.strictObject({ result: z.enum(['success', 'failure']) })

export function createApp({ db, clock, holdDurationSeconds }: {
  db: DatabaseSync; clock: Clock; holdDurationSeconds?: number
}) {
  const app = express()
  const auth = createAuth(db, clock)
  const holds = createHolds(db, clock, holdDurationSeconds)
  const bookings = createBookings(db, clock)
  app.disable('x-powered-by')
  app.set('query parser', 'simple')
  app.use(express.json({ limit: '16kb' }))
  app.get('/health', (_request, response) => response.json({ status: 'ok' }))

  const requireAuth: RequestHandler = (request, response, next) => {
    response.set('Cache-Control', 'no-store')
    const user = auth.authenticate(request.get('authorization'))
    if (!user) {
      response.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Valid authentication required' } })
      return
    }
    response.locals.user = user
    next()
  }
  app.post('/auth/login', async (request, response) => {
    const input = credentials.parse(request.body)
    emptyQuery.parse(request.query)
    const session = await auth.login(input.email, input.password)
    response.set('Cache-Control', 'no-store')
    if (!session) {
      response.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } })
      return
    }
    response.json(session)
  })
  app.get('/me', requireAuth, (request, response) => {
    emptyQuery.parse(request.query)
    if (request.body !== undefined) emptyQuery.parse(request.body)
    response.set('Cache-Control', 'no-store').json(response.locals.user)
  })
  app.get('/shows', (request, response) => {
    response.json({ shows: listShows(db, showFilters.parse(request.query)) })
  })
  app.get('/shows/:showId/seats', requireAuth, (request, response) => {
    emptyQuery.parse(request.query)
    if (request.body !== undefined) emptyQuery.parse(request.body)
    const showId = identifier.parse(request.params.showId)
    response.json({ seats: holds.listSeats(showId, response.locals.user.id) })
  })
  app.post('/holds', requireAuth, (request, response) => {
    emptyQuery.parse(request.query)
    const { showId, seatIds } = holdInput.parse(request.body)
    response.status(201).json(holds.acquire(showId, seatIds, response.locals.user.id))
  })
  app.post('/holds/:holdId/pay', requireAuth, (request, response) => {
    emptyQuery.parse(request.query)
    const holdId = identifier.parse(request.params.holdId)
    const { result } = paymentInput.parse(request.body)
    response.json(bookings.pay(holdId, response.locals.user.id, result))
  })
  app.post('/holds/:holdId/cancel', requireAuth, express.raw({ type: () => true, limit: '16kb' }), (request, response) => {
    emptyQuery.parse(request.query)
    emptyBody.parse(request.body)
    const holdId = identifier.parse(request.params.holdId)
    response.json(holds.cancel(holdId, response.locals.user.id))
  })
  app.get('/me/bookings', requireAuth, (request, response) => {
    emptyQuery.parse(request.query)
    if (request.body !== undefined) emptyQuery.parse(request.body)
    response.json(bookings.list(response.locals.user.id))
  })
  app.use((_request, response) => {
    response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } })
  })
  const errors: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error instanceof z.ZodError || error?.type === 'entity.parse.failed') {
      response.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Invalid request input' } })
    } else if (error?.type === 'entity.too.large') {
      response.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' } })
    } else if (error instanceof HoldError) {
      response.status(['SHOW_NOT_FOUND', 'HOLD_NOT_FOUND'].includes(error.code) ? 404 : 409)
        .json({ error: { code: error.code, message: error.message } })
    } else if (error instanceof CheckoutError) {
      response.status(error.code === 'HOLD_NOT_FOUND' ? 404 : 409)
        .json({ error: { code: error.code, message: error.message } })
    } else {
      console.error(error)
      response.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } })
    }
  }
  app.use(errors)
  return app
}
