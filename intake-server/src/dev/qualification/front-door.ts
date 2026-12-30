import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { LOCAL_DESIGNATED_ORIGIN } from '#/inventory/transport.ts'
import { dockerPath, runner } from '../docker-cli.ts'
import { relay, type LostWrite, type Relay } from './relay.ts'
import { until } from './wait.ts'

/** A server answering in InvenTree's place, as one upgraded past what `/5` supports. */
export interface StandIn {
  port: number
  /** Every request it had that could write, as `METHOD /path`. */
  writes: string[]
  close(): Promise<void>
}

/** A release `/5` was never tested on. */
const NEXT_VERSION = { server: 'InvenTree', version: '1.8.0', apiVersion: 600 }

export async function standIn(port: number): Promise<StandIn> {
  const writes: string[] = []
  const server = createServer((request, response) => {
    if (request.method !== 'GET') {
      writes.push(`${request.method} ${request.url}`)
    }
    const root = request.method === 'GET' && request.url === '/api/'
    response.writeHead(root ? 200 : 503, { 'content-type': 'application/json' })
    response.end(JSON.stringify(root ? NEXT_VERSION : {}))
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: (server.address() as AddressInfo).port,
    writes,
    async close() {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    },
  }
}

/** The local stack's own proxy container, by the labels its compose file gives it. */
const PROXY = [
  'label=com.docker.compose.project=bench-inventree-dev',
  'label=com.docker.compose.service=inventree-proxy',
  'label=bench-intake.owner=inventree-dev',
]

export type Docker = (...args: string[]) => Promise<string>

const docker: Docker = async (...args) => runner(await dockerPath())(...args)

/** Whether InvenTree answers through its proxy. */
async function answers(origin: string = LOCAL_DESIGNATED_ORIGIN) {
  try {
    return (await fetch(`${origin}/api/`)).ok
  } catch {
    return false
  }
}

export interface FrontDoor {
  run?: Docker
  open?: () => Promise<StandIn>
  openRelay?: typeof relay
  answering?: (origin?: string) => Promise<boolean>
  say: (line: string) => void
}

const PORT = Number(new URL(LOCAL_DESIGNATED_ORIGIN).port)

async function proxyContainer(run: Docker) {
  const listed = await run('ps', ...PROXY.flatMap((label) => ['--filter', label]), '-q')
  const [container, ...others] = listed.split('\n').filter(Boolean)
  if (!container || others.length) {
    throw new Error('local_inventree_proxy_not_found')
  }
  return container
}

/**
 * Has `open`'s server answer at the local InvenTree's address while `work` runs, then puts the
 * stack's proxy back whatever happened. Only the proxy stops: InvenTree and its data are left alone.
 */
async function inPlaceOfProxy<Server extends { close(): Promise<void> }>(
  container: string,
  { run = docker, answering = answers, say }: FrontDoor,
  open: () => Promise<Server>,
  work: (server: Server) => Promise<void>,
) {
  say(
    `  stopping the local InvenTree's proxy for this check; docker start ${container} restores it`,
  )
  let server: Server | undefined
  try {
    await run('stop', container)
    server = await open()
    await work(server)
  } finally {
    try {
      await server?.close()
    } finally {
      await run('start', container)
      await until('InvenTree answering again', () => answering(), Boolean)
    }
  }
}

export async function behindStandIn(door: FrontDoor, work: (server: StandIn) => Promise<void>) {
  const { run = docker, open = () => standIn(PORT) } = door
  await inPlaceOfProxy(await proxyContainer(run), door, open, work)
}

const CADDYFILE = resolve(import.meta.dirname, '../../../../tooling/inventree-dev/proxy/Caddyfile')

/** A second proxy of the stack's, on a port of its own, removed once it stops. */
async function startSecondProxy(run: Docker, container: string, name: string) {
  const [image, network] = (
    await run(
      'inspect',
      '--format',
      '{{.Config.Image}} {{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}',
      container,
    )
  )
    .trim()
    .split(' ')
  await run(
    'run',
    '--detach',
    '--rm',
    '--name',
    name,
    '--network',
    network!,
    '--publish',
    '127.0.0.1::80',
    '--volume',
    `${CADDYFILE}:/etc/caddy/Caddyfile:ro`,
    '--volume',
    'bench-inventree-dev-data:/var/www:ro',
    image!,
  )
}

/**
 * Has InvenTree answer through a relay that loses the first reply to each of `writes` while `work`
 * runs. The relay takes the proxy's address, and reaches InvenTree through a second proxy.
 */
export async function losingReplies(
  door: FrontDoor,
  writes: readonly LostWrite[],
  work: (server: Relay) => Promise<void>,
) {
  const { run = docker, openRelay = relay, answering = answers, say } = door
  const container = await proxyContainer(run)
  const second = `bench-qualification-proxy-${randomUUID().slice(0, 8)}`
  say(`  starting a second proxy for this check; docker stop ${second} removes it`)
  await startSecondProxy(run, container, second).catch(async (error: unknown) => {
    // Docker can fail after it has started the container.
    await run('stop', second).catch(() => undefined)
    throw error
  })
  try {
    const [, port] = /:(\d+)\s*$/.exec(await run('port', second, '80'))!
    const origin = `http://127.0.0.1:${port}`
    await until('the second proxy answering', () => answering(origin), Boolean)
    await inPlaceOfProxy(container, door, () => openRelay(PORT, origin, writes), work)
  } finally {
    await run('stop', second)
  }
}
