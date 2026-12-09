import type { Duplex } from 'node:stream'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { Frames } from './frames.ts'
import { workerFailure, workerFrame } from './turn-end.ts'

/**
 * Runs the tool worker's turn on its supervisor's connection, sends the frame for how the turn
 * ended and closes the connection. A pending reap sends nothing, so the supervisor confirms it.
 */
export async function serveWorkerTurn(socket: Duplex, turn: (frames: Frames) => Promise<void>) {
  const frames = new Frames(socket)
  try {
    await turn(frames)
    await frames.send(workerFrame({ outcome: 'done' }))
  } catch (error) {
    if (!(error instanceof ResearchReapPendingError)) {
      await frames.send(workerFailure(error)).catch(() => {})
    }
  } finally {
    socket.end()
  }
}
