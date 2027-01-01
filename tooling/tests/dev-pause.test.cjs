const test = require('node:test')
const assert = require('node:assert/strict')
const { access, mkdir, mkdtemp, rm, stat, writeFile } = require('node:fs/promises')
const { connect } = require('node:net')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const {
  listenForPause,
  pauseApps,
  pausedSession,
  pauseSocket,
  superviseWithPauses,
} = require('../dev/pause.cjs')

const LOG = { log: () => {} }

async function appAt(t, { pid = process.pid, supervisor = pid, pause } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pause-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'supervisor.lock'), JSON.stringify({ pid, nonce: 'n' }))
  await writeFile(join(root, 'running.json'), JSON.stringify({ supervisor, children: [], pause }))
  return root
}

/** A supervisor whose runs record what happened, and end as the test says. */
function supervisor(stateDirectory, { onRun = () => {}, session } = {}) {
  const events = []
  let publish
  const ready = new Promise((done) => {
    publish = done
  })
  let runs = 0
  const ended = superviseWithPauses(async (carried, turn) => {
    runs += 1
    const number = runs
    const stoppedEarly = carried?.take()
    events.push(`start ${number}${carried?.vmBooted ? ' with its VM' : ''}`)
    if (number > 1 || stoppedEarly) {
      onRun(number)
      return
    }
    let stop
    const stopped = new Promise((done) => {
      stop = done
    })
    const pauses = await listenForPause({
      stateDirectory,
      onPause: (lease) => {
        turn.paused = { lease, session: session ?? pausedSession(() => ({ close() {} })) }
        stop()
      },
    })
    publish(pauses.path)
    await stopped
    pauses.close()
    onRun(number)
    events.push(`stop ${number}`)
    Object.assign(turn.paused, {
      vmBooted: true,
      finishVm: async () => events.push('VM stopped'),
    })
  })
  return { events, ready, ended }
}

async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'pause-state-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return join(path, 'state')
}

test('a command works while the app is stopped, and the app starts again when it is done', async (t) => {
  const app = supervisor(await directory(t))
  const path = await app.ready
  assert.equal((await stat(path)).mode & 0o077, 0)
  const root = await appAt(t, { pause: path })
  assert.equal(await pauseSocket(root), path)
  const resume = await pauseApps([root], LOG)
  assert.deepEqual(app.events, ['start 1', 'stop 1'])
  app.events.push('work')
  await resume()
  await app.ended
  assert.deepEqual(app.events, ['start 1', 'stop 1', 'work', 'start 2 with its VM'])
  await assert.rejects(access(path))
})

test('a command that dies lets the app start again', async (t) => {
  const app = supervisor(await directory(t))
  const socket = connect(await app.ready)
  socket.write('pause\n')
  await new Promise((done) => socket.once('data', done))
  socket.destroy()
  await app.ended
  assert.deepEqual(app.events.at(-1), 'start 2 with its VM')
})

test('only the exact request pauses the app', async (t) => {
  const app = supervisor(await directory(t))
  const path = await app.ready
  const stranger = connect(path)
  stranger.write('hello\n')
  await new Promise((done) => stranger.once('close', done))
  assert.deepEqual(app.events, ['start 1'])
  const resume = await pauseApps([await appAt(t, { pause: path })], LOG)
  await resume()
  await app.ended
})

test('a second command is turned away at once', async (t) => {
  const app = supervisor(await directory(t))
  const path = await app.ready
  const first = connect(path)
  const second = connect(path)
  await Promise.all([once(first, 'connect'), once(second, 'connect')])
  first.write('pause\n')
  await once(first, 'data')
  second.on('error', () => {})
  const closed = new Promise((done) => second.once('close', done))
  second.write('pause\n')
  await closed
  assert.deepEqual(app.events, ['start 1', 'stop 1'])
  first.destroy()
  await app.ended
})

test('the app stays paused for a child command that outlives the one that started it', async (t) => {
  const app = supervisor(await directory(t))
  const resume = await pauseApps([await appAt(t, { pause: await app.ready })], LOG)
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
    stdio: ['pipe', 'ignore', 'inherit', ...resume.connections],
  })
  await once(child, 'spawn')
  // The parent's own end closes, as it does when the parent is killed.
  await resume()
  await new Promise((done) => setTimeout(done, 300))
  assert.deepEqual(app.events, ['start 1', 'stop 1'])
  child.stdin.end()
  await app.ended
  assert.deepEqual(app.events.at(-1), 'start 2 with its VM')
})

test('a run that fails after it stopped everything else still stops its VM', async () => {
  const events = []
  await assert.rejects(
    superviseWithPauses(async (_carried, turn) => {
      turn.paused = {
        lease: { close: () => events.push('lease closed') },
        session: pausedSession(() => ({ close() {} })),
        vmBooted: true,
        finishVm: async () => events.push('VM stopped'),
      }
      throw new Error('development_lock_owner_changed')
    }),
    /development_lock_owner_changed/,
  )
  assert.deepEqual(events, ['lease closed', 'VM stopped'])
})

test('Ctrl-C while paused stops the VM and does not start the app again', async (t) => {
  let interrupt
  const session = pausedSession((stop) => {
    interrupt = stop
    return { close() {} }
  })
  const app = supervisor(await directory(t), { session })
  const resume = await pauseApps([await appAt(t, { pause: await app.ready })], LOG)
  interrupt()
  await app.ended
  assert.deepEqual(app.events, ['start 1', 'stop 1', 'VM stopped'])
  await resume()
})

test('an app that does not stop cleanly fails the command and starts nothing', async (t) => {
  const app = supervisor(await directory(t), {
    onRun: () => {
      throw new Error('owned_app_shutdown_unconfirmed')
    },
  })
  const failed = assert.rejects(app.ended, /owned_app_shutdown_unconfirmed/)
  const root = await appAt(t, { pause: await app.ready })
  await assert.rejects(pauseApps([root], LOG), /development_app_pause_failed/)
  await failed
  assert.deepEqual(app.events, ['start 1'])
})

test('a run that fails before it takes over stops the VM the last one booted', async () => {
  const events = []
  const lease = { ended: Promise.resolve(), confirm() {}, close() {} }
  let runs = 0
  await assert.rejects(
    superviseWithPauses(async (_carried, turn) => {
      runs += 1
      if (runs === 2) {
        throw new Error('invalid_development_port')
      }
      turn.paused = {
        lease,
        session: pausedSession(() => ({ close: () => events.push('unbound') })),
        vmBooted: true,
        finishVm: async () => events.push('VM stopped'),
      }
    }),
    /invalid_development_port/,
  )
  assert.deepEqual(events, ['unbound', 'VM stopped'])
})

test('an app that cannot pause leaves every app running', async (t) => {
  const state = await directory(t)
  const app = supervisor(state)
  const path = await app.ready
  const pausable = await appAt(t, { pause: path })
  await mkdir(join(state, 'plain'))
  for (const options of [
    // A live app, or one from before pausing.
    {},
    // A restarting one, whose socket is gone.
    { pause: join(state, 'gone.sock') },
    { pause: join(state, 'plain') },
    // The record of a killed run, under another one's lock.
    { pause: path, supervisor: process.pid + 1 },
  ]) {
    const other = await appAt(t, options)
    assert.equal(await pauseSocket(other), undefined, JSON.stringify(options))
    const resume = await pauseApps([pausable, other], LOG)
    await resume()
  }
  assert.deepEqual(app.events, ['start 1'])
  const resume = await pauseApps([pausable], LOG)
  await resume()
  await app.ended
})
