import { createServer } from 'node:net'

const apiPort = Number(process.env.PORT ?? 3000)
const webPort = Number(process.env.WEB_PORT ?? 5173)

for (const [name, port] of [['PORT', apiPort], ['WEB_PORT', webPort]]) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be an integer between 1 and 65535`)
  }
}
if (apiPort === webPort) {
  throw new Error(`API PORT conflicts with the frontend port ${webPort}`)
}

async function checkPort(port, name, host) {
  const server = createServer()
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen({ port, host, ipv6Only: host.includes(':') }, resolve)
    })
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
    })
  } catch (error) {
    // IPv4-only systems may not have an IPv6 listener available.
    if (host.includes(':') && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) return
    throw new Error(`${name} port ${port} is unavailable: ${error.message}`, { cause: error })
  }
}

// On some systems, wildcard binds can coexist with listeners on specific loopback addresses.
for (const [name, port] of [['API', apiPort], ['Frontend', webPort]]) {
  for (const host of ['127.0.0.1', '::1', '0.0.0.0', '::']) {
    await checkPort(port, name, host)
  }
}
console.log(`Development ports are available: API ${apiPort}, frontend ${webPort}`)
