'use strict'

// `node tooling/clock/timer-legacy-shrinks.cjs <base-sha>`: the list of files that still schedule
// timers directly (`legacyTimers` in intake-server/clock-rule.json) may only shrink against the
// pull request's base. Also holds the timer list's other checks, which the tooling test runs on
// the tree: stale entries, counted `clock/no-direct-timers` disables (`realTimeTimers`), and the
// audited member `.setTimeout()` inventory (`socketTimeouts`). See intake-server/CODE_GUIDELINES.md.

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const RULE_FILE = 'intake-server/clock-rule.json'
const PACKAGE = 'intake-server'
const SOURCE = 'intake-server/src'
const CLOCK_MODULE = `${SOURCE}/time/clock.ts`
const TIMER_RULE = 'clock/no-direct-timers'

/**
 * Every listed path the base does not allow. `baseLegacyTimers` is null when the base has no
 * `legacyTimers` key; then a path must already be a file at the base commit. A path git reports as
 * renamed from a listed file takes that file's place, once.
 */
function compare({ baseLegacyTimers, headLegacyTimers, renamedFrom, existsAtBase }) {
  const failures = []
  if (baseLegacyTimers === null) {
    for (const file of headLegacyTimers) {
      if (!existsAtBase(file)) failures.push(`legacyTimers ${file}: not a file at the base commit`)
    }
    return failures
  }
  const allowed = new Set(baseLegacyTimers)
  const used = new Set()
  for (const file of headLegacyTimers) {
    if (allowed.has(file)) continue
    const was = renamedFrom.get(file)
    if (
      was !== undefined &&
      allowed.has(was) &&
      !used.has(was) &&
      !headLegacyTimers.includes(was)
    ) {
      used.add(was)
      continue
    }
    failures.push(`legacyTimers ${file}: not listed at the base commit`)
  }
  return failures
}

