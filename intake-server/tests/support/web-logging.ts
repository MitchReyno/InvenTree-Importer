import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { FastifyInstance } from 'fastify'
import { createServer, LISTEN_TEXT } from '#/api/server.ts'
import { devConfig, type DevConfig } from '#/config.ts'
import { recordingLog, type RecordingLog } from '#/events/log.ts'
import { clientLevel } from './client-level.ts'
import { startLogCapture } from './logs.ts'

/**
 * A configured web API whose `log` holds every record it writes, in order: those the server, the
 * request recorder and Fastify write through the process's logger, and those a route still
 * writes to the logger it was passed. Capturing stops when the app closes. `extend` adds routes
 * before it listens.
 */
export async function loggedServer(
  extend: (app: FastifyInstance, log: RecordingLog, config: DevConfig) => void | Promise<void>,
) {
  const config = devConfig({
    INTAKE_DEV_API_KEY: 'synthetic-web-logging-key',
    INTAKE_CREDENTIAL_REF: 'fixture',
  })
  const log = recordingLog()
  const capture = startLogCapture({ into: log })
  const app = createServer(config, { mediaEnabled: false }, log)
  app.addHook('onClose', async () => capture.stop())
  await extend(app, log, config)
  await app.listen({ host: '127.0.0.1', port: 0, ...LISTEN_TEXT })
  const port = (app.server.address() as AddressInfo).port
  const host = new URL(config.origin).host
  const csrf = (await send(port, host, { path: '/api/v1/bootstrap' })).json().csrf_token as string
  return {
    app,
    log,
    port,
    host,
    origin: config.origin,
    /** Headers a current browser sends with a command. */
    commandHeaders: {
      ...clientLevel,
      origin: config.origin,
      'x-intake-csrf': csrf,
      'content-type': 'application/json',
    },
    send: (options: SendOptions) => send(port, host, options),
  }
}

export interface SendOptions {
  path: string
  method?: string
  headers?: Record<string, string>
  body?: string
}

export interface SentResponse {
  status: number
  headers: IncomingHttpHeaders
  text: string
  json: () => Record<string, unknown>
}

/** One request on its own connection, with the Host header the server's origin names. */
export function send(port: number, host: string, options: SendOptions) {
  return new Promise<SentResponse>((resolve, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: options.path,
        method: options.method ?? 'GET',
        headers: { host, ...options.headers },
        agent: false,
      },
      (response) => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => {
          text += chunk
        })
        response.on('end', () =>
          resolve({
            status: response.statusCode!,
            headers: response.headers,
            text,
            json: () => JSON.parse(text) as Record<string, unknown>,
          }),
        )
      },
    )
    request.on('error', reject)
    request.end(options.body)
  })
}

/** Waits until `check` holds, polling briefly; the recorder writes on socket events. */
export async function until(check: () => boolean, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('condition_not_reached')
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
