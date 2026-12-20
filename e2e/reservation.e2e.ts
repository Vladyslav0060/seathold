import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { Hold, Session } from '@seathold/contracts'

const users = {
  alice: { email: 'alice@example.com', password: 'AliceDemo123!' },
  bob: { email: 'bob@example.com', password: 'BobDemo123!' },
}
type Buyer = keyof typeof users

async function login(page: Page, buyer: Buyer) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(users[buyer].email)
  await page.getByLabel('Password').fill(users[buyer].password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('50 shows found')).toBeVisible()
}

async function token(request: APIRequestContext, buyer: Buyer) {
  const response = await request.post('/api/auth/login', { data: users[buyer] })
  expect(response.ok()).toBeTruthy()
  return (await response.json() as Session).token
}

async function reserve(request: APIRequestContext, ownerToken: string, showId: string, seatIds: string[]) {
  const response = await request.post('/api/holds', {
    data: { showId, seatIds },
    headers: { Authorization: `Bearer ${ownerToken}` },
  })
  expect(response.status()).toBe(201)
  return await response.json() as Hold
}

function seat(page: Page, number: number, state: string) {
  return page.getByRole('button', { name: `Row 1, seat ${number}, ${state}`, exact: true })
}

const paySuccess = (page: Page) => page.getByRole('button', { name: 'Simulate successful payment' })
const payFailure = (page: Page) => page.getByRole('button', { name: 'Simulate failed payment' })
const bookings = (page: Page) => page.getByRole('link', { name: 'My Bookings', exact: true })

test('filters all required show types and presents a mobile seat layout', async ({ page }) => {
  await login(page, 'alice')
  const type = page.getByLabel('Type', { exact: true })
  await expect(type.locator('option')).toHaveText(['All types', 'Concert', 'Theatre', 'Sport', 'Stand-up'])
  for (const category of ['concert', 'theatre', 'sport', 'stand-up']) {
    await type.selectOption(category)
    const response = page.waitForResponse(response => response.url().includes(`/api/shows?type=${category}`) && response.ok())
    await page.getByRole('button', { name: 'Apply filters' }).click()
    const payload = await (await response).json()
    expect(payload.shows.length).toBeGreaterThan(0)
    expect(payload.shows.every((show: { type: string }) => show.type === category)).toBeTruthy()
    await expect(page.getByText(`${payload.shows.length} shows found`)).toBeVisible()
  }
  await page.goto('/shows/show-01')
  await expect(page.getByRole('button', { name: /^Row \d+, seat \d+, Available$/ })).toHaveCount(100)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
})

test('recovers a committed hold after response loss and reload without downloading unrelated data', async ({ page }) => {
  await login(page, 'alice')
  const calls: string[] = []
  page.on('request', request => { if (request.url().includes('/api/')) calls.push(new URL(request.url()).pathname) })
  await page.goto('/shows/show-02')
  await expect(seat(page, 1, 'Available')).toBeVisible()
  let committed = false
  await page.route('**/api/holds', async route => {
    const response = await route.fetch()
    committed = response.status() === 201
    await route.abort()
  }, { times: 1 })
  await seat(page, 1, 'Available').click()
  await page.getByRole('button', { name: 'Hold 1 seat' }).click()
  await expect(paySuccess(page)).toBeEnabled()
  expect(committed).toBeTruthy()
  await expect(seat(page, 1, 'Held by you')).toBeVisible()
  await page.reload()
  await expect(paySuccess(page)).toBeEnabled()
  await payFailure(page).click()
  await expect(page.getByText('Payment failed.', { exact: false })).toBeVisible()
  await expect(paySuccess(page)).toBeEnabled()
  expect(calls).not.toContain('/api/shows')
  expect(calls).not.toContain('/api/me/bookings')
  await paySuccess(page).click()
  await expect(page.getByText('Payment successful.', { exact: false })).toBeVisible()
  await bookings(page).click()
  await expect(page.getByRole('heading', { name: 'Confirmed bookings' })).toBeVisible()
  await page.getByRole('button', { name: /reveal QR-code/ }).first().click()
  await expect(page.getByRole('dialog').getByText('Your ticket')).toBeVisible()
})

test('resumes a selected server hold in a fresh session and isolates another buyer', async ({ page, request, browser }) => {
  const aliceToken = await token(request, 'alice')
  const first = await reserve(request, aliceToken, 'show-03', ['seat-1-1'])
  const second = await reserve(request, aliceToken, 'show-03', ['seat-1-2'])
  await login(page, 'alice')
  await page.goto('/shows/show-03')
  await expect(page.getByRole('button', { name: 'Resume checkout' })).toHaveCount(2)
  await expect(paySuccess(page)).toHaveCount(0)
  await bookings(page).click()
  await expect(page.getByRole('link', { name: 'Resume checkout' })).toHaveCount(2)
  await page.locator(`a[href*="holdId=${second.id}"]`).click()
  await expect(paySuccess(page)).toBeEnabled()
  await expect(page).toHaveURL(new RegExp(`holdId=${second.id}`))
  await paySuccess(page).click()
  await expect(page.getByText('Payment successful.', { exact: false })).toBeVisible()
  const otherContext = await browser.newContext()
  try {
    const other = await otherContext.newPage()
    await login(other, 'bob')
    await other.goto(`/shows/show-03?holdId=${first.id}`)
    await expect(seat(other, 1, 'Held by someone else')).toBeVisible()
    await expect(paySuccess(other)).toHaveCount(0)
    await expect(seat(other, 2, 'Sold')).toBeVisible()
  } finally { await otherContext.close() }
})