function git(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function requireCommit(cwd, base) {
  if (!/^[0-9a-f]{7,64}$/i.test(base ?? '')) throw new Error(`not a commit SHA: ${base}`)
  if (git(cwd, ['cat-file', '-e', `${base}^{commit}`]).status === 0) return
  const fetched = git(cwd, ['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', base])
  if (fetched.status !== 0) throw new Error(`cannot fetch ${base}: ${fetched.stderr.trim()}`)
  if (git(cwd, ['cat-file', '-e', `${base}^{commit}`]).status !== 0)
    throw new Error(`cannot read ${base}`)
}

/** The base's `legacyTimers` list, or null when that commit has no rule file or no `legacyTimers` key. */
function baseLegacyTimers(cwd, base) {
  if (git(cwd, ['cat-file', '-e', `${base}:${RULE_FILE}`]).status !== 0) return null
  const shown = git(cwd, ['show', `${base}:${RULE_FILE}`])
  if (shown.status !== 0)
    throw new Error(`cannot read ${RULE_FILE} at ${base}: ${shown.stderr.trim()}`)
  const parsed = JSON.parse(shown.stdout)
  return Array.isArray(parsed.legacyTimers) ? parsed.legacyTimers : null
}

/**
 * New path to old path, both relative to the package, for files git reports as renamed between the
 * base and the working tree. Git sees only files it tracks, so a moved file must be staged.
 */
function renames(cwd, base) {
  const diff = git(cwd, [
    'diff',
    '--name-status',
    '-M',
    '--diff-filter=R',
    '-z',
    base,
    '--',
    SOURCE,
  ])
  if (diff.status !== 0) throw new Error(`cannot diff against ${base}: ${diff.stderr.trim()}`)
  const fields = diff.stdout.split('\0')
  const found = new Map()
  for (let index = 0; index + 2 < fields.length; index += 3) {
    found.set(
      path.posix.relative(PACKAGE, fields[index + 2]),
      path.posix.relative(PACKAGE, fields[index + 1]),
    )
  }
  return found
}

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

/**
 * Every listed file that should leave `legacyTimers`: one that does not exist, or one
 * `clock/no-direct-timers` no longer reports. `lint` takes repository paths and returns each
 * path's report count.
 */
async function staleFailures(root, legacyTimers, lint) {
  const failures = []
  const present = []
  for (const file of legacyTimers) {
    if (fs.existsSync(path.join(root, PACKAGE, file))) present.push(file)
    else failures.push(`legacyTimers ${file}: no such file`)
  }
  const counts = await lint(present.map((file) => `${PACKAGE}/${file}`))
  for (const file of present) {
    if ((counts.get(`${PACKAGE}/${file}`) ?? 0) === 0)
      failures.push(`legacyTimers ${file}: schedules no timer directly; remove it from the list`)
  }
  return failures
}

function parsedComments(file, text) {
  const ts = require('typescript')
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const seen = new Set()
  const comments = []
  const collect = (ranges) => {
    if (!ranges) return
    for (const range of ranges) {
      if (seen.has(range.pos)) continue
      seen.add(range.pos)
      const raw = text.slice(range.pos, range.end)
      if (range.kind === ts.SyntaxKind.SingleLineCommentTrivia) {
        comments.push(raw.slice(2))
      } else {
        comments.push(raw.slice(2, raw.endsWith('*/') ? -2 : undefined))
      }
    }
  }
  const visit = (node) => {
    collect(ts.getLeadingCommentRanges(text, node.pos))
    collect(ts.getTrailingCommentRanges(text, node.end))
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  collect(ts.getLeadingCommentRanges(text, sourceFile.endOfFileToken.pos))
  return comments
}

function unquoteRuleName(name) {
  const trimmed = name.trim()
  return trimmed.replace(/^(['"])(.*)\1$/, '$2')
}

/**
 * Every disable comment for `clock/no-direct-timers` (or a blanket disable naming no rule, or an
 * inline `eslint` rule override) that is not a scoped `eslint-disable-next-line
 * clock/no-direct-timers -- real time timer: <reason>` counted by `realTimeTimers`.
 */
function timerDisableFailures(root, realTimeTimers) {
  const failures = []
  const expected = new Map(realTimeTimers.map((entry) => [`${PACKAGE}/${entry.file}`, entry]))
  const counted = new Map()
  for (const file of sourceFiles(root)) {
    let count = 0
    for (const comment of parsedComments(file, fs.readFileSync(path.join(root, file), 'utf8'))) {
      const trimmed = comment.trim()
      const inlineRule = /^eslint\s+([\s\S]*)$/.exec(trimmed)
      if (inlineRule && inlineRule[1].includes(TIMER_RULE)) {
        failures.push(
          `${file}: inline eslint rule override for ${TIMER_RULE} is forbidden; use eslint-disable-next-line`,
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
 * Counts member `.setTimeout(...)` calls across `intake-server/src` (excluding `src/time/clock.ts`,
 * `*.test.ts`, and `globalThis.setTimeout`), and verifies them against `socketTimeouts`.
 */
function socketTimeoutFailures(root, socketTimeouts) {
  const ts = require('typescript')
  const failures = []
  const expected = new Map(socketTimeouts.map((entry) => [`${PACKAGE}/${entry.file}`, entry]))
  const counted = new Map()
  for (const file of sourceFiles(root)) {
    if (file === CLOCK_MODULE) continue
    const text = fs.readFileSync(path.join(root, file), 'utf8')
    const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false)
    let count = 0
    const isGlobalReceiver = (expr) =>
      ts.isIdentifier(expr) && (expr.text === 'globalThis' || expr.text === 'global')
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'setTimeout' &&
          !isGlobalReceiver(node.expression.expression)
        ) {
          count += 1
        } else if (
          ts.isElementAccessExpression(node.expression) &&
          node.expression.argumentExpression &&
          (ts.isStringLiteral(node.expression.argumentExpression) ||
            ts.isNoSubstitutionTemplateLiteral(node.expression.argumentExpression)) &&
          node.expression.argumentExpression.text === 'setTimeout' &&
          !isGlobalReceiver(node.expression.expression)
        ) {
          count += 1
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(parsed)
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

function main(argv, cwd = process.cwd()) {
  const base = argv[0]
  requireCommit(cwd, base)
  const rule = JSON.parse(fs.readFileSync(path.join(cwd, RULE_FILE), 'utf8'))
  const failures = [
    ...compare({
      baseLegacyTimers: baseLegacyTimers(cwd, base),
      headLegacyTimers: rule.legacyTimers ?? [],
      renamedFrom: renames(cwd, base),
      existsAtBase: (file) =>
        git(cwd, ['cat-file', '-e', `${base}:${PACKAGE}/${file}`]).status === 0,
    }),
    ...timerDisableFailures(cwd, rule.realTimeTimers ?? []),
    ...socketTimeoutFailures(cwd, rule.socketTimeouts ?? []),
  ]
  failures.forEach((failure) => console.log(failure))
  console.log(
    failures.length === 0
      ? 'The direct timer list and audits are clean.'
      : `${failures.length} direct timer check failure(s)`,
  )
  return failures.length === 0 ? 0 : 1
}

module.exports = {
  compare,
  main,
  socketTimeoutFailures,
  staleFailures,
  timerDisableFailures,
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
