'use strict'

// Rewrites a `node:test` file for Vitest, one conversion-table row at a time (see the
// node-tests-on-vitest design). It leaves subtests and anything else it does not know for a
// person, and names those files. Temporary: the last conversion deletes it.
//
// Usage: node tooling/vitest-codemod/to-vitest.cjs <file>...

const { readFileSync, writeFileSync } = require('node:fs')

const IMPORT = /^import (.+) from 'node:test'\n/gm

const RENAMED_IMPORTS = { before: 'beforeAll', after: 'afterAll' }

/** The arguments of the call whose opening parenthesis ends at `start`, and where it closes. */
function callArguments(source, start) {
  const parts = []
  let depth = 0
  let quote = null
  let from = start
  for (let index = start; index < source.length; index += 1) {
    const char = source[index]
    if (quote) {
      if (char === '\\') {
        index += 1
      } else if (char === quote) {
        quote = null
      }
    } else if (char === "'" || char === '"' || char === '`') {
      quote = char
    } else if (char === '(' || char === '[' || char === '{') {
      depth += 1
    } else if (char === ')' || char === ']' || char === '}') {
      if (depth === 0) {
        parts.push(source.slice(from, index))
        return { parts: parts.map((part) => part.trim()).filter(Boolean), end: index }
      }
      depth -= 1
    } else if (char === ',' && depth === 0) {
      parts.push(source.slice(from, index))
      from = index + 1
    }
  }
  throw new Error('unbalanced call')
}

function importedNames(clause) {
  const names = []
  const braces = /\{([^}]*)\}/.exec(clause)
  const defaultName = clause
    .replace(/\{[^}]*\}/, '')
    .replace(',', '')
    .trim()
  if (defaultName) {
    names.push(defaultName)
  }
  for (const name of (braces?.[1] ?? '').split(',')) {
    if (name.trim()) {
      names.push(name.trim())
    }
  }
  return names
}

// The mock tracker is the imported `mock` or a test context's `.mock`, whatever the context is
// called (`t`, `context`). Only a tracker has these members, so any receiver is one.
const TRACKER = String.raw`(?:\b[A-Za-z_$][\w$]*\.)?\bmock`
// The names the tests give a test context.
const CONTEXT = String.raw`\b(?:t|context)`

function tracker(member, flags = 'g') {
  return new RegExp(TRACKER + member, flags)
}

/** `mock.method(object, name, implementation?, { times: 1 }?)` as a Vitest spy. */
function spyCalls(source) {
  const call = tracker(String.raw`\.method\(`)
  let result = source
  for (let match = call.exec(result); match; match = call.exec(result)) {
    const { parts, end } = callArguments(result, match.index + match[0].length)
    const [target, name, implementation, options] = parts
    let spy = `vi.spyOn(${target}, ${name})`
    if (implementation && /^\{\s*times:\s*1\s*\}$/.test(options ?? '')) {
      spy += `.mockImplementationOnce(${implementation})`
    } else if (implementation && !options) {
      spy += `.mockImplementation(${implementation})`
    } else if (implementation) {
      // Other options have no Vitest form; left for a person.
      continue
    }
    result = result.slice(0, match.index) + spy + result.slice(end + 1)
    call.lastIndex = match.index + spy.length
  }
  return result
}

/** Where the text ends that opens at `start`: a quote's partner, or the bracket that closes it. */
function closing(source, start) {
  let depth = 0
  let quote = null
  for (let index = start; index < source.length; index += 1) {
    const char = source[index]
    if (quote) {
      if (char === '\\') {
        index += 1
      } else if (char === quote) {
        quote = null
      }
    } else if (char === "'" || char === '"' || char === '`') {
      quote = char
    } else if (char === '(' || char === '[' || char === '{') {
      depth += 1
    } else if (char === ')' || char === ']' || char === '}') {
      depth -= 1
      if (depth <= 0) {
        return index
      }
    } else if (char === ',' && depth === 0) {
      return index
    }
  }
  return -1
}

