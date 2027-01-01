const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const { PassThrough } = require('node:stream')
const { test } = require('node:test')
const { connect, parsedAddress, returnAddressesFor } = require('../dev/connect.cjs')
const { openTerminal } = require('../dev/terminal.cjs')

const ADDRESS = 'https://inventory.example.invalid'
const READER = { kind: 'account', userId: '4', username: 'reader', missing: [], canBeWritten: true }
const WRITER = { ...READER, userId: '5', username: 'writer' }
const SAVED = {
  address: ADDRESS,
  clientId: 'bench',
  clientSecret: 'old-secret',
  readerToken: 'old-reader',
  approvals: true,
  writerToken: 'old-writer',
  writerUserId: '5',
}

/** One run with these answers, in order. Unanswered questions fail the test. */
async function run(answers, { existing, settings = {}, checks = {}, designated = false } = {}) {
  const seen = { said: [], asked: [], saved: undefined, sent: [], designatedAt: undefined }
  const left = [...answers]
  const terminal = {
    say: (text) => seen.said.push(text),
    ask: async (question, { hidden = false } = {}) => {
      assert.ok(left.length > 0, `unexpected question: ${question}`)
      seen.asked.push({ question, hidden })
      return left.shift()
    },
    requireRunning: async () => {},
    close() {},
  }
  const sending =
    (name, reply) =>
    async (...sent) => {
      seen.sent.push([name, ...sent])
      return (checks[name] ?? reply)(...sent)
    }
  await connect({
    terminal,
    checks: {
      checkAddress: sending('checkAddress', () => undefined),
      checkClient: sending('checkClient', () => undefined),
      checkAccount: sending('checkAccount', (_address, _token, role) =>
        role === 'writer' ? WRITER : READER,
      ),
    },
    settings,
    name: 'default',
    returnAddresses: ['http://127.0.0.1:4330/api/v1/session/callback'],
    store: {
      read: async () => existing,
      save: async (server) => {
        seen.saved = server
      },
      release: async () => {},
    },
    designation: {
      isDesignated: async () => designated,
      designate: async (address) => {
        seen.designatedAt = address
        return true
      },
    },
  })
  assert.deepEqual(left, [])
  return { ...seen, text: seen.said.join('\n') }
}

test('a server that is only read is saved after every check', async () => {
  const seen = await run(['inventory.example.invalid/web', 'bench', 'secret', 'reader', ''])
  assert.deepEqual(seen.saved, {
    address: ADDRESS,
    clientId: 'bench',
    clientSecret: 'secret',
    readerToken: 'reader',
    approvals: false,
  })
  // What to enter in InvenTree comes before the client is asked for.
  assert.match(seen.text, /http:\/\/127\.0\.0\.1:4330\/api\/v1\/session\/callback/)
  assert.deepEqual(
    seen.asked.filter(({ hidden }) => hidden).map(({ question }) => question),
    ['Client secret:', 'Reader’s API token:'],
  )
})

test('a wrong answer is explained and asked again, and nothing is saved before it is right', async () => {
  const clients = ['client_refused', undefined]
  const readers = [{ ...READER, missing: ['stock.view'] }, READER]
  const addresses = ['sign_in_off', undefined]
  const seen = await run(
    [
      'http://inventory.example.invalid',
      ADDRESS,
      '',
      'bench',
      'bad',
      '',
      'good',
      'reader',
      '',
      'n',
    ],
    {
      checks: {
        checkAddress: () => addresses.shift(),
        checkClient: () => clients.shift(),
        checkAccount: () => readers.shift(),
      },
    },
  )
  assert.match(seen.text, /Plain HTTP is accepted only on this computer/)
  assert.match(seen.text, /INVENTREE_FLAGS/)
  assert.match(seen.text, /refused that client/)
  assert.match(seen.text, /missing these permissions: stock\.view/)
  assert.equal(seen.saved.clientSecret, 'good')
  // Enter tried the same token again, once the permission had been added.
  assert.deepEqual(
    seen.sent.filter(([name]) => name === 'checkAccount').map(([, , token]) => token),
    ['reader', 'reader'],
  )
})

test('writing needs a separate writer, and the address typed again to designate', async () => {
  const writers = [READER, WRITER]
  const seen = await run(
    [
      ADDRESS,
      'bench',
      'secret',
      'reader',
      'y',
      'reader',
      'writer',
      'https://other.example',
      ADDRESS,
    ],
    {
      checks: {
        checkAccount: (_address, _token, role) => (role === 'writer' ? writers.shift() : READER),
      },
    },
  )
  assert.match(seen.text, /the same user as the reader/)
  assert.equal(seen.saved.writerUserId, '5')
  assert.equal(seen.designatedAt, ADDRESS)
})

test('designating can wait, and a designated server needs nothing more', async () => {
  const later = await run([ADDRESS, 'bench', 'secret', 'reader', 'y', 'writer', ''])
  assert.equal(later.designatedAt, undefined)
  assert.ok(later.saved)
  // Every answer kept, and a new token for the same writer.
  const again = await run(['', '', '', '', '', 'new-writer'], { existing: SAVED, designated: true })
  assert.deepEqual(again.saved, { ...SAVED, writerToken: 'new-writer' })
  assert.match(again.text, /already designated/)
})

