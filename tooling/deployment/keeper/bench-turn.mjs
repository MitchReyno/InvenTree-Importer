// The turn keeper's client, run as root through `limactl shell`:
//   bench-turn launch <run_id> <route> <kind> <delivery> <guest_dir> <image> <selector>
//     asks the keeper to start the run, with what its start line asked it to mount, attaches this process's standard streams to the container
//     it created, then asks it to stop the run. The keeper connection stays open for the whole
//     run, so if this process dies the keeper stops the run itself.
//   bench-turn stop <run_id> | close | open <digest> | drain <wait_ms> | status
//     sends one request and prints the answer; exits 0 only when the keeper answered ok.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { connect } from 'node:net'
import { createInterface } from 'node:readline'

const SOCKET = process.env.BENCH_TURN_KEEPER_SOCKET || '/run/bench-turn-keeper.sock'
/** Exit codes a launcher's caller can tell apart from the guest's own. */
const EXIT_REFUSED = 75
const EXIT_USAGE = 64

async function connectKeeper() {
  const socket = connect(SOCKET)
  await once(socket, 'connect')
  // A dropped connection ends the reader, which `request` reports.
  socket.on('error', () => socket.destroy())
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]()
  // Lines ahead of the answer carry progress, such as a start's launch records.
  const request = async (body, onProgress = () => {}) => {
    socket.write(JSON.stringify(body) + '\n')
    for (;;) {
      const { value, done } = await lines.next()
      if (done) {
        throw new Error('keeper_connection_closed')
      }
      const line = JSON.parse(value)
      if (line.launch === undefined) {
        return line
      }
      onProgress(line)
    }
  }
  return { socket, request }
}

async function launch(args) {
  const keeper = await connectKeeper()
  try {
    return await launchWith(keeper, args)
  } finally {
    keeper.socket.destroy()
  }
}

async function launchWith(keeper, [runId, route, kind, delivery, guestDir, image, selector]) {
  // One `guest_launch` line per container, written as the keeper is about to create it, to
  // standard error only: standard output carries the turn's TLS stream.
  const record = ({ launch: launched }) => {
    process.stderr.write(
      JSON.stringify({ event: 'guest_launch', run_id: runId, ...launched }) + '\n',
    )
  }
  const started = await keeper.request(
    { op: 'start', run_id: runId, route, kind, delivery, guest_dir: guestDir, image, selector },
    record,
  )
  if (!started.ok) {
    process.stderr.write(JSON.stringify({ event: 'turn_refused', error: started.error }) + '\n')
    return EXIT_REFUSED
  }
  const attached = spawn('docker', ['start', '-ai', started.attach], { stdio: 'inherit' })
  const [code] = await once(attached, 'close')
  // A keeper that restarted meanwhile has already removed the run; the closed connection says so.
  await keeper.request({ op: 'stop', run_id: runId }).catch(() => undefined)
  return code ?? 1
}

const REQUESTS = {
  sweep: (ids) => ({ op: 'sweep', ids }),
  stop: ([runId]) => ({ op: 'stop', run_id: runId }),
  close: () => ({ op: 'close' }),
  open: ([digest]) => ({ op: 'open', digest }),
  drain: ([waitMs]) => ({ op: 'drain', wait_ms: Number(waitMs) }),
  status: () => ({ op: 'status' }),
}

async function main([command, ...args]) {
  if (command === 'launch') {
    return launch(args)
  }
  const build = REQUESTS[command]
  if (!build) {
    process.stderr.write('usage: bench-turn launch|stop|sweep|close|open|drain|status ...\n')
    return EXIT_USAGE
  }
  const keeper = await connectKeeper()
  const request = build(args)
  if (['open', 'close', 'drain'].includes(command)) {
    request.install_claim = process.env.BENCH_TURN_INSTALL_CLAIM
  }
  const answer = await keeper.request(request).finally(() => keeper.socket.destroy())
  process.stdout.write(JSON.stringify(answer) + '\n')
  return answer.ok ? 0 : 1
}

process.exitCode = await main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(JSON.stringify({ event: 'keeper_unavailable', error: error.message }) + '\n')
  return EXIT_REFUSED
})
