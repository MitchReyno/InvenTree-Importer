const assert = require('node:assert/strict')
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} = require('node:fs')
const { writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { launcherArguments } = require('../dev/arguments.cjs')
const {
  claimServer,
  readServer,
  removeLeftovers,
  saveServer,
  serversDirectory,
  setDefaultServer,
  useSavedServer,
} = require('../dev/saved-servers.cjs')
const { resolveDevelopmentSettings } = require('../dev/settings.cjs')
const { hostEnvironment, serviceEnvironment } = require('../dev/stack.cjs')

const READING = {
  address: 'https://inventory.example.invalid',
  clientId: 'bench-intake',
  clientSecret: 'client-secret-value',
  readerToken: 'reader-token-value',
  approvals: false,
}
const WRITING = {
  ...READING,
  approvals: true,
  writerToken: 'writer-token-value',
  writerUserId: '5',
}

// The real one also checks access lists, which its own tests cover.
const writeSecret = (directory, name, text) =>
  writeFile(join(directory, name), text, { mode: 0o600, flag: 'wx' })

/** Private state with two checkouts. */
async function world(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'saved-servers-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const settings = { INTAKE_DEV_STATE: join(root, 'state') }
  const directory = await serversDirectory(settings)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const [checkout, other] = ['one', 'two'].map((name) => join(root, name))
  mkdirSync(checkout)
  mkdirSync(other)
  return {
    directory,
    checkout,
    other,
    save: (name, server) => saveServer(directory, name, server, writeSecret),
    use: (changes = {}, options = {}) =>
      useSavedServer({ ...settings, ...changes }, { checkout, ...options }),
  }
}

test('a server survives being saved, in files only its owner can read', async (t) => {
  const { directory, save } = await world(t)
  await save('workshop', WRITING)
  const { paths, version, ...server } = await readServer(directory, 'workshop')
  assert.deepEqual(server, WRITING)
  assert.equal(version, 1)
  for (const path of Object.values(paths)) {
    assert.equal(statSync(path).mode & 0o077, 0, path)
  }
  // Saving again replaces it whole, so a writer that is no longer wanted goes.
  await save('workshop', READING)
  assert.equal(existsSync(paths.writer), false)
  assert.deepEqual(readdirSync(directory), ['workshop'])
})

test('a save that fails leaves the server as it was, and nothing beside it', async (t) => {
  const { directory, save } = await world(t)
  await save('workshop', WRITING)
  const failing = async (folder, name, text) => {
    if (name === 'server.json') throw new Error('disk_full')
    await writeSecret(folder, name, text)
  }
  await assert.rejects(saveServer(directory, 'workshop', READING, failing), /disk_full/)
  assert.equal((await readServer(directory, 'workshop')).approvals, true)
  assert.deepEqual(readdirSync(directory), ['workshop'])
})

test('what an interrupted save left is removed, and no other server’s', async (t) => {
  const { directory, save } = await world(t)
  await save('workshop', READING)
  for (const name of ['.workshop.1', '.workshop-2.1']) {
    mkdirSync(join(directory, name))
  }
  await removeLeftovers(directory, 'workshop')
  assert.deepEqual(readdirSync(directory).sort(), ['.workshop-2.1', 'workshop'])
})

test('the server is chosen by name, then by the settings, then for the checkout', async (t) => {
  const { directory, checkout, other, save, use } = await world(t)
  await save('default', READING)
  await save('spare', { ...READING, address: 'https://spare.example.invalid' })
  await setDefaultServer(directory, checkout, 'default')
  const address = async (...choice) => (await use(...choice)).settings.INTAKE_INVENTREE_URL

  assert.equal(await address(), READING.address)
  assert.equal(await address({}, { checkout: other }), undefined)
  assert.equal(await address({}, { server: 'spare' }), 'https://spare.example.invalid')
  assert.equal(await address({ INTAKE_SERVER: 'spare' }), 'https://spare.example.invalid')
  assert.equal(await address({ INTAKE_SERVER: 'spare' }, { server: 'default' }), READING.address)
  // A test's clean start never reaches the checkout's own server.
  assert.equal(await address({ INTAKE_ENV_FILE: '' }), undefined)
  assert.equal(await address({ INTAKE_ENV_FILE: '' }, { server: 'default' }), READING.address)

  for (const chosen of [
    { INTAKE_USE_MOCK_INVENTREE: 'true' },
    { INTAKE_USE_LOCAL_INVENTREE: '1' },
    { INTAKE_INVENTREE_URL: 'https://third.example.invalid' },
  ]) {
    const used = await use(chosen)
    assert.equal(used.settings.INTAKE_INVENTREE_URL, chosen.INTAKE_INVENTREE_URL)
    assert.match(
      used.lines.join(),
      new RegExp(`default isn't used, because ${Object.keys(chosen)[0]}`),
    )
  }
  // A switch that is off chooses nothing.
  assert.equal(await address({ INTAKE_USE_LOCAL_INVENTREE: 'false' }), READING.address)
})

test('a new checkout at an old path doesn’t take over its server', async (t) => {
  const { directory, checkout, save, use } = await world(t)
  await save('default', READING)
  await setDefaultServer(directory, checkout, 'default')
  const path = join(directory, 'defaults.json')
  const defaults = JSON.parse(readFileSync(path, 'utf8'))
  defaults.checkouts[checkout].made -= 1000
  writeFileSync(path, JSON.stringify(defaults), { mode: 0o600 })
  const { settings, lines } = await use()
  assert.equal(settings.INTAKE_INVENTREE_URL, undefined)
  assert.match(lines.join(), /default isn't used, because this checkout is newer/)
})

test('a saved server starts what the same settings in an env file would', async (t) => {
  const { directory, save, use } = await world(t)
  await save('workshop', WRITING)
  const { paths } = await readServer(directory, 'workshop')
  const { settings } = await use({ INTAKE_DEV_PORT: '4444' }, { server: 'workshop' })
  assert.deepEqual(
    { ...settings, INTAKE_DEV_STATE: undefined },
    {
      INTAKE_DEV_STATE: undefined,
      INTAKE_DEV_PORT: '4444',
      INTAKE_INVENTREE_URL: WRITING.address,
      INTAKE_INVENTREE_TOKEN: WRITING.readerToken,
      INTAKE_INVENTREE_READ_ONLY: 'false',
      INTAKE_INVENTREE_WRITE_ORIGIN: WRITING.address,
      INTAKE_INVENTREE_WRITER_TOKEN_FILE: paths.writer,
      INTAKE_ACCESS_MODE: 'inventree-login',
      INTAKE_SIGN_IN_CLIENT_ID: WRITING.clientId,
      INTAKE_SECRETS_DIR: paths.secrets,
      INTAKE_USE_MOCK_AI_AGENTS: 'false',
    },
  )
  const resolved = resolveDevelopmentSettings(settings, {
    stateDirectory: '/state',
    repository: '/repository',
  })
  assert.deepEqual(resolved.live, { writerTokenFile: paths.writer })
})

test('asking for read-only access is never overridden by a server that can write', async (t) => {
  const { directory, checkout, save, use } = await world(t)
  await save('default', WRITING)
  await setDefaultServer(directory, checkout, 'default')
  for (const options of [{}, { server: 'default' }]) {
    const { settings, lines } = await use({ INTAKE_INVENTREE_READ_ONLY: 'true' }, options)
    const { live, readOnly } = resolveDevelopmentSettings(settings, {
      stateDirectory: '/state',
      repository: '/repository',
    })
    assert.deepEqual({ live, readOnly }, { live: null, readOnly: true })
    assert.equal(JSON.stringify(settings).includes('writer-token'), false)
    assert.equal(lines.join().includes('READ_ONLY'), false)
  }
})

test('a setting can’t turn on writing to a server saved for reading', async (t) => {
  const { save, use } = await world(t)
  await save('workshop', READING)
  const { settings, lines } = await use(
    { INTAKE_INVENTREE_READ_ONLY: 'false', INTAKE_APP_STATE: '/elsewhere' },
    { server: 'workshop' },
  )
  assert.equal(settings.INTAKE_INVENTREE_READ_ONLY, 'true')
  assert.equal(settings.INTAKE_APP_STATE, undefined)
  assert.equal(
    lines.at(-1),
    'Ignored for that server: INTAKE_INVENTREE_READ_ONLY, INTAKE_APP_STATE.',
  )
})

test('an owner left from an earlier version is refused before a server can hide it', async (t) => {
  const { save, use } = await world(t)
  await save('workshop', READING)
  await assert.rejects(use({ INTAKE_OWNER_USER_ID: '7' }, { server: 'workshop' }), {
    message: 'retired_development_setting',
  })
})

test('a chosen server that can’t be used is refused, never replaced by the mock', async (t) => {
  const { directory, checkout, save, use } = await world(t)
  await assert.rejects(use({}, { server: 'nowhere' }), { message: 'saved_server_missing' })
  await assert.rejects(use({}, { server: '../nowhere' }), { message: 'invalid_server_name' })
  await setDefaultServer(directory, checkout, 'gone')
  await assert.rejects(use(), (error) => {
    assert.equal(error.message, 'saved_server_missing')
    assert.match(error.details.join(), /INTAKE_USE_MOCK_INVENTREE=true/)
    return true
  })

  for (const broken of ['reader-token', 'writer-token', 'secrets/sign-in-client-secret']) {
    await save('workshop', WRITING)
    rmSync(join(directory, 'workshop', broken))
    await assert.rejects(use({}, { server: 'workshop' }), (error) => {
      assert.equal(error.message, 'saved_server_unusable')
      assert.match(error.details[0], /pnpm dev:connect --server workshop/)
      return true
    })
  }
  for (const text of ['{', '{"version":1,"address":"https://a.example/path"}', 'null']) {
    await save('workshop', WRITING)
    writeFileSync(join(directory, 'workshop/server.json'), text)
    await assert.rejects(use({}, { server: 'workshop' }), { message: 'saved_server_unusable' })
  }
  writeFileSync(
    join(directory, 'defaults.json'),
    '{"checkouts":{"a":{"server":"../b","made":1}}}',
    { mode: 0o600 },
  )
  await assert.rejects(use(), { message: 'saved_servers_unreadable' })
})

test('a server in use can’t be changed, and is free again afterwards', async (t) => {
  const { directory, save, use } = await world(t)
  await save('workshop', READING)
  const used = await use({}, { server: 'workshop', hold: true })
  await assert.rejects(claimServer(directory, 'workshop'), { message: 'saved_server_in_use' })
  await used.release()
  await (
    await claimServer(directory, 'workshop')
  )()
})

test('pnpm dev refuses an option it doesn’t know', () => {
  assert.deepEqual(
    { ...launcherArguments(['--', '--server', 'workshop', '--tailscale']) },
    {
      server: 'workshop',
      tailscale: true,
    },
  )
  for (const argv of [
    ['--sever', 'workshop'],
    ['--server'],
    ['workshop'],
    ['--designate', '--yes'],
  ]) {
    assert.throws(
      () => launcherArguments(argv),
      (error) => {
        assert.equal(error.message, 'unknown_launcher_arguments')
        assert.match(error.details[0], /--server/)
        return true
      },
    )
  }
})

test('every process can be told to trust a private certificate authority', () => {
  const shell = { PATH: '/bin', NODE_EXTRA_CA_CERTS: '/ca.pem', NODE_OPTIONS: '--x', TOKEN: 's' }
  const env = serviceEnvironment(hostEnvironment(shell), {}, () => '/state')
  assert.deepEqual(env, {
    PATH: '/bin',
    NODE_EXTRA_CA_CERTS: '/ca.pem',
    INTAKE_DEV_STATE: '/state',
    INTAKE_ENV_FILE: '',
  })
  const relative = hostEnvironment({ NODE_EXTRA_CA_CERTS: 'ca.pem' })
  assert.equal(relative.NODE_EXTRA_CA_CERTS, join(process.cwd(), 'ca.pem'))
})