const RUNNER_CALL = /(?<![.\w])(?:describe|suite|test|it)(?:\.(?:skip|only|todo))?\(/g

/**
 * The runner's own options, on a suite or a test: `concurrency` goes and a skip reason becomes a
 * comment. An option of the same name on any other call is the test's own and stays.
 */
function runnerOptions(source) {
  let result = source
  RUNNER_CALL.lastIndex = 0
  for (let match = RUNNER_CALL.exec(result); match; match = RUNNER_CALL.exec(result)) {
    const comma = closing(result, match.index + match[0].length)
    const open = comma + 1 + /^\s*/.exec(result.slice(comma + 1))[0].length
    if (comma === -1 || result[comma] !== ',' || result[open] !== '{') {
      continue
    }
    const end = closing(result, open) + 1
    const options = result
      .slice(comma, end)
      .replace(/,\s*\{\s*concurrency:\s*[^,}\s]+\s*\}/, '')
      .replace(/\bconcurrency:\s*[^,}\s]+,\s*/, '')
      .replace(/,\s*concurrency:\s*[^,}\s]+(?=\s*\})/, '')
      .replace(/\bskip:\s*('[^']*'|"[^"]*")/, 'skip: true /* $1 */')
    result = result.slice(0, comma) + options + result.slice(end)
    RUNNER_CALL.lastIndex = comma + options.length
  }
  return result
}

/** A runner call whose `skip` still holds a reason, such as one chosen by a condition. */
function hasSkipReason(source) {
  RUNNER_CALL.lastIndex = 0
  for (let match = RUNNER_CALL.exec(source); match; match = RUNNER_CALL.exec(source)) {
    const comma = closing(source, match.index + match[0].length)
    const open = comma + 1 + /^\s*/.exec(source.slice(comma + 1))[0].length
    if (source[comma] !== ',' || source[open] !== '{') {
      continue
    }
    const options = source.slice(open, closing(source, open) + 1)
    if (/\bskip:[^,}]*['"`]/.test(options.replace(/\/\*.*?\*\//g, ''))) {
      return true
    }
  }
  return false
}

const TEST_KIT_IMPORT = /^import \{([^}]*)\} from '@invimport\/test-kit'\n/m

/**
 * A test's `after` hooks run in the order they were registered, which Vitest's `onTestFinished`
 * reverses. `testCleanup` keeps the order, together with the helpers that already use it.
 */
function cleanupHooks(source) {
  const result = source.replace(
    new RegExp(`(${CONTEXT})` + String.raw`\.after\(`, 'g'),
    'testCleanup($1).after(',
  )
  if (result === source || /\btestCleanup\b/.test(source)) {
    return result
  }
  const kit = TEST_KIT_IMPORT.exec(result)
  if (kit) {
    const names = [...kit[1].split(',').map((name) => name.trim()), 'testCleanup'].filter(Boolean)
    return result.replace(kit[0], `import { ${names.join(', ')} } from '@invimport/test-kit'\n`)
  }
  const runner = /^import [^\n]* from 'vitest'\n/m.exec(result)
  return result.replace(
    runner[0],
    `${runner[0]}import { testCleanup } from '@invimport/test-kit'\n`,
  )
}

const CLEARERS = {
  setTimeout: 'clearTimeout',
  setInterval: 'clearInterval',
  setImmediate: 'clearImmediate',
}

