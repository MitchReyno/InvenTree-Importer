// The turn keeper service. It answers one JSON request per line on a root-only Unix socket that
// launchers reach through `limactl shell` and no container mounts. A connection that starts a run
// owns it: if the connection closes before `stop`, the keeper stops the run itself. A second
// socket, which only the credential management containers mount, answers `retire` and `release`.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, chown, mkdir, open, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'

import { dockerCommand, endOrphanCalls, fixedCommand } from './docker.mjs'
import { Journal } from './journal.mjs'
import { KeeperError, TurnKeeper } from './keeper.mjs'
import { serviceLog } from './service-log.mjs'

/** No request is longer than a start's few fields; a longer line isn't a launcher's. */
const MAX_REQUEST_CHARS = 4096
const RECORD_PRUNE_INTERVAL_MS = 60 * 60 * 1000
/** The guest user the management containers run as. */
const GUEST_USER = 1000

const { values: options } = parseArgs({
  options: {
    state: { type: 'string', default: '/var/lib/bench-turn-keeper' },
    socket: { type: 'string', default: '/run/bench-turn-keeper.sock' },
    'retire-socket': {
      type: 'string',
      default: '/run/bench-turn-keeper-retire/retire.sock',
    },
    // On disk, not /run: a tool run's reap claim must outlive a guest reboot.
    turns: { type: 'string', default: '/var/lib/bench-turn-keeper/turns' },
    // A fixture supplies a controlled Linux boot timestamp.
    'proc-stat': { type: 'string' },
    docker: { type: 'string', default: 'docker' },
    'restart-docker': { type: 'string', default: 'rc-service docker restart' },
    'guest-files': { type: 'string', default: 'owned' },
    // Tests shorten it to reach a create that outlives its call.
    'create-timeout-ms': { type: 'string', default: '60000' },
  },
})

const log = serviceLog()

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
 * A client can time out inside a request, freeing the install lock. Claim writers take
 * admission.lock after install.lock. Handlers take only admission.lock, so an installer
 * can wait for its own requests and a successor waits through the last durable write.
 */
async function changeAdmission(request, owner, change) {
  const lock = await open(join(options.state, 'admission.lock'), 'a', 0o600)
  try {
    // BusyBox flock locks the shared open file description. The keeper retains its
    // descriptor after the child exits, independently of the requesting socket.
    const child = spawn('flock', ['3'], { stdio: ['ignore', 'ignore', 'ignore', lock.fd] })
    const [code] = await once(child, 'close')
    if (code !== 0) {
      throw new KeeperError('admission_lock_failed')
    }
    // Manual operator commands have no installer. Managed requests carry the
    // original claim even if they reach this point after another checkout starts.
    if (request.install_claim !== undefined) {
      const claim = await readFile(join(options.state, 'install.claim'), 'utf8')
      if (!request.install_claim || request.install_claim !== claim.trim()) {
        throw new KeeperError('install_superseded')
      }
    }
    if (owner.gone) {
      throw new KeeperError('client_gone')
    }
    return await change()
  } finally {
    await lock.close()
  }
}

/**
 * Runs one request; `owner` stands for the connection, which owns the runs it starts. `progress`
 * sends a line ahead of the answer: a start's launch record, just before Docker is called.
 */
async function answer(request, owner, progress) {
  switch (request.op) {
    case 'start':
      return keeper.start(request, owner, progress)
    case 'sweep':
      return keeper.sweep(request.ids, options['proc-stat'])
    case 'stop':
      return keeper.stop(request.run_id)
    case 'close':
      return changeAdmission(request, owner, () => keeper.close())
    case 'open':
      return changeAdmission(request, owner, () => keeper.open(request.digest))
    case 'drain':
      return changeAdmission(request, owner, () => keeper.drain(request.wait_ms))
    case 'status':
      return keeper.status()
    default:
      throw new KeeperError('invalid_request')
  }
}

/**
 * The retire socket's requests (design decision 7): a credential delete retires a version and then
 * releases it. Nothing else is answered here, so a container that mounts it can't start, stop,
 * close or drain turns.
 */
async function answerRetire(request) {
  switch (request.op) {
    case 'retire':
      return keeper.retire(request.version_id)
    case 'release':
      return keeper.release(request.version_id)
    default:
      throw new KeeperError('invalid_request')
  }
}

const serve = (answering) => (connection) => {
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
      queue = queue.then(() => respond(answering, connection, line, owner))
    }
  })
}

async function respond(answering, connection, line, owner) {
  let reply
  try {
    const request = JSON.parse(line)
    const progress = (line) => {
      if (!connection.destroyed) {
        connection.write(JSON.stringify(line) + '\n')
      }
    }
    reply = { ok: true, ...(await answering(request, owner, progress)) }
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

/** Listens on `path` under a closed umask, so the socket is never reachable by others, not even before chmod. */
async function listenPrivately(server, path) {
  await rm(path, { force: true })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    const umask = process.umask(0o077)
    server.listen(path, () => {
      process.umask(umask)
      resolve()
    })
  })
  await chmod(path, 0o600)
}

await keeper.recover()
await listenPrivately(createServer(serve(answer)), options.socket)
// The management containers run as the guest user and mount only this socket's directory.
const retireDirectory = dirname(options['retire-socket'])
await mkdir(retireDirectory, { recursive: true, mode: 0o700 })
await listenPrivately(createServer(serve(answerRetire)), options['retire-socket'])
if (options['guest-files'] === 'owned') {
  await chown(retireDirectory, GUEST_USER, GUEST_USER)
  await chown(options['retire-socket'], GUEST_USER, GUEST_USER)
}
setInterval(() => {
  keeper.journal.pruneRecords().catch(() => undefined)
}, RECORD_PRUNE_INTERVAL_MS).unref()
log({ event: 'listening', ...(await keeper.status()) })
