import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = mkdtempSync(join(tmpdir(), 'seathold-e2e-'))
const child = spawn(process.execPath, [fileURLToPath(new URL('../node_modules/@playwright/test/cli.js', import.meta.url)), 'test', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: {
    ...process.env,
    DATABASE_PATH: join(directory, 'test.sqlite'),
    PORT: process.env.E2E_API_PORT ?? '43621',
    WEB_PORT: process.env.E2E_WEB_PORT ?? '43622',
    HOLD_DURATION_SECONDS: '15',
  },
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal))
}
child.on('error', error => {
  console.error(error)
  process.exitCode = 1
})
child.on('close', (code, signal) => {
  rmSync(directory, { recursive: true, force: true })
  process.exitCode = code ?? (signal ? 1 : 0)
})
