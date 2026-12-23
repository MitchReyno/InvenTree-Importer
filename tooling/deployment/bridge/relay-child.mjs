// The relay's own rules for the commands it runs: when one is ready, what its failed start said,
// and how it is stopped.
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as delay } from 'node:timers/promises'

/** How long a stopped command gets to exit before it is killed. */
const STOP_GRACE_MS = 2000
/** The most of a command's error output kept, and the longest line read. */
const MAX_OUTPUT_CHARS = 4096
/** The most of it a failed start reports. */
const MAX_DETAIL_CHARS = 300
const CREDENTIAL_NAME = /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL/i
/** Shorter values are too common to look for. */
const MIN_CREDENTIAL_CHARS = 8
/** An unbroken run this long may be a credential; a container ID goes with it. */
const TOKEN_LIKE = /[A-Za-z0-9_+=-]{32,}/g
const URL_LOGIN = /(\w:\/\/)[^\s/@]+@/g

/** Resolves once the child and its output have closed, or it couldn't be started. */
export function whenClosed(child) {
  return new Promise((resolve) => {
    child.once('close', () => resolve())
    // Kept, because a child can report more than one error and an unheard one ends the relay.
    child.on('error', () => resolve())
  })
}

/** Whether `closed` resolves within the stop grace. */
export async function closesInTime(closed) {
  const settled = new AbortController()
  const inTime = await Promise.race([
    closed.then(() => true),
    delay(STOP_GRACE_MS, false, { signal: settled.signal }).catch(() => false),
  ])
  settled.abort()
  return inTime
}

/** Closes a child's input and signals it, then kills it if it hasn't closed in time. */
export async function stopChild(child, closed) {
  child.stdin?.end()
  child.kill()
  if (await closesInTime(closed)) {
    return
  }
  child.kill('SIGKILL')
  // `limactl` runs `ssh`, which can outlive it and hold these open, so the child would never close.
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream?.destroy()
  }
  await closed
}

/** The end of a command's error output on one line, without control characters or credentials. */
export function failureDetail(output, env = process.env) {
  // Longest first, so a value inside another never leaves the rest of it behind.
  const credentials = Object.entries(env)
    .filter(([name]) => CREDENTIAL_NAME.test(name))
    // Each line of a longer credential too, since only some of its lines may have been kept.
    .flatMap(([, value]) => [value, ...value.split(/\r?\n/)])
    .filter((value) => value.length >= MIN_CREDENTIAL_CHARS)
    .sort((a, b) => b.length - a.length)
  let text = output
  for (const credential of credentials) {
    text = text.replaceAll(credential, '[redacted]')
  }
  return text
    .replace(URL_LOGIN, '$1[redacted]@')
    .replace(TOKEN_LIKE, '[redacted]')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .slice(-MAX_DETAIL_CHARS)
}

/**
 * Waits for a line that is exactly `ready` on the child's error output, skipping any other: `ssh`
 * and `limactl` print warnings there too. Resolves undefined once ready, or why it isn't. A
 * child that isn't ready is left for the caller to stop.
 */
export async function startFailure(child, closed, { timeoutMs, signal }) {
  const decoder = new StringDecoder('utf8')
  const settled = new AbortController()
  const said = []
  let saidChars = 0
  let line = ''
  let overlong = false
  let spawnError = ''
  let read

  // Lines are kept or dropped whole: a cut inside one could leave part of a credential, which the
  // redaction couldn't match, or make its end read as `ready`.
  const ready = new Promise((resolve) => {
    read = (bytes) => {
      const lines = (line + decoder.write(bytes)).split('\n')
      line = lines.pop()
      for (const complete of lines) {
        if (!overlong && complete.length <= MAX_OUTPUT_CHARS) {
          said.push(complete)
          saidChars += complete.length + 1
          if (/^ready\r?$/.test(complete)) {
            resolve(undefined)
          }
        }
        overlong = false
      }
      while (saidChars > MAX_OUTPUT_CHARS) {
        saidChars -= said.shift().length + 1
      }
      if (line.length > MAX_OUTPUT_CHARS) {
        overlong = true
        line = ''
      }
    }
  })
  child.stderr.on('data', read)
  child.once('error', (error) => {
    spawnError = error.code ?? ''
  })

  const reason = await Promise.race([
    ready,
    closed.then(() => 'exited'),
    delay(timeoutMs, 'timeout', {
      signal: signal ? AbortSignal.any([settled.signal, signal]) : settled.signal,
    }).catch(() => 'stopped'),
  ])
  settled.abort()
  // Still flowing, so later warnings are dropped and never fill the pipe.
  child.stderr.off('data', read)
  child.stderr.resume()
  if (!reason) {
    return undefined
  }
  // Only an exit ends an unfinished line; until then it could hold half a credential.
  const last = reason === 'exited' && !overlong ? line : ''
  const exit = child.exitCode ?? child.signalCode ?? undefined
  return {
    reason,
    exit,
    detail: failureDetail(spawnError || [...said, last].join('\n')),
  }
}
