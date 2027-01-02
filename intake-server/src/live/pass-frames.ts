import { LIVE_PROTOCOL, type LiveCursorDto, type LiveFrameDto } from '@invimport/contracts'
import type { LiveProjection } from './projection.service.ts'

/** What a socket was last told. Before its first pass, only the cursors it subscribed with. */
export interface SentState {
  cursors: LiveCursorDto[]
  truncated: boolean
  /** The agent settings revision the socket's last pass read. */
  settingsRevision: string | undefined
}

/** What the socket has been told once every frame of `pass` is sent. */
export function sentAfter(pass: LiveProjection): SentState {
  return {
    cursors: pass.heads.map(({ stream_id, sequence }) => ({ stream_id, sequence })),
    truncated: pass.truncated,
    settingsRevision: pass.settingsRevision,
  }
}

function lastSequences(sent: SentState): Map<string, string> {
  return new Map(sent.cursors.map((cursor) => [cursor.stream_id, cursor.sequence]))
}

/** Whether hints alone cannot take the browser from `sent` to `pass`, so it needs a new `ready`. */
function needsReady(sent: SentState, pass: LiveProjection): boolean {
  const previous = lastSequences(sent)
  const current = new Set(pass.heads.map((head) => head.stream_id))
  const streamAdded = pass.heads.some((head) => !previous.has(head.stream_id))
  const streamRemoved = sent.cursors.some((cursor) => !current.has(cursor.stream_id))
  // A head below the cursor this socket last sent can't be a `changed` frame: the
  // browser treats the lower head in a `ready` as a restored history for its batch.
  const headRegressed = pass.heads.some((head) => {
    const last = previous.get(head.stream_id)
    return last !== undefined && BigInt(head.sequence) < BigInt(last)
  })
  return pass.truncated !== sent.truncated || streamAdded || streamRemoved || headRegressed
}

/** The frames a pass sends, in order, each window's progress just before its `changed`. A socket's `initial` pass always answers with a `ready`. */
export function passFrames(
  sent: SentState,
  pass: LiveProjection,
  { initial, historyId }: { initial: boolean; historyId: string | undefined },
): LiveFrameDto[] {
  if (initial || needsReady(sent, pass)) {
    // The browser reads everything again on a `ready`, settings included.
    return [
      {
        type: 'ready',
        protocol: LIVE_PROTOCOL,
        cursors: pass.heads.map(({ stream_id, sequence, batch_id }) => ({
          stream_id,
          sequence,
          batch_id,
        })),
        truncated: pass.truncated,
        ...(historyId ? { history_id: historyId } : {}),
      },
    ]
  }
  const frames: LiveFrameDto[] = []
  const previous = lastSequences(sent)
  for (const head of pass.heads) {
    if (previous.get(head.stream_id) !== head.sequence) {
      const window = {
        protocol: LIVE_PROTOCOL,
        batch_id: head.batch_id,
        stream_id: head.stream_id,
        sequence: head.sequence,
      }
      for (const session of head.progress.sessions) {
        frames.push({ type: 'progress', ...window, ...session })
      }
      frames.push({
        type: 'changed',
        ...window,
        reset: head.reset,
        topics: head.topics,
        progress_count: head.progress.sessions.length,
        status_covered: head.progress.statusCovered,
      })
    }
  }
  if (pass.settingsRevision !== sent.settingsRevision) {
    frames.push({
      type: 'agent_settings',
      protocol: LIVE_PROTOCOL,
      revision: pass.settingsRevision,
    })
  }
  return frames
}
