import { clock } from '#/time/clock.ts'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Level } from './catalogue.ts'
import { log, withLogContext, type EventLog } from './log.ts'

/** What a request's ending is decided by: its HTTP response, or, once handed off, its socket. */
type Mode = 'http' | 'upgrade_candidate' | 'handed_off'

/** One request's once-only record, fed by every way the request can end. */
export interface RequestRecorder {
  /** The live route's socket plugin has marked this request as an upgrade. */
  markUpgradeCandidate(): void
  /**
   * The socket plugin is about to take the request's socket (called just before its handler
   * hijacks the reply); from here the response no longer decides anything.
   */
  handedOff(): void
  /** The live handler received the socket: the upgrade was accepted. */
  accepted(): void
}

export interface RecorderEvents {
  completed: 'request_completed' | 'tool_request_completed'
  aborted: 'request_aborted' | 'tool_request_aborted'
}

const recorders = new WeakMap<FastifyRequest, RequestRecorder>()

/** The recorder for a request, when the recorder hook saw it. */
export function requestRecorder(request: FastifyRequest): RequestRecorder | undefined {
  return recorders.get(request)
}

/**
 * Gives every request that reaches `onRequest` exactly one terminal classification, written subject
 * to its level, and runs the rest of the request with its ID on every record written below it.
 * Register it before any other `onRequest` hook, so a request a guard refuses is still recorded.
 * A request Fastify answers before `onRequest`, such as the drain-time 503, has no recorder and
 * no record. The recorder gives the ID itself, since a response can end outside the request's
 * context.
 */
export function installRequestRecorder(
  app: FastifyInstance,
  _log: EventLog,
  options: {
    quietRoutes?: ReadonlySet<string>
    /** A request only a catch-all route answered, recorded as unmatched (null route). */
    unmatched?: (request: FastifyRequest) => boolean
    events?: RecorderEvents
  } = {},
) {
  const quiet = options.quietRoutes ?? new Set<string>()
  const events = options.events ?? { completed: 'request_completed', aborted: 'request_aborted' }
  app.addHook('onRequest', (request, reply, done) => {
    const started = clock.now()
    const route = options.unmatched?.(request) ? null : (request.routeOptions.url ?? null)
    const level: Level = route !== null && quiet.has(route) ? 'debug' : 'info'
    let mode: Mode = 'http'
    let written = false
    let stopWatching: (() => void) | undefined

    const base = () => ({
      request_id: request.id,
      method: request.method,
      route,
      duration_ms: Math.round(clock.now() - started),
    })

    const once = (write: () => void) => {
      if (!written) {
        written = true
        write()
      }
    }

    // A refused upgrade's answer, if any, is written by `ws` straight to the socket, where the
    // recorder cannot see its status, so its record has none.
    const completed = (status: number | null, upgradeRefused = false) =>
      once(() =>
        log[level]({
          event: events.completed,
          ...base(),
          ...(status === null ? {} : { status }),
          ...(upgradeRefused ? { upgrade_refused: true } : {}),
        }),
      )

    const aborted = () => once(() => log[level]({ event: events.aborted, ...base() }))

    const response = reply.raw
    response.on('finish', () => {
      if (mode !== 'handed_off') {
        completed(response.statusCode)
      }
    })
    response.on('close', () => {
      if (mode === 'handed_off') {
        return
      }
      if (response.writableFinished) {
        completed(response.statusCode)
      } else {
        aborted()
      }
    })

    recorders.set(request, {
      markUpgradeCandidate() {
        if (mode !== 'http') {
          return
        }
        mode = 'upgrade_candidate'
        stopWatching = watchUpgradeSocket(request, () => {
          if (mode === 'upgrade_candidate') {
            aborted()
          }
        })
      },
      handedOff() {
        if (mode !== 'upgrade_candidate') {
          return
        }
        stopWatching?.()
        mode = 'handed_off'
        request.raw.socket.once('close', () => completed(null, true))
      },
      accepted() {
        completed(101)
      },
    })
    // TODO(#946): a timer or socket first started inside this context keeps the request's ID.
    withLogContext({ request_id: request.id }, done)
  })
}

/**
 * Node leaves an upgrade socket unread until a reader takes it, so a client that leaves before
 * handoff is otherwise seen only once the socket plugin reads it. A `readable` listener buffers
 * without consuming, so the plugin later reads every byte; an empty buffer at end of stream means
 * the client left. The HTTP server allows half-open sockets, so the end is acted on here.
 */
function watchUpgradeSocket(request: FastifyRequest, left: () => void) {
  const socket = request.raw.socket

  const peek = () => {
    if (socket.readableLength === 0) {
      socket.read(0)
    }
  }

  const ended = () => {
    left()
    socket.destroy()
  }

  socket.on('readable', peek)
  socket.once('end', ended)
  return () => {
    socket.removeListener('readable', peek)
    socket.removeListener('end', ended)
  }
}
