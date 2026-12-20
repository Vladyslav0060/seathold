import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { Show, ShowFilters } from '@seathold/contracts'

export function listShows(db: DatabaseSync, filters: ShowFilters): Show[] {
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
    ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY starts_at, id`)
    .all(...values) as (Omit<Show, 'startsAt'> & { starts_at: number })[]
  return rows.map(({ starts_at, ...show }) => ({ ...show, startsAt: new Date(starts_at).toISOString() }))
}
