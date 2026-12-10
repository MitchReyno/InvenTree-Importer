// The turn keeper service. It answers one JSON request per line on a root-only Unix socket that
// launchers reach through `limactl shell` and no container mounts. A connection that starts a run
// owns it: if the connection closes before `stop`, the keeper stops the run itself.
import { chmod, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { parseArgs } from 'node:util'
import { dockerCommand, endOrphanCalls, fixedCommand } from './docker.mjs'
import { Journal } from './journal.mjs'
import { KeeperError, TurnKeeper } from './keeper.mjs'

/** No request is longer than a start's few fields; a longer line isn't a launcher's. */
const MAX_REQUEST_CHARS = 4096
const RECORD_PRUNE_INTERVAL_MS = 60 * 60 * 1000

const { values: options } = parseArgs({
  options: {
    state: { type: 'string', default: '/var/lib/bench-turn-keeper' },
    socket: { type: 'string', default: '/run/bench-turn-keeper.sock' },
    // On disk, not /run: a tool run's reap claim must outlive a guest reboot.
    turns: { type: 'string', default: '/var/lib/bench-turn-keeper/turns' },
    docker: { type: 'string', default: 'docker' },
    'restart-docker': { type: 'string', default: 'rc-service docker restart' },
    'guest-files': { type: 'string', default: 'owned' },
    // Tests shorten it to reach a create that outlives its call.
    'create-timeout-ms': { type: 'string', default: '60000' },
  },
})

function log(record) {
  process.stderr.write(JSON.stringify({ time: new Date().toISOString(), ...record }) + '\n')
}

const keeper = new TurnKeeper({
  journal: new Journal(options.state),
  docker: dockerCommand(options.docker),
  restartDocker: fixedCommand(options['restart-docker'].split(' ')),
  endOrphanCalls: endOrphanCalls(options.docker),
  turnsDir: options.turns,
  log,
  ownsGuestFiles: options['guest-files'] === 'owned',
  createTimeoutMs: Number(options['create-timeout-ms']),
})

/**
 * Runs one request; `owner` stands for the connection, which owns the runs it starts. `progress`
 * sends a line ahead of the answer: a start's launch record, just before Docker is called.
 */
async function answer(request, owner, progress) {
  switch (request.op) {
    case 'start':
      return keeper.start(request, owner, progress)
    case 'stop':
      return keeper.stop(request.run_id)
    case 'close':
      return keeper.close()
    case 'open':
      return keeper.open(request.digest)
    case 'drain':
      return keeper.drain(request.wait_ms)
    case 'status':
      return keeper.status()
    default:
      throw new KeeperError('invalid_request')
  }
}

function serve(connection) {
  const owner = { gone: false }
  let buffered = ''
  // Requests on one connection are answered in order.
  let queue = Promise.resolve()
  connection.setEncoding('utf8')
  connection.on('error', () => connection.destroy())
  connection.on('close', () => keeper.ownerGone(owner))
  connection.on('data', (text) => {
    buffered += text
    if (buffered.length > MAX_REQUEST_CHARS && !buffered.includes('\n')) {
      connection.destroy()
      return
    }
    const lines = buffered.split('\n')
    buffered = lines.pop()
    for (const line of lines) {
      queue = queue.then(() => respond(connection, line, owner))
    }
  })
}

async function respond(connection, line, owner) {
  let reply
  try {
    const request = JSON.parse(line)
    const progress = (line) => {
      if (!connection.destroyed) {
        connection.write(JSON.stringify(line) + '\n')
      }
    }
    reply = { ok: true, ...(await answer(request, owner, progress)) }
  } catch (error) {
    reply =
      error instanceof KeeperError
        ? { ok: false, error: error.code, ...error.detail }
        : { ok: false, error: 'internal_error' }
    if (!(error instanceof KeeperError)) {
      log({ event: 'request_failed', error: error.message })
    }
  }
  if (!connection.destroyed) {
    connection.write(JSON.stringify(reply) + '\n')
  }
}

await keeper.recover()
await rm(options.socket, { force: true })
const server = createServer(serve)
await new Promise((resolve, reject) => {
  server.once('error', reject)
  // Bound under a closed umask, so the socket is never reachable by others, not even before chmod.
  const umask = process.umask(0o077)
  server.listen(options.socket, () => {
    process.umask(umask)
    resolve()
  })
})
await chmod(options.socket, 0o600)
setInterval(() => {
  keeper.journal.pruneRecords().catch(() => undefined)
}, RECORD_PRUNE_INTERVAL_MS).unref()
log({ event: 'listening', ...(await keeper.status()) })
