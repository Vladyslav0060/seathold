import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { z } from 'zod'

const day = z.iso.date().refine(value => {
  const timestamp = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
}, 'Invalid calendar date')
export const showFilters = z.strictObject({
  search: z.string().trim().min(1).max(200).optional(),
  type: z.enum(['concert', 'theatre', 'cinema']).optional(),
  city: z.string().trim().min(1).max(200).optional(),
  dateFrom: day.optional(),
  dateTo: day.optional(),
}).refine(value => !value.dateFrom || !value.dateTo || value.dateFrom <= value.dateTo,
  'dateFrom must not exceed dateTo')

export function listShows(db: DatabaseSync, filters: z.infer<typeof showFilters>) {
  const clauses: string[] = []
  const values: SQLInputValue[] = []
  if (filters.search) {
    clauses.push("name LIKE ? ESCAPE '\\'")
    values.push(`%${filters.search.replace(/[\\%_]/g, '\\$&')}%`)
  }
  for (const field of ['type', 'city'] as const) {
    if (filters[field]) { clauses.push(`${field} = ?`); values.push(filters[field]) }
  }
  if (filters.dateFrom) {
    clauses.push('starts_at >= ?'); values.push(Date.parse(`${filters.dateFrom}T00:00:00.000Z`))
  }
  if (filters.dateTo) {
    clauses.push('starts_at < ?'); values.push(Date.parse(`${filters.dateTo}T00:00:00.000Z`) + 86_400_000)
  }
  const rows = db.prepare(`SELECT id, name, type, city, starts_at FROM shows
    ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY starts_at, id`).all(...values)
  return rows.map(({ starts_at, ...show }) => ({ ...show, startsAt: new Date(starts_at as number).toISOString() }))
}
