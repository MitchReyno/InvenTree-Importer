// Headless Chrome over the DevTools protocol, for the frontend's browser checks. Needs Node 22+
// (global WebSocket). It finds Chrome on PATH or in Applications; CHROME_PATH overrides it.
const { spawn } = require('node:child_process')
const { existsSync, readFileSync } = require('node:fs')
const { createServer } = require('node:net')
const { homedir } = require('node:os')
const { delimiter, join } = require('node:path')

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitFor(check, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await check()
    if (value) {
      return value
    }
    await delay(150)
  }
  throw new Error(`${what} did not start`)
}

const CHROME_NAMES = [
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
  'chrome',
]
const MAC_CHROME = 'Google Chrome.app/Contents/MacOS/Google Chrome'

// CHROME_PATH, else the first Chrome or Chromium on PATH, then the standard macOS folders.
function findChrome() {
  if (process.env.CHROME_PATH) {
    return process.env.CHROME_PATH
  }
  const onPath = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .flatMap((directory) => CHROME_NAMES.map((name) => join(directory, name)))
  const macApps =
    process.platform === 'darwin'
      ? [join('/Applications', MAC_CHROME), join(homedir(), 'Applications', MAC_CHROME)]
      : []
  const found = [...onPath, ...macApps].find((candidate) => existsSync(candidate))
  if (!found) {
    throw new Error('Chrome not found on PATH or in Applications; set CHROME_PATH.')
  }
  return found
}

// Ends a child process; one that has already exited, or ignores SIGTERM for 5s, is not awaited.
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise((resolve) => {
    const force = setTimeout(() => {
      child.kill('SIGKILL')
      resolve()
    }, 5000)
    child.once('exit', () => {
      clearTimeout(force)
      resolve()
    })
    child.kill()
  })
}

// Starts headless Chrome on a free debugging port with the given profile and extra flags.
function launchChrome(binary, profile, flags = []) {
  return spawn(
    binary,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      ...flags,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
}

// The page target's DevTools socket, once Chrome has written its port to the profile.
async function pageSocket(profile) {
  const port = await waitFor(
    () => {
      try {
        return readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
      } catch {
        return undefined
      }
    },
    30000,
    'Chrome',
  )
  const targets = await waitFor(
    async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`)
        const list = await response.json()
        return list.find((target) => target.type === 'page')
      } catch {
        return undefined
      }
    },
    30000,
    'Chrome page target',
  )
  return targets.webSocketDebuggerUrl
}

// A DevTools connection: `send` a command, and `on` an event by its method name.
function connect(url) {
  const socket = new WebSocket(url)
  const pending = new Map()
  const listeners = new Map()
  let nextId = 1
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.method) {
      for (const listener of listeners.get(message.method) ?? []) listener(message.params)
      return
    }
    const waiter = pending.get(message.id)
    if (!waiter) {
      return
    }
    pending.delete(message.id)
    if (message.error) {
      waiter.reject(new Error(`${waiter.method}: ${message.error.message}`))
    } else {
      waiter.resolve(message.result)
    }
  })
  // A closed or failed socket rejects every pending command, and none waits longer than 60s.
  function failAll(reason) {
    for (const waiter of pending.values()) waiter.reject(new Error(`${waiter.method}: ${reason}`))
    pending.clear()
  }
  socket.addEventListener('close', () => failAll('Chrome disconnected'))
  socket.addEventListener('error', () => failAll('Chrome connection failed'))
  function send(method, params = {}) {
    const id = nextId++
    socket.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`${method}: no reply within 60s`))
      }, 60000)
      const settle = (done) => (value) => {
        clearTimeout(timer)
        done(value)
      }
      pending.set(id, { resolve: settle(resolve), reject: settle(reject), method })
    })
  }
  function on(method, listener) {
    listeners.set(method, [...(listeners.get(method) ?? []), listener])
  }
  return new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve({ send, on, close: () => socket.close() }))
    socket.addEventListener('error', reject)
  })
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? 'evaluation failed')
  }
  return result.result.value
}

module.exports = {
  connect,
  delay,
  evaluate,
  findChrome,
  freePort,
  launchChrome,
  pageSocket,
  stop,
  waitFor,
}
