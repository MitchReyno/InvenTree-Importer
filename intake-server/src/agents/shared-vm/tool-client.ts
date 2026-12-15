import { once } from 'node:events'
import { connect } from 'node:net'

import { discardLog, type EventLog } from '#/events/log.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'

import { evidenceRequest } from './evidence-request.ts'
import { Frames, guestEvidenceReplyLimit } from './frames.ts'
import type { TurnCredential } from './lane-binding.ts'
import type { nativeTurn } from './native-turn.ts'
import { awaitTrailer, RAW_OUTPUT_FIELD, remainingMs, trailerSource } from './raw-output-trailer.ts'
import { dropReporter, readWorkerFrame, turnEndError } from './turn-end.ts'

/** Whether this image's tool worker and supervisor were launched to negotiate the trailer. */
export function rawOutputHandshake(env: NodeJS.ProcessEnv = process.env) {
  return env.INTAKE_VM_RAW_OUTPUT_HANDSHAKE === '1'
}

/** Where the tool container's worker listens (`tool-worker.ts`). */
export const TOOL_WORKER_SOCKET = '/run/turn/worker.sock'

/**
 * The supervisor's side of a tool turn, relaying the worker at `socketPath`. The worker can use
 * only the coordinator operations of its assigned turn. A field the worker's end drops is logged
 * to `log`.
 */
export function isolatedToolTurnAt(
  socketPath: string,
  credential: TurnCredential,
  log: EventLog = discardLog(),
): typeof nativeTurn {
  const reportDrop = dropReporter(log)
  return async (context, opening, request) => {
    context.signal.throwIfAborted()
    const socket = connect({ path: socketPath, signal: context.signal })
    const selection = context.manifest.agent
    // Offered only under the launcher's handshake, for a turn whose guest keeps a record.
    const trailer =
      context.rawOutput && selection && rawOutputHandshake() ? context.rawOutput : undefined
    // Set once the trailer reader owns the connection; nothing here closes it after that.
    let handedOff = false
    try {
      await once(socket, 'connect')
      const frames = new Frames(socket)

      const handOff = () => {
        if (!trailer || !selection) {
          return
        }
        handedOff = true
        trailer.collect(
          trailerSource(
            selection.provider,
            () =>
              awaitTrailer({
                frames,
                socket,
                route: selection,
                hop: 'worker',
                cutoff: trailer.cutoff,
                signal: trailer.discarded,
              }),
            socket,
            trailer.discarded,
            trailer.cutoff,
          ),
        )
      }

      await frames.send({
        credential,
        manifest: context.manifest,
        identity: context.identity,
        opening,
        ...(trailer ? { [RAW_OUTPUT_FIELD]: { cutoff_ms: remainingMs(trailer.cutoff) } } : {}),
      })
      for (;;) {
        const message = await frames.read().catch(() => {
          throw new ResearchReapPendingError()
        })
        const end = readWorkerFrame(message, context.manifest.agent?.provider, reportDrop)
        if (end?.outcome === 'done') {
          handOff()
          return
        }
        if (end) {
          handOff()
          throw turnEndError(end)
        }
        const body = message.request
        if (
          !body ||
          typeof body !== 'object' ||
          Array.isArray(body) ||
          !Object.keys(body).every((key) =>
            [
              'releaseId',
              'mcp',
              'nextDelivery',
              'provider',
              'sentEffort',
              'progress',
              'version',
              'delivered',
            ].includes(key),
          )
        ) {
          throw new Error('tool_worker_refused')
        }
        const operation = body as Record<string, unknown>
        await frames.send(
          await request(operation),
          evidenceRequest(operation.mcp) ? guestEvidenceReplyLimit : undefined,
        )
      }
    } finally {
      if (!handedOff) {
        socket.destroy()
      }
    }
  }
}
