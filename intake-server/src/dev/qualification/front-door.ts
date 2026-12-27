import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { LOCAL_DESIGNATED_ORIGIN } from '#/inventory/transport.ts'
import { dockerPath, runner } from '../docker-cli.ts'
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
async function answers() {
  try {
    return (await fetch(`${LOCAL_DESIGNATED_ORIGIN}/api/`)).ok
  } catch {
    return false
  }
}

export interface FrontDoor {
  run?: Docker
  open?: () => Promise<StandIn>
  answering?: () => Promise<boolean>
  say: (line: string) => void
}

/**
 * Has the stand-in answer at the local InvenTree's address while `work` runs, then puts the stack's
 * proxy back whatever happened. Only the proxy stops: InvenTree and its data are left alone.
 */
export async function behindStandIn(
  {
    run = docker,
    open = () => standIn(Number(new URL(LOCAL_DESIGNATED_ORIGIN).port)),
    answering = answers,
    say,
  }: FrontDoor,
  work: (server: StandIn) => Promise<void>,
) {
  const listed = await run('ps', ...PROXY.flatMap((label) => ['--filter', label]), '-q')
  const [container, ...others] = listed.split('\n').filter(Boolean)
  if (!container || others.length) {
    throw new Error('local_inventree_proxy_not_found')
  }
  say(
    `  stopping the local InvenTree's proxy for this check; docker start ${container} restores it`,
  )
  let server: StandIn | undefined
  try {
    await run('stop', container)
    server = await open()
    await work(server)
  } finally {
    try {
      await server?.close()
    } finally {
      await run('start', container)
      await until('InvenTree answering again', answering, (value) => value)
    }
  }
}
