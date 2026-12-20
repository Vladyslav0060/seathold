export type User = { id: string; email: string }
export type Session = { token: string; expiresAt: string; user: User }
export type Show = { id: string; name: string; type: string; city: string; startsAt: string }
export type ShowFilters = { search: string; type: string; city: string; dateFrom: string; dateTo: string }
export type SeatPosition = { id: string; rowNumber: number; seatNumber: number }
export type Ticket = SeatPosition & { qrPayload: string | null }
export type SeatState = 'available' | 'held_by_me' | 'held_by_other' | 'sold'
export type Seat = SeatPosition & { state: SeatState }
export type Hold = { id: string; showId: string; seatIds: string[]; expiresAt: string }
export type Booking = {
  id: string; holdId: string; status: 'confirmed'; bookedAt: string; show: Show; seats: Ticket[]
}
export type PendingBooking = {
  id: string; holdId: string; status: 'pending'; createdAt: string; expiresAt: string; show: Show; seats: SeatPosition[]
}
export type Payment = { result: 'failure' } | { result: 'success'; booking: Booking }

export class ApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.'
}

export function createApi(token?: string, onUnauthorized?: () => void) {
  async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const headers = new Headers(options.headers)
    if (options.body) headers.set('Content-Type', 'application/json')
    if (token) headers.set('Authorization', `Bearer ${token}`)
    const response = await fetch(`/api${path}`, { ...options, headers })
    if (!response.ok) {
      const body = await response.json().catch(() => null)
      if (response.status === 401 && token) onUnauthorized?.()
      throw new ApiError(response.status, body?.error?.code ?? 'REQUEST_FAILED',
        body?.error?.message ?? 'Request failed. Please try again.')
    }
    return response.json() as Promise<T>
  }

  function post<T>(path: string, body: unknown) {
    return request<T>(path, { method: 'POST', body: JSON.stringify(body) })
  }

  return {
    login: (email: string, password: string) => post<Session>('/auth/login', { email, password }),
    me: (signal?: AbortSignal) => request<User>('/me', { signal }),
    shows: (filters?: ShowFilters, signal?: AbortSignal) => {
      const query = new URLSearchParams()
      for (const [key, value] of Object.entries(filters ?? {})) {
        if (value.trim()) query.set(key, value.trim())
      }
      return request<{ shows: Show[] }>(`/shows${query.size ? `?${query}` : ''}`, { signal })
    },
    seats: (showId: string, signal?: AbortSignal) =>
      request<{ seats: Seat[] }>(`/shows/${encodeURIComponent(showId)}/seats`, { signal }),
    acquire: (showId: string, seatIds: string[]) => post<Hold>('/holds', { showId, seatIds }),
    pay: (holdId: string, result: 'success' | 'failure') =>
      post<Payment>(`/holds/${encodeURIComponent(holdId)}/pay`, { result }),
    cancelHold: (holdId: string) => post<{ holdId: string; status: 'cancelled' }>(`/holds/${encodeURIComponent(holdId)}/cancel`, {}),
    bookings: (signal?: AbortSignal) => request<{ bookings: (Booking | PendingBooking)[]; serverNow: string }>('/me/bookings', { signal }),
  }
}

export type Api = ReturnType<typeof createApi>
