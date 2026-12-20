const showDate = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
})

export function formatDate(value: string) {
  return `${showDate.format(new Date(value))} UTC`
}

export function seatLabel(seat: { rowNumber: number; seatNumber: number }) {
  return `Row ${seat.rowNumber}, seat ${seat.seatNumber}`
}

export function formatCountdown(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