test('another address gets none of the saved secrets', async () => {
  const seen = await run(['https://moved.example.invalid', 'bench2', 'secret2', 'reader2', ''], {
    existing: SAVED,
  })
  const sent = JSON.stringify(seen.sent)
  for (const secret of ['old-secret', 'old-reader', 'old-writer']) {
    assert.equal(sent.includes(secret), false, secret)
  }
  assert.equal(seen.saved.approvals, false)
})

test('another writer is used only once its cost has been accepted', async () => {
  const seen = await run(['', '', '', '', '', 'other', 'n', 'other', 'y'], {
    existing: SAVED,
    designated: true,
    checks: {
      checkAccount: (_a, _t, role) => (role === 'writer' ? { ...WRITER, userId: '9' } : READER),
    },
  })
  assert.match(seen.text, /must be discarded/)
  assert.equal(seen.saved.writerUserId, '9')
  assert.match(seen.text, /Discard an app instance/)
  // A server moved to another address is offered its own designation.
  const moved = ['https://moved.example.invalid', 'b', 's', 'r', 'y', 'w', '']
  assert.match((await run(moved, { existing: SAVED })).text, /One step is left/)
  // Turning approvals off keeps the writer, so turning them on again still notices another.
  const off = await run(['', '', '', '', 'n'], { existing: SAVED })
  assert.equal(off.saved.writerUserId, '5')
})

test('writing isn’t offered where a live app would refuse it', async () => {
  const http = await run(['http://127.0.0.1:4320', 'bench', 'secret', 'reader'])
  assert.match(http.text, /over plain HTTP/)
  const later = await run([ADDRESS, 'bench', 'secret', 'reader'], {
    checks: { checkAccount: () => ({ ...READER, canBeWritten: false }) },
  })
  assert.match(later.text, /version isn’t supported/)
})

test('it names the settings that keep plain pnpm dev from using the server', async () => {
  const answers = [ADDRESS, 'bench', 'secret', 'reader', '']
  for (const settings of [
    { INTAKE_USE_LOCAL_INVENTREE: 'true' },
    { INTAKE_SERVER: 'other' },
    { INTAKE_ENV_FILE: '' },
  ]) {
    const { text } = await run(answers, { settings })
    assert.match(text, new RegExp(`${Object.keys(settings)[0]} is (set|empty), so plain`))
    assert.equal(text.includes('now uses it'), false)
  }
  // A named server wins over a switch.
  const named = { INTAKE_SERVER: 'default', INTAKE_USE_LOCAL_INVENTREE: 'true' }
  for (const settings of [{}, named]) {
    assert.match((await run(answers, { settings })).text, /now uses it/)
  }
  const writing = [ADDRESS, 'bench', 'secret', 'reader', 'y', 'writer']
  const { text } = await run(writing, { settings: { INTAKE_INVENTREE_READ_ONLY: 'true' } })
  assert.match(text, /READ_ONLY is true, which keeps[^]*Remove that first/)
})

test('an address becomes its origin, or says why not', () => {
  assert.deepEqual(parsedAddress('https://Inventory.Example.invalid:8443/web/'), {
    address: 'https://inventory.example.invalid:8443',
  })
  for (const typed of ['https://user:pw@a.example', 'ftp://a.example', 'a b', 'http://a.example']) {
    assert.ok(parsedAddress(typed).problem, typed)
  }
})

test('every address the app is opened at is registered', async () => {
  const identity = async () => ({ origin: 'https://bench.tailnet.example' })
  assert.deepEqual(
    await returnAddressesFor({ INTAKE_DEV_PORT: '4444', INTAKE_DEV_TAILSCALE: '1' }, identity),
    ['http://127.0.0.1:4444', 'https://bench.tailnet.example'].map(
      (origin) => `${origin}/api/v1/session/callback`,
    ),
  )
})

test('a hidden answer never reaches the screen, and stopping ends the run', async () => {
  const input = new PassThrough()
  const output = new PassThrough()
  let screen = ''
  output.on('data', (chunk) => {
    screen += chunk
  })
  const terminal = openTerminal(input, output)
  const shown = terminal.ask('Name:')
  input.write('visible\r')
  assert.equal(await shown, 'visible')
  const hidden = terminal.ask('Secret:', { hidden: true })
  input.write('top-secret\r')
  assert.equal(await hidden, 'top-secret')
  const after = terminal.ask('Next:')
  input.write('\u001b[A\r')
  assert.equal(await after, '')
  assert.match(screen, /visible/)
  assert.match(screen, /Secret:/)
  assert.equal(screen.includes('top-secret'), false)
  // Typed while a check ran, before its question.
  input.write('early-secret')
  const early = terminal.ask('Token:', { hidden: true })
  input.write('token\r')
  assert.equal(await early, 'token')
  assert.equal(screen.includes('early-secret'), false)
  await terminal.requireRunning()
  const stopped = terminal.ask('More:')
  input.write('\u0003')
  await assert.rejects(stopped, { message: 'connect_stopped' })
  await assert.rejects(terminal.requireRunning(), { message: 'connect_stopped' })
  terminal.close()
})

test('without a terminal it asks nothing', () => {
  const command = join(__dirname, '../dev/connect.cjs')
  const { status, stderr } = spawnSync(process.execPath, [command], { input: '', encoding: 'utf8' })
  assert.equal(status, 1)
  assert.match(stderr, /^connect_needs_a_terminal\n/)
})
