import type {
  BookingsResponse, CancellationResponse, Hold, Payment, PaymentResult, SeatContext,
  Session, ShowFilters as TransportShowFilters, ShowsResponse, ShowType, User,
} from '@seathold/contracts'

export type {
  Booking, Hold, HoldStatus, Payment, PendingBooking, Seat, SeatContext, SeatPosition, SeatState,
  Session, Show, ShowType, Ticket, User,
} from '@seathold/contracts'

export type ShowFilters = Required<Omit<TransportShowFilters, 'type'>> & { type: ShowType | '' }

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
      return request<ShowsResponse>(`/shows${query.size ? `?${query}` : ''}`, { signal })
    },
    seats: (showId: string, signal?: AbortSignal, holdId?: string) =>
      request<SeatContext>(`/shows/${encodeURIComponent(showId)}/seats${holdId === undefined ? '' : `?holdId=${encodeURIComponent(holdId)}`}`, { signal }),
    acquire: (showId: string, seatIds: string[]) => post<Hold>('/holds', { showId, seatIds }),
    pay: (holdId: string, result: PaymentResult) =>
      post<Payment>(`/holds/${encodeURIComponent(holdId)}/pay`, { result }),
    cancelHold: (holdId: string) => post<CancellationResponse>(`/holds/${encodeURIComponent(holdId)}/cancel`, {}),
    bookings: (signal?: AbortSignal) => request<BookingsResponse>('/me/bookings', { signal }),
  }
}

export type Api = ReturnType<typeof createApi>
