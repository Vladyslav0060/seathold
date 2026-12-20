import { execFile } from 'node:child_process'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const run = promisify(execFile)
const script = fileURLToPath(new URL('../scripts/check-dev-ports.mjs', import.meta.url))

function checkPorts(apiPort: number, webPort: number) {
  return run(process.execPath, [script], {
    env: { ...process.env, PORT: String(apiPort), WEB_PORT: String(webPort) },
    timeout: 5000,
  })
}

describe('development port preflight', () => {
  for (const host of ['127.0.0.1', '::1']) {
    it(`rejects a listener on ${host}`, async ({ skip }) => {
      const server = createServer()
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, host, resolve)
        })
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (host === '::1' && (code === 'EAFNOSUPPORT' || code === 'EADDRNOTAVAIL')) {
          skip()
          return
        }
        throw error
      }

      try {
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('Expected a TCP listener')
        const otherPort = address.port === 5173 ? 3000 : 5173
        await expect(checkPorts(address.port, otherPort)).rejects.toMatchObject({
          stderr: expect.stringContaining(`API port ${address.port} is unavailable`),
        })
      } finally {
        await new Promise<void>((resolve, reject) => {
          server.close(error => error ? reject(error) : resolve())
        })
      }
    })
  }

  it('rejects invalid and overlapping port configurations', async () => {
    await expect(checkPorts(0, 5173)).rejects.toMatchObject({
      stderr: expect.stringContaining('PORT must be an integer'),
    })
    await expect(checkPorts(3000, 0)).rejects.toMatchObject({
      stderr: expect.stringContaining('WEB_PORT must be an integer'),
    })
    await expect(checkPorts(5173, 5173)).rejects.toMatchObject({
      stderr: expect.stringContaining('conflicts with the frontend port'),
    })
  })
})
