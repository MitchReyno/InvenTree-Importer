const { createRequire } = require('node:module')
const { spawn } = require('node:child_process')
const { join } = require('node:path')
const { StringDecoder } = require('node:string_decoder')
const { setTimeout: delay } = require('node:timers/promises')
const { createLineWriter, discardMarker, formatLogLine, useColor } = require('./log-format.cjs')
const { redactChildLine } = require('./line-redaction.cjs')

const intakeRequire = createRequire(join(__dirname, '../../intake-server/package.json'))
const { environmentSecrets, processRedactor } = intakeRequire('#/redaction/secrets.ts')

const NO_LOG = Object.freeze({ write() {} })

/**
 * `group` signals the whole process group, for commands that run their real work in a child.
 * Each line is redacted before it is printed or written to `log`. The credentials in the child's
 * environment are registered with `redactor` before it starts.
 */
function launch(
  name,
  command,
  args,
  { group = false, redactor = processRedactor(), log = NO_LOG, ...options },
  ready,
) {
  for (const secret of environmentSecrets(options.env ?? process.env)) {
    redactor.add(secret)
  }
  const child = spawn(command, args, {
    ...options,
    detached: true,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let text = ''
  let error
  let closed = false
  let asked = false
  const exited = new Promise((resolve) => {
    child.once('error', () => {
      error = new Error(`${name}_unavailable`)
    })
    child.once('close', (code, signal) => {
      closed = true
      resolve({ code, signal })
    })
  })
  // Ready checks read `text`, the child's own output, which stays in memory. The terminal gets
  // one formatted line per record, so a JSON event and a ready token look the same kind of log.
  const color = useColor(process.stdout)
  const show = (line) => {
    log.write(line)
    const rendered = formatLogLine(line, { service: name, color })
    if (rendered.length > 0) {
      process.stdout.write(`${rendered}\n`)
    }
  }
  const writers = []
  for (const stream of [child.stdout, child.stderr]) {
    const decoder = new StringDecoder('utf8')
    const lines = createLineWriter((line) => show(redactChildLine(line, redactor)), {
      // The marker is fixed text, so it is not redacted.
      onDiscard: (bytes) => show(discardMarker(bytes)),
    })
    writers.push(lines)
    stream.on('data', (bytes) => {
      const chunk = decoder.write(bytes)
      if (chunk.length > 0) {
        text = (text + chunk).slice(-16384)
        lines.push(chunk)
      }
    })
    stream.on('end', () => {
      const rest = decoder.end()
      if (rest.length > 0) {
        text = (text + rest).slice(-16384)
        lines.push(rest)
      }
      lines.flush()
    })
  }
  child.once('close', () => {
    for (const lines of writers) {
      lines.flush()
    }
  })
  return {
    name,
    child,
    group,
    exited,
    /**
     * A group is signalled until its output closes, even after the leader has exited. SIGTERM is
     * sent once: a second could end a child still draining after it handled the first.
     */
    terminate(signal = 'SIGTERM') {
      if (closed || !child.pid) {
        return
      }
      if (signal === 'SIGTERM') {
        if (asked) {
          return
        }
        asked = true
      }
      try {
        if (group) {
          process.kill(-child.pid, signal)
        } else if (child.exitCode === null && child.signalCode === null) {
          child.kill(signal)
        }
      } catch {}
    },
    async ready(timeoutMs = 30000, signal) {
      const deadline = Date.now() + timeoutMs
      while (true) {
        signal?.throwIfAborted()
        if (error || child.exitCode !== null || child.signalCode !== null) {
          throw error ?? new Error(`${name}_stopped`)
        }
        if (ready(text)) {
          return
        }
        if (Date.now() >= deadline) {
          throw new Error(`${name}_startup_timeout`)
        }
        await delay(30)
      }
    },
  }
}

async function stop(children, graceMs = 45000) {
  for (const item of children) {
    item.terminate()
  }
  let timer
  let result
  try {
    result = await Promise.race([
      Promise.all(children.map((item) => item.exited)).then(() => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), graceMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }

  if (!result) {
    throw new Error('owned_app_shutdown_unconfirmed')
  }
}

/**
 * Stops each group only once the one before it has exited, each within its own grace. A group
 * that outlives its grace throws, as `stop` does, so the caller can force everything down.
 */
async function stopInOrder(groups, stopGroup = stop) {
  for (const group of groups) {
    if (group.length > 0) {
      await stopGroup(group)
    }
  }
}

/** A ready sibling that exits must invalidate the entire in-progress startup. */
function startupGroup(signal) {
  const failure = new AbortController()
  const combined = AbortSignal.any([failure.signal, ...(signal ? [signal] : [])])
  const children = []
  return {
    watch(item) {
      children.push(item)
      void item.exited.then(() => failure.abort(new Error(`${item.name}_stopped_during_startup`)))
      return { ...item, ready: (timeoutMs) => item.ready(timeoutMs, combined) }
    },

    confirm() {
      combined.throwIfAborted()
      for (const item of children) {
        if (item.child.exitCode !== null || item.child.signalCode !== null) {
          throw new Error(`${item.name}_stopped_during_startup`)
        }
      }
    },
  }
}

/** Fixed codes, child-named ones included, are printed as is; anything else may carry details. */
function failureCode(error) {
  const message = error?.message ?? ''
  return /^[a-z][a-z0-9_-]*$/.test(message) ? message : 'development_startup_failed'
}

module.exports = { launch, stop, stopInOrder, startupGroup, failureCode }