test('reconciles cancellation and expiry from the server', async ({ page, request, browser }) => {
  const aliceToken = await token(request, 'alice')
  const hold = await reserve(request, aliceToken, 'show-04', ['seat-1-4'])
  await login(page, 'alice')
  await page.goto(`/shows/show-04?holdId=${hold.id}`)
  await expect(paySuccess(page)).toBeEnabled()
  const secondPage = await page.context().newPage()
  try {
    await login(secondPage, 'alice')
    await bookings(secondPage).click()
    const reservation = secondPage.locator('[data-slot="card"]').filter({ has: secondPage.locator(`a[href*="holdId=${hold.id}"]`) })
    const cancellation = reservation.getByRole('button', { name: 'Cancel reservation', exact: true })
    await cancellation.click()
    await secondPage.getByRole('alertdialog').getByRole('button', { name: 'Cancel reservation', exact: true }).click()
    await expect(secondPage.getByText('Reservation cancelled.', { exact: false })).toBeVisible()
    await expect(seat(page, 4, 'Available')).toBeVisible()
    await expect(paySuccess(page)).toHaveCount(0)
  } finally { await secondPage.close() }
  const bobContext = await browser.newContext()
  try {
    const bob = await bobContext.newPage()
    await login(bob, 'bob')
    await bob.goto('/shows/show-04')
    await seat(bob, 4, 'Available').click()
    await bob.getByRole('button', { name: 'Hold 1 seat' }).click()
    await expect(paySuccess(bob)).toBeEnabled()
    await expect(seat(bob, 4, 'Available')).toBeVisible({ timeout: 25_000 })
    await expect(paySuccess(bob)).toHaveCount(0)
  } finally { await bobContext.close() }
})

test('retains a copied checkout URL through sign-in and ignores another hold’s delayed payment result', async ({ page, request }) => {
  const aliceToken = await token(request, 'alice')
  const first = await reserve(request, aliceToken, 'show-05', ['seat-1-1'])
  const second = await reserve(request, aliceToken, 'show-05', ['seat-1-2'])
  await page.goto(`/shows/show-05?holdId=${first.id}`)
  await page.getByLabel('Email').fill(users.alice.email)
  await page.getByLabel('Password').fill(users.alice.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(new RegExp(`holdId=${first.id}`))
  await expect(paySuccess(page)).toBeEnabled()
  // Retain a same-show history entry before the chooser replaces the current URL.
  await page.evaluate(() => history.pushState(history.state, '', location.href))
  await page.getByRole('button', { name: 'Resume checkout' }).click()
  await expect(page).toHaveURL(new RegExp(`holdId=${second.id}`))

  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  let responseReady!: () => void
  const received = new Promise<void>(resolve => { responseReady = resolve })
  await page.route(`**/api/holds/${second.id}/pay`, async route => {
    const response = await route.fetch()
    responseReady()
    await delayed
    await route.fulfill({ response })
  }, { times: 1 })
  try {
    await payFailure(page).click()
    await received
    await page.evaluate(() => history.back())
    await expect(page).toHaveURL(new RegExp(`holdId=${first.id}`))
  } finally { release() }
  await expect(paySuccess(page)).toBeEnabled()
  await expect(page.getByText('Payment failed.', { exact: false })).toHaveCount(0)
  await paySuccess(page).click()
  await expect(page.getByText('Payment successful.', { exact: false })).toBeVisible()
})

test('a subsequent acquisition conflict is visible after a successful checkout', async ({ page, request }) => {
  await login(page, 'alice')
  await page.goto('/shows/show-06')
  await seat(page, 1, 'Available').click()
  await page.getByRole('button', { name: 'Hold 1 seat' }).click()
  await paySuccess(page).click()
  await expect(page.getByText('Payment successful.', { exact: false })).toBeVisible()
  await seat(page, 2, 'Available').click()
  await reserve(request, await token(request, 'bob'), 'show-06', ['seat-1-2'])
  await page.getByRole('button', { name: 'Hold 1 seat' }).click()
  await expect(page.getByText('Some of your selected seats are no longer available.', { exact: false })).toBeVisible()
  await expect(page.getByText('Payment successful.', { exact: false })).toHaveCount(0)
  await expect(seat(page, 2, 'Held by someone else')).toBeVisible()
})
