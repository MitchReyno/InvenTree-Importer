import websocket from '@fastify/websocket'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import type { WebSocket } from 'ws'
import {
  LIVE_PROTOCOL,
  validate,
  type LiveCursorDto,
  type LiveFrameDto,
  type LiveSubscribeDto,
} from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { authorizeLive } from '#/api/server.ts'
import { bootstrap, type DevConfig } from '#/config.ts'
import { requestRecorder } from '#/events/request-recorder.ts'
import { projectHeads } from './projection.service.ts'
import {
  PROJECTION_DEADLINE_MS,
  ProjectionAborted,
  projectionGate,
} from './projection-gate.service.ts'
import { sendLiveFrame } from './frames.ts'
import { log } from '#/events/log.ts'
import { clock, every } from '#/time/clock.ts'

const MAX_CONNECTIONS = 8
const READ_INTERVAL_MS = 1000
const HEARTBEAT_MS = 10000
const MAX_LIFETIME_MS = 5 * 60 * 1000

/**
 * Explicit web-only projection service. No worker, inventory transport or mutation closure.
 * `pool` serves projections only, so a stalled pass never holds a connection an HTTP read needs.
 */
export function registerLive(
  app: FastifyInstance,
  pool: Pool,
  config: DevConfig,
  historyId: string | undefined,
) {
  const configured = bootstrap(config).status === 'configured'
  const gate = projectionGate(pool)
  const sockets = new Set<WebSocket>()
  app.register(async (scope) => {
    await scope.register(websocket, { options: { maxPayload: 16384, perMessageDeflate: false } })
    // The plugin marks upgrades in its own `onRequest` hook, which runs before this one.
    scope.addHook('onRequest', async (request) => {
      if (isUpgrade(request)) {
        requestRecorder(request)?.markUpgradeCandidate()
      }
    })
    scope.get(
      '/api/v1/live',
      {
        websocket: true,
        preValidation: async (request, reply) => {
          if (
            request.headers.origin !== config.origin ||
            !configured ||
            sockets.size >= MAX_CONNECTIONS
          ) {
            return reply.code(403).send({
              code: 'live_unavailable',
              message: 'Live connection unavailable.',
              recovery: 'refresh',
              correlation_id: request.id,
            })
          }
        },
        // The plugin's handler takes the socket next, so the response stops deciding the record.
        preHandler: async (request) => {
          if (isUpgrade(request)) {
            requestRecorder(request)?.handedOff()
          }
        },
      },
      (socket, request) => {
        requestRecorder(request)?.accepted()
        if (sockets.size >= MAX_CONNECTIONS) {
          socket.terminate()
          return
        }
        sockets.add(socket)
        let subscribed = false
        let reading = false
        let alive = true
        let cursors: LiveCursorDto[] = []
        let truncated = false
        // The agent settings revision this socket's last pass read.
        let settingsRevision: string | undefined
        let stopHeartbeat: (() => void) | undefined
        let stopInterval: (() => void) | undefined
        // Aborts the pass in flight, if any, when the socket closes.
        let pending: AbortController | undefined
        const cancelAuthDeadline = clock.after(5000, () =>
          socket.close(1008, 'subscription_required'),
        )
        const cancelLifetime = clock.after(MAX_LIFETIME_MS, () =>
          socket.close(1012, 'refresh_connection'),
        )

        const send = (frame: LiveFrameDto) => sendLiveFrame(socket, frame)

        const read = async (initial: boolean) => {
          if (reading || socket.readyState !== socket.OPEN) {
            return
          }
          reading = true
          const pass = new AbortController()
          pending = pass
          // The socket closes at the deadline, without waiting for the pass to clean up.
          const cancelDeadline = clock.after(PROJECTION_DEADLINE_MS, () => {
            pass.abort(new ProjectionAborted('deadline'))
            socket.close(1012, 'projection_deadline')
          })
          try {
            const state = await gate.pass(pass.signal, (client, signal) =>
              projectHeads(client, config, cursors, signal),
            )
            if (pass.signal.aborted || socket.readyState !== socket.OPEN) {
              return
            }
            const previous = new Map(cursors.map((cursor) => [cursor.stream_id, cursor.sequence]))
            const current = new Set(state.heads.map((head) => head.stream_id))
            const streamAdded = state.heads.some((head) => !previous.has(head.stream_id))
            const streamRemoved = cursors.some((cursor) => !current.has(cursor.stream_id))
            // A head below the cursor this socket last sent can't be a `changed` frame: the
            // browser treats the lower head in a `ready` as a restored history for its batch.
            const headRegressed = state.heads.some((head) => {
              const sent = previous.get(head.stream_id)
              return sent !== undefined && BigInt(head.sequence) < BigInt(sent)
            })
            const replaced =
              initial ||
              state.truncated !== truncated ||
              streamAdded ||
              streamRemoved ||
              headRegressed
            if (replaced) {
              send({
                type: 'ready',
                protocol: LIVE_PROTOCOL,
                cursors: state.heads.map(({ stream_id, sequence, batch_id }) => ({
                  stream_id,
                  sequence,
                  batch_id,
                })),
                truncated: state.truncated,
                ...(historyId ? { history_id: historyId } : {}),
              })
            } else {
              for (const head of state.heads) {
                if (previous.get(head.stream_id) !== head.sequence) {
                  // This server sends no progress yet, so no window's status is covered.
                  send({
                    type: 'changed',
                    protocol: LIVE_PROTOCOL,
                    batch_id: head.batch_id,
                    stream_id: head.stream_id,
                    sequence: head.sequence,
                    reset: head.reset,
                    topics: head.topics,
                    progress_count: 0,
                    status_covered: false,
                  })
                }
              }
            }
            // A `ready` already makes the browser read everything again.
            if (!replaced && state.settingsRevision !== settingsRevision) {
              send({
                type: 'agent_settings',
                protocol: LIVE_PROTOCOL,
                revision: state.settingsRevision,
              })
            }
            settingsRevision = state.settingsRevision
            cursors = state.heads.map(({ stream_id, sequence }) => ({ stream_id, sequence }))
            truncated = state.truncated
            if (initial) {
              stopHeartbeat = every(HEARTBEAT_MS, () => {
                if (!alive || socket.readyState !== socket.OPEN) {
                  socket.terminate()
                  return
                }
                alive = false
                socket.ping()
                send({ type: 'heartbeat', protocol: LIVE_PROTOCOL })
              })
            }
          } catch (error) {
            const reason =
              error instanceof ProjectionAborted && error.reason === 'deadline'
                ? 'projection_deadline'
                : 'projection_unavailable'
            // A pass the closing socket aborted is not a fault; anything else is absorbed here.
            if (!(error instanceof ProjectionAborted && error.reason === 'closed')) {
              log.warn({ event: 'live_socket_closed', reason, error })
            }
            socket.close(1012, reason)
          } finally {
            cancelDeadline()
            pending = undefined
            reading = false
          }
        }

        socket.on('pong', () => {
          alive = true
        })
        socket.on('message', (bytes, binary) => {
          if (subscribed || binary) {
            socket.close(1008, 'invalid_subscription')
            return
          }
          subscribed = true
          try {
            const value = strictJson(bytes.toString())
            if (
              value &&
              typeof value === 'object' &&
              'protocol' in value &&
              value.protocol !== LIVE_PROTOCOL
            ) {
              socket.close(1002, 'version_mismatch')
              return
            }
            validate('LiveSubscribe', value)
            const subscription = value as LiveSubscribeDto
            if (
              !authorizeLive(app, subscription.csrf_token) ||
              new Set(subscription.cursors.map((cursor) => cursor.stream_id)).size !==
                subscription.cursors.length
            ) {
              socket.close(1008, 'subscription_refused')
              return
            }
            cancelAuthDeadline()
            cursors = subscription.cursors
            void read(true)
            stopInterval = every(READ_INTERVAL_MS, () => {
              void read(false)
            })
          } catch {
            socket.close(1008, 'invalid_subscription')
          }
        })

        const cleanup = () => {
          cancelAuthDeadline()
          cancelLifetime()
          stopHeartbeat?.()
          stopInterval?.()
          pending?.abort(new ProjectionAborted('closed'))
          sockets.delete(socket)
        }

        socket.on('close', cleanup)
        // A socket error ends only this subscriber. The upgrade's record was already written, and
        // @fastify/websocket logs the error itself.
        socket.on('error', () => {
          socket.terminate()
          cleanup()
        })
      },
    )
    scope.addHook('preClose', async () => {
      for (const socket of sockets) {
        socket.terminate()
      }
    })
  })
}

/** Only a GET is handed to the WebSocket handler; the plugin answers a HEAD as plain HTTP. */
function isUpgrade(request: FastifyRequest) {
  return request.ws && request.method === 'GET'
}
