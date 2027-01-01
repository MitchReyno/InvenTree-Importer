import websocket from '@fastify/websocket'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import type { WebSocket } from 'ws'
import { LIVE_PROTOCOL, type LiveFrameDto } from '@invimport/contracts'
import { LIVE_ROUTE, liveAuthority, refuseLive } from '#/api/server.ts'
import { bootstrap, type DevConfig } from '#/config.ts'
import { requestRecorder } from '#/events/request-recorder.ts'
import { projectHeads } from './projection.service.ts'
import {
  PROJECTION_DEADLINE_MS,
  ProjectionAborted,
  projectionGate,
} from './projection-gate.service.ts'
import { sendLiveFrame } from './frames.ts'
import { passFrames, sentAfter, type SentState } from './pass-frames.ts'
import { readSubscription } from './subscription.ts'
import { log } from '#/events/log.ts'
import { clock, every } from '#/time/clock.ts'

// TODO(#1754): shared by everyone signed in, so a few people can use them up.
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
      LIVE_ROUTE,
      {
        websocket: true,
        preValidation: async (request, reply) => {
          if (
            request.headers.origin !== config.origin ||
            !configured ||
            sockets.size >= MAX_CONNECTIONS
          ) {
            return refuseLive(reply, request.id)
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
        let sent: SentState = { cursors: [], truncated: false, settingsRevision: undefined }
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

        const stillAllowed = async () => {
          const allowed = await liveAuthority(app)
            .stillAllowed(request)
            .catch(() => false)
          if (!allowed) {
            socket.close(1012, 'access_changed')
          }
          return allowed
        }

        /** A heartbeat, unless the session has ended or lost access since the last one. */
        const beat = async () => {
          if (await stillAllowed()) {
            send({ type: 'heartbeat', protocol: LIVE_PROTOCOL })
          }
        }

        /** The first pass. The session may have ended between the upgrade and the subscription. */
        const begin = async () => {
          if (!(await stillAllowed()) || socket.readyState !== socket.OPEN) {
            return
          }
          void read(true)
          stopInterval = every(READ_INTERVAL_MS, () => {
            void read(false)
          })
        }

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
              projectHeads(client, config, sent.cursors, signal),
            )
            if (pass.signal.aborted || socket.readyState !== socket.OPEN) {
              return
            }
            for (const frame of passFrames(sent, state, { initial, historyId })) {
              send(frame)
            }
            sent = sentAfter(state)
            if (initial) {
              stopHeartbeat = every(HEARTBEAT_MS, () => {
                if (!alive || socket.readyState !== socket.OPEN) {
                  socket.terminate()
                  return
                }
                alive = false
                socket.ping()
                void beat()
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
          const subscription = readSubscription(bytes.toString(), (token) =>
            liveAuthority(app).authorized(request, token),
          )
          if (!subscription.accepted) {
            socket.close(subscription.code, subscription.reason)
            return
          }
          cancelAuthDeadline()
          sent = { ...sent, cursors: subscription.cursors }
          void begin()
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
