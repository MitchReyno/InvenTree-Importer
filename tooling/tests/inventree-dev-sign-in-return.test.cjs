const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const vm = require('node:vm')

const PAGE = readFileSync(join(__dirname, '../inventree-dev/proxy/sign-in/return.html'), 'utf8')
const SCRIPT = /<script>([\s\S]*)<\/script>/.exec(PAGE)[1]
const settled = () => new Promise((done) => setImmediate(done))

/** Opens the page with this `next`. InvenTree answers as `server` says; `tick` runs its timer. */
async function open(next, server = {}) {
  const page = { went: [], asked: 0, shown: undefined, timer: undefined, now: 0 }
  const location = {
    search: `?${new URLSearchParams({ next })}`,
    pathname: '/accounts/login/',
    replace: (address) => page.went.push(address),
  }
  vm.runInNewContext(SCRIPT, {
    URLSearchParams,
    Date: { now: () => page.now },
    location,
    history: {
      replaceState: (_state, _title, path) => {
        location.pathname = path
      },
    },
    document: {
      open() {},
      close() {},
      write: (html) => {
        page.shown = html
      },
    },
    setTimeout: (run) => {
      page.timer = run
    },
    fetch: async (path) => {
      if (path === '/web/login') {
        return { ok: !server.down, status: server.down ? 502 : 200, text: async () => 'login' }
      }
      page.asked += 1
      return { ok: server.loggedIn === true }
    },
  })
  await settled()
  return {
    page,
    location,
    async tick() {
      const run = page.timer
      page.timer = undefined
      run()
      await settled()
    },
  }
}

const REQUEST = '/o/authorize/?client_id=app&state=1'

test('after a login, and a second factor if asked, the user goes on to the request', async () => {
  const server = {}
  const { page, location, tick } = await open(REQUEST, server)
  assert.equal(page.shown, 'login')
  await tick()
  // InvenTree logs every refused read, so none is made while its login page shows.
  assert.equal(page.asked, 0)
  location.pathname = '/web/mfa'
  await tick()
  assert.deepEqual([page.asked, page.went], [1, []])
  server.loggedIn = true
  location.pathname = '/web/home'
  await tick()
  assert.deepEqual(page.went, [REQUEST])
})

test('a tab left on another InvenTree page stops asking after ten minutes', async () => {
  const { page, location, tick } = await open(REQUEST)
  location.pathname = '/web/mfa'
  await tick()
  assert.ok(page.timer)
  page.now = 10 * 60 * 1000
  await tick()
  assert.equal(page.timer, undefined)
  assert.deepEqual(page.went, [])
})

test('it leads nowhere but the authorization page', async () => {
  const others = [
    '',
    '/part/1/',
    '//evil.example/o/authorize/?',
    'https://evil.example/o/authorize/?',
  ]
  for (const next of others) {
    const { page } = await open(next, { loggedIn: true })
    assert.deepEqual(page.went, ['/web'], next)
    assert.equal(page.shown, undefined)
  }
})

test('when the login page can’t be shown, InvenTree’s own opens', async () => {
  const { page } = await open(REQUEST, { down: true })
  assert.deepEqual(page.went, ['/web'])
})
