'use strict'

// `node tooling/clock/timer-audits.cjs`: the checks on intake-server/clock-rule.json's timer
// exceptions that lint cannot make. Every `clock/no-direct-timers` disable is a counted
// `realTimeTimers` entry with a reason, and every member `.setTimeout()` call is counted under
// `socketTimeouts`. The TypeScript lint job runs it, including on changes CI classifies as
// comment-only. See intake-server/CODE_GUIDELINES.md.

const fs = require('node:fs')
const path = require('node:path')
const { parser: tsParser } = require('typescript-eslint')
const {
  buildReferenceMap,
  classifyReceiver,
  staticPropertyName,
  unwrapExpression,
} = require('./ast-helpers.cjs')

const RULE_FILE = 'intake-server/clock-rule.json'
const PACKAGE = 'intake-server'
const SOURCE = 'intake-server/src'
const CLOCK_MODULE = `${SOURCE}/time/clock.ts`
const TIMER_RULE = 'clock/no-direct-timers'

function sourceFiles(root, dir = SOURCE) {
  const full = path.join(root, dir)
  if (!fs.existsSync(full)) return []
  const found = []
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const file = `${dir}/${entry.name}`
    if (entry.isDirectory()) found.push(...sourceFiles(root, file))
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) found.push(file)
  }
  return found
}

function parseForAudit(file, text) {
  return tsParser.parseForESLint(text, {
    filePath: file,
    comment: true,
    range: true,
    loc: true,
    sourceType: 'module',
  })
}

function parsedComments(file, text) {
  return parseForAudit(file, text).ast.comments ?? []
}

function unquoteRuleName(name) {
  const trimmed = name.trim()
  return trimmed.replace(/^(['"])(.*)\1$/, '$2')
}

/**
 * Every disable comment for `clock/no-direct-timers` (or a blanket disable naming no rule, or an
 * inline `/* eslint ... *\/` rule configuration comment) that is not a scoped
 * `eslint-disable-next-line clock/no-direct-timers -- real time timer: <reason>` counted by
 * `realTimeTimers`.
 */
function timerDisableFailures(root, realTimeTimers) {
  const failures = []
  const expected = new Map(realTimeTimers.map((entry) => [`${PACKAGE}/${entry.file}`, entry]))
  const counted = new Map()
  for (const file of sourceFiles(root)) {
    let count = 0
    for (const comment of parsedComments(file, fs.readFileSync(path.join(root, file), 'utf8'))) {
      const trimmed = comment.value.trim()
      if (comment.type === 'Block' && /^eslint(?:\s|$)/.test(trimmed)) {
        failures.push(
          `${file}: inline eslint rule override is forbidden; use eslint-disable-next-line`,
        )
        continue
      }
      const match = /^eslint-disable(-next-line|-line)?(?:\s+([\s\S]*))?$/.exec(trimmed)
      if (!match) continue
      const kind = match[1] ?? ''
      const rest = match[2] ?? ''
      const [rulesPart, ...reasonParts] = rest.split('--')
      const reason = reasonParts.join('--')
      const ruleList = rulesPart.split(',').map(unquoteRuleName).filter(Boolean)
      const isBlanket = ruleList.length === 0
      const namesTimer = ruleList.includes(TIMER_RULE)
      if (!isBlanket && !namesTimer) continue
      if (kind !== '-next-line' || isBlanket || ruleList.length !== 1) {
        failures.push(
          `${file}: only "eslint-disable-next-line ${TIMER_RULE} -- real time timer: <reason>" is allowed`,
        )
        continue
      }
      count += 1
      if (!/^\s*real time timer: \S/.test(reason))
        failures.push(
          `${file}: a disable comment for ${TIMER_RULE} needs "-- real time timer: <reason>"`,
        )
    }
    if (count > 0) counted.set(file, count)
  }
  for (const [file, count] of counted) {
    const entry = expected.get(file)
    if (!entry)
      failures.push(`${file}: ${count} timer disable comment(s) with no realTimeTimers entry`)
    else if (entry.timers !== count)
      failures.push(
        `${file}: ${count} timer disable comment(s), realTimeTimers says ${entry.timers}`,
      )
  }
  for (const [file, entry] of expected) {
    if (!counted.has(file))
      failures.push(`${file}: realTimeTimers says ${entry.timers}, found none`)
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '')
      failures.push(`${file}: realTimeTimers entry has no reason`)
  }
  return failures
}

/**
 * Counts member `.setTimeout(...)` calls (dot or bracket form) across `intake-server/src`
 * (excluding `src/time/clock.ts`, `*.test.ts`, and unshadowed global receivers), using the same
 * `@typescript-eslint/parser` AST, scope manager, and `classifyReceiver` helper as ESLint, and
 * verifies them against `socketTimeouts`.
 */
function socketTimeoutFailures(root, socketTimeouts) {
  const failures = []
  const expected = new Map(socketTimeouts.map((entry) => [`${PACKAGE}/${entry.file}`, entry]))
  const counted = new Map()
  for (const file of sourceFiles(root)) {
    if (file === CLOCK_MODULE) continue
    const text = fs.readFileSync(path.join(root, file), 'utf8')
    const { ast, scopeManager, visitorKeys } = parseForAudit(file, text)
    const refMap = buildReferenceMap(scopeManager)
    let count = 0
    const visit = (node) => {
      if (!node || typeof node !== 'object') return
      if (node.type === 'CallExpression') {
        const callee = unwrapExpression(node.callee)
        if (
          callee?.type === 'MemberExpression' &&
          staticPropertyName(callee, refMap) === 'setTimeout' &&
          classifyReceiver(refMap, callee.object) !== 'global'
        ) {
          count += 1
        }
      }
      for (const key of visitorKeys[node.type] ?? []) {
        const child = node[key]
        if (Array.isArray(child)) {
          for (const item of child) visit(item)
        } else if (child && typeof child.type === 'string') {
          visit(child)
        }
      }
    }
    visit(ast)
    if (count > 0) counted.set(file, count)
  }
  for (const [file, count] of counted) {
    const entry = expected.get(file)
    if (!entry)
      failures.push(`${file}: ${count} member .setTimeout() call(s) with no socketTimeouts entry`)
    else if (entry.calls !== count)
      failures.push(
        `${file}: ${count} member .setTimeout() call(s), socketTimeouts says ${entry.calls}`,
      )
  }
  for (const [file, entry] of expected) {
    if (!counted.has(file)) failures.push(`${file}: socketTimeouts says ${entry.calls}, found none`)
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '')
      failures.push(`${file}: socketTimeouts entry has no reason`)
  }
  return failures
}

function main(cwd = process.cwd()) {
  const rule = JSON.parse(fs.readFileSync(path.join(cwd, RULE_FILE), 'utf8'))
  const failures = [
    ...timerDisableFailures(cwd, rule.realTimeTimers ?? []),
    ...socketTimeoutFailures(cwd, rule.socketTimeouts ?? []),
  ]
  failures.forEach((failure) => console.log(failure))
  console.log(
    failures.length === 0
      ? 'The timer audits are clean.'
      : `${failures.length} timer audit failure(s)`,
  )
  return failures.length === 0 ? 0 : 1
}

module.exports = { main, socketTimeoutFailures, timerDisableFailures }

if (require.main === module) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
