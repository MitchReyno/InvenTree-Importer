// Lets a command that wipes development data pause the running `pnpm dev` and start it again.
//
// The supervisor listens on a private socket named in its `running.json`. A command asks for a
// pause and keeps its connection open while it works; the app starts again when that closes, so
// a command that crashes never leaves it paused.

const { chmod, lstat, mkdir, readFile, rm } = require('node:fs/promises')
const { connect, createServer } = require('node:net')
const { join } = require('node:path')
const { bindSessionEnd } = require('./session.cjs')
const { supervisorRunning } = require('./supervisor-lock.cjs')

const ASK = 'pause\n'
const PAUSED = 'paused\n'

/** The app, then the relays, each within its 45 s stop grace, with time to spare. */
const PAUSE_TIMEOUT_MS = 150_000

/** One command's hold on a paused app. `ended` resolves when its connection closes. */
function leaseFor(socket) {
  return {
    ended: new Promise((done) => socket.once('close', done)),
    confirm: () => socket.write(PAUSED),
    close: () => socket.destroy(),
  }
}

/** Offers the pause. `onPause` gets the first command's lease; a later one is turned away. */
async function listenForPause({ stateDirectory, onPause }) {
  // The state directory rather than the app's own, whose longer name can pass a socket's limit.
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 })
  const path = join(stateDirectory, `pause-${process.pid}.sock`)
  await rm(path, { force: true })
  let taken = false
  const server = createServer((socket) => {
    let text = ''
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('data', (chunk) => {
      text = (text + chunk).slice(0, ASK.length + 1)
      if (ASK.startsWith(text) && text !== ASK) {
        return
      }
      if (text !== ASK || taken) {
        socket.destroy()
        return
      }
      taken = true
      onPause(leaseFor(socket))
    })
  })
  await new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(path, done)
  })
  await chmod(path, 0o600)
  return { path, close: () => server.close() }
}

async function readRecord(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * The pause socket of the app running at `root`. Undefined when the running one can't be paused:
 * a live app, one still starting, or one from before this existed.
 */
async function pauseSocket(root) {
  const [lock, running] = await Promise.all(
    ['supervisor.lock', 'running.json'].map((name) => readRecord(join(root, name))),
  )
  // A killed run leaves its record behind, so it must be the lock holder's, and alive.
  const current =
    Number.isInteger(lock?.pid) &&
    running?.supervisor === lock.pid &&
    (await supervisorRunning(root))
  if (!current || typeof running.pause !== 'string') {
    return undefined
  }
  // The supervisor removes it when it stops, so a restarting app has the record but no socket.
  const stat = await lstat(running.pause).catch(() => undefined)
  return stat?.isSocket() ? running.pause : undefined
}

/** Pauses one app. Resolves once it has released its lock, with the connection that holds it. */
async function pauseApp(path, { log, timeoutMs = PAUSE_TIMEOUT_MS }) {
  const socket = connect(path)
  let text = ''
  let timer
  try {
    await new Promise((done, reject) => {
      const failed = () => reject(new Error('development_app_pause_failed'))
      timer = setTimeout(failed, timeoutMs)
      socket.setEncoding('utf8')
      socket.on('error', failed)
      socket.on('close', failed)
      socket.once('connect', () => {
        log('Pausing pnpm dev. It starts again when this finishes.\n')
        socket.write(ASK)
      })
      socket.on('data', (chunk) => {
        text += chunk
        if (text === PAUSED) done()
      })
    })
  } catch (error) {
    socket.destroy()
    throw error
  } finally {
    clearTimeout(timer)
  }
  return socket
}

/**
 * Pauses every app in `roots`, or none when one can't be paused, which leaves the caller's own
 * check to refuse. Returns the function that starts them again. Its `connections` can be given to
 * a child process, so an app stays paused until that exits too, even if this process is killed.
 */
async function pauseApps(roots, options) {
  const connections = []

  const resume = async () => {
    for (const socket of connections) {
      socket.destroy()
    }
  }

  resume.connections = connections

  const sockets = await Promise.all(roots.map(pauseSocket))
  if (sockets.includes(undefined)) {
    return resume
  }
  try {
    for (const path of sockets) {
      connections.push(await pauseApp(path, options))
    }
  } catch (error) {
    await resume()
    throw error
  }
  return resume
}

/**
 * Runs the supervisor, and again after each pause. `run` gets what the last run carried over and
 * a `turn` to record a pause on, as `turn.paused`. Without one, it ended for good.
 *
 * `turn.paused` is `{ lease, session }`, and the run adds its VM and `finishVm`. The next run
 * calls `carried.take()` once it handles Ctrl-C and the VM itself.
 */
async function superviseWithPauses(run) {
  let carried
  while (true) {
    const turn = {}
    try {
      await run(carried, turn)
    } catch (error) {
      // The command learns from the closed connection that the app did not stop cleanly.
      turn.paused?.lease.close()
      turn.paused?.session.close()
      // Set once the run has stopped everything else, leaving the VM to a next run.
      await turn.paused?.finishVm?.()
      await carried?.abandon()
      throw error
    }
    if (!turn.paused || !(await waitForResume(turn.paused))) {
      return
    }
    carried = carryOver(turn.paused)
  }
}

/** What a paused run leaves the next: the VM it booted, and a Ctrl-C since then. */
function carryOver({ session, vmName, vmBooted, finishVm }) {
  let taken = false
  return {
    vmName,
    vmBooted,
    finishVm,
    /** Returns whether the session ended before the next run was watching for it. */
    take() {
      taken = true
      session.close()
      return session.stopped()
    },
    async abandon() {
      if (!taken) {
        session.close()
        await finishVm()
      }
    },
  }
}

/** Resolves true to start again, or false when the terminal ended the session meanwhile. */
async function waitForResume({ lease, session, finishVm }) {
  lease.confirm()
  const resumed = await Promise.race([
    lease.ended.then(() => true),
    session.ended.then(() => false),
  ])
  if (resumed && !session.stopped()) {
    // What went wrong in the run before says nothing about how the next one ends.
    process.exitCode = undefined
    return true
  }
  session.close()
  lease.close()
  await finishVm()
  return false
}

/** Notes a Ctrl-C or closed terminal from the start of a pause until the app starts again. */
function pausedSession(bind = bindSessionEnd) {
  let stopped = false
  let bound
  const ended = new Promise((done) => {
    bound = bind(() => {
      stopped = true
      done()
    })
  })
  return { ended, stopped: () => stopped, close: () => bound.close() }
}

module.exports = {
  listenForPause,
  pauseApps,
  pausedSession,
  pauseSocket,
  superviseWithPauses,
}
