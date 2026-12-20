export type User = { id: string; email: string }
export type Session = { token: string; expiresAt: string; user: User }
export type ShowType = 'concert' | 'theatre' | 'sport' | 'stand-up'
export type Show = { id: string; name: string; type: ShowType; city: string; startsAt: string }
export type ShowFilters = { search?: string; type?: ShowType; city?: string; dateFrom?: string; dateTo?: string }
export type ShowsResponse = { shows: Show[] }
export type SeatPosition = { id: string; rowNumber: number; seatNumber: number }
export type Ticket = SeatPosition & { qrPayload: string | null }
export type SeatState = 'available' | 'held_by_me' | 'held_by_other' | 'sold'
export type Seat = SeatPosition & { state: SeatState }
export type Hold = { id: string; showId: string; seatIds: string[]; expiresAt: string }
export type HoldStatus = 'active' | 'expired' | 'confirmed' | 'cancelled'
export type SeatContext = {
  show: Show
  seats: Seat[]
  activeHolds: Hold[]
  serverNow: string
  selectedHoldStatus: HoldStatus | null
}
export type CancellationResponse = { holdId: string; status: 'cancelled' }
export type Booking = {
  id: string; holdId: string; status: 'confirmed'; bookedAt: string; show: Show; seats: Ticket[]
}
export type PendingBooking = {
  id: string; holdId: string; status: 'pending'; createdAt: string; expiresAt: string; show: Show; seats: SeatPosition[]
}
export type BookingsResponse = { bookings: (Booking | PendingBooking)[]; serverNow: string }
export type PaymentResult = 'success' | 'failure'
export type Payment = { result: 'failure' } | { result: 'success'; booking: Booking }