/** The built-in runner fakes a timer's clear function with its setter. Vitest fakes only what is listed. */
function withClearers(source) {
  return source.replace(/vi\.useFakeTimers\(\{ toFake:\s*\[([^\]]*)\]/g, (whole, list) => {
    const paired = list.replace(
      /(['"])(setTimeout|setInterval|setImmediate)\1/g,
      (name, quote, setter) => {
        const clearer = `${quote}${CLEARERS[setter]}${quote}`
        return list.includes(clearer) ? name : `${name}, ${clearer}`
      },
    )
    return whole.replace(list, paired)
  })
}

/** Converts one file's source. `notes` lists what is left for a person. */
function convert(source) {
  const found = [...source.matchAll(IMPORT)]
  if (found.length === 0 || found.some(([, clause]) => clause.startsWith('type '))) {
    return { source, notes: ['no single-line value import from node:test'] }
  }
  const imported = found.flatMap(([, clause]) => importedNames(clause))
  const names = [...new Set(imported)]
    .filter((name) => name !== 'mock')
    .map((name) => RENAMED_IMPORTS[name] ?? name)

  let result = spyCalls(source)
    .replace(tracker(String.raw`\.fn\(`), 'vi.fn(')
    .replace(tracker(String.raw`\.timers\.enable\(\{\s*apis:`), 'vi.useFakeTimers({ toFake:')
    .replace(tracker(String.raw`\.timers\.enable\(`), 'vi.useFakeTimers(')
    .replace(tracker(String.raw`\.timers\.tick\(`), 'vi.advanceTimersByTime(')
    .replace(tracker(String.raw`\.timers\.setTime\(`), 'vi.setSystemTime(')
    .replace(tracker(String.raw`\.timers\.reset\(\)`), 'vi.useRealTimers()')
    .replace(tracker(String.raw`\.restoreAll\(\)`), 'vi.restoreAllMocks()')
    .replace(/\.mock\.restore\(\)/g, '.mockRestore()')
    .replace(/\.mock\.calls\[([^\]]+)\]\.arguments\b/g, '.mock.calls[$1]')
    .replace(/\.mock\.callCount\(\)/g, '.mock.calls.length')
  // A file's own helper may be called `before` or `after`; only the runner's hooks are renamed.
  for (const [hook, renamed] of Object.entries(RENAMED_IMPORTS)) {
    if (imported.includes(hook)) {
      result = result.replace(new RegExp(String.raw`(?<![.\w])${hook}\(`, 'g'), `${renamed}(`)
    }
  }
  result = withClearers(runnerOptions(result))

  if (/\bvi\./.test(result) && !names.includes('vi')) {
    names.push('vi')
  }
  // The first import line becomes Vitest's and the others go, so the file imports one runner.
  found.forEach(([line], index) => {
    result = result.replace(
      line,
      index === 0 ? `import { ${names.join(', ')} } from 'vitest'\n` : '',
    )
  })
  result = cleanupHooks(result)

  const notes = []
  if (new RegExp(CONTEXT + String.raw`\.test\(`).test(result)) {
    notes.push('subtests')
  }
  // What is left is a call with no row, such as `mock.reset()`, which also resets the timers.
  const unconverted = String.raw`\.(?:method|fn|timers|restoreAll|reset|module|getter|setter|property)\b`
  if (tracker(unconverted, '').test(result)) {
    notes.push('a mock call with no table row')
  }
  if (
    /\.mock\.calls\b[^\n]*\.arguments\b|\.mock\.(?:resetCalls|mockImplementation)\(/.test(result)
  ) {
    notes.push('a mock-call record with no table row')
  }
  if (hasSkipReason(result)) {
    notes.push('a skip reason the table has no row for')
  }
  const members = String.raw`\.(?:diagnostic|plan|runOnly|todo|skip|signal|name|fullName|assert|waitFor)\b`
  if (new RegExp(CONTEXT + members).test(result)) {
    notes.push('a test-context member with no table row')
  }
  return { source: result, notes }
}

function main(files) {
  const byHand = {}
  for (const file of files) {
    const { source, notes } = convert(readFileSync(file, 'utf8'))
    writeFileSync(file, source)
    if (notes.length > 0) {
      byHand[file] = notes
    }
  }
  console.log(JSON.stringify({ converted: files.length, byHand }, null, 2))
}

module.exports = { convert }

if (require.main === module) {
  main(process.argv.slice(2))
}
