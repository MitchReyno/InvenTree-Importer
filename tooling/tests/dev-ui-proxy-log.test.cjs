const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { createServer } = require('node:net')
const { join, resolve } = require('node:path')

const repository = resolve(__dirname, '../..')

async function freePort() {
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const { port } = reservation.address()
  await new Promise((done) => reservation.close(done))
  return port
}

async function until(condition, child) {
  const deadline = Date.now() + 45_000
  while (!condition()) {
    assert.equal(child.exitCode, null, 'the UI server exited')
    assert(Date.now() < deadline, 'timed out waiting for the UI server')
    await new Promise((done) => setTimeout(done, 50))
  }
}

test('a sign-in returning while the API is down leaves no code in the output', async (t) => {
  const port = await freePort()
  const child = spawn(process.execPath, [join(repository, 'tooling/dev/ui.cjs')], {
    cwd: repository,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      INTAKE_DEV_PUBLIC_PORT: String(port),
      INTAKE_DEV_API_PORT: String(await freePort()),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGKILL')
      await exited
    }
  })
  let output = ''
  child.stdout.on('data', (bytes) => (output += bytes))
  child.stderr.on('data', (bytes) => (output += bytes))
  await until(() => output.includes('DEV_UI_READY'), child)

  const callback = '/api/v1/session/callback'
  const answer = await fetch(
    `http://127.0.0.1:${port}${callback}?code=planted-code&state=planted-state`,
  )
  assert.equal(answer.status, 502)
  await until(() => output.includes(callback), child)
  assert.doesNotMatch(output, /planted/)
})
