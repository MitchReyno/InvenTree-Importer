// The guest management process's side of the turn keeper's retire socket (design decision 7): the
// only keeper operations a container can reach. One JSON request per line, as the keeper's client
// `bench-turn` speaks; a connection per request, so nothing is held between deletes.
import { once } from 'node:events'
import { connect } from 'node:net'
import { createInterface } from 'node:readline'
import type { RetireClient } from './credentials/credential-command.ts'

/** Where the management containers mount the keeper's retire socket's directory. */
export const RETIRE_SOCKET = '/run/bench-turn-keeper-retire/retire.sock'
/** A retire or release answers at once; past this the delete reads as unavailable. */
const RETIRE_TIMEOUT_MS = 10_000

async function request(socketPath: string, body: Record<string, unknown>) {
  const socket = connect(socketPath)
  socket.setTimeout(RETIRE_TIMEOUT_MS, () => socket.destroy(new Error('keeper_retire_timeout')))
  try {
    await once(socket, 'connect')
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]()
    socket.write(JSON.stringify(body) + '\n')
    const { value, done } = await lines.next()
    if (done) {
      throw new Error('keeper_retire_closed')
    }
    return JSON.parse(value) as { ok?: unknown; error?: unknown }
  } finally {
    socket.destroy()
  }
}

export function keeperRetireClient(socketPath = RETIRE_SOCKET): RetireClient {
  return {
    async retire(versionId) {
      const answer = await request(socketPath, { op: 'retire', version_id: versionId })
      if (answer.ok === true) {
        return 'retired'
      }
      if (answer.error === 'in_use') {
        return 'in_use'
      }
      throw new Error('keeper_retire_failed')
    },
    async release(versionId) {
      const answer = await request(socketPath, { op: 'release', version_id: versionId })
      if (answer.ok !== true) {
        throw new Error('keeper_release_failed')
      }
    },
  }
}
