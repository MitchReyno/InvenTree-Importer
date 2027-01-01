#!/usr/bin/env node
// Impact-analysis tools and the pre-commit gate that requires them. `pnpm impact help` lists the
// commands; docs/impact-analysis.md is the guide.
//
// Usage: node tooling/impact-analysis/cli.cjs <status|report|ack|importers|refs|gate|help> [...]
'use strict'

const { readFileSync } = require('node:fs')
const { parseArgs } = require('node:util')

const { classifyChanges } = require('./classify.cjs')
const {
  branchSource,
  changedFiles,
  searchTracked,
  repositoryRoot,
  readTrackedText,
  stagedSource,
} = require('./git.cjs')
const { buildGraph, importerLayers } = require('./graph.cjs')
const { CHECKLIST, HELP, MIN_SUMMARY_LENGTH, USAGE, gateFailure } = require('./guide.cjs')
const { entriesOf, readRecord, uncoveredEntries, writeRecord } = require('./record.cjs')
const { buildReport, renderReport } = require('./report.cjs')

class UsageError extends Error {}

async function stagedClassification(root) {
  const source = stagedSource(root)
  const classified = await classifyChanges(root, source, changedFiles(root, source))
  const surfaces = classified.filter((change) => change.script)
  const judgment = classified.filter((change) => !change.exempt && !change.script)
  const exempt = classified.filter((change) => change.exempt)
  const check = classified.filter((change) => !change.exempt)
  return {
    source,
    needed: surfaces,
    judgment,
    exempt,
    check,
    entries: entriesOf(check),
    surfaceEntries: entriesOf(surfaces),
  }
}

async function gate(root) {
  const { check, exempt, entries } = await stagedClassification(root)
  if (check.length === 0) {
    return 0
  }
  const acknowledgement = readRecord(root, 'ack')
  const uncovered = uncoveredEntries(acknowledgement, entries)
  if (acknowledgement && uncovered.length === 0) {
    return 0
  }
  console.error(
    gateFailure({ needed: check, exempt, uncovered, acknowledged: Boolean(acknowledgement) }),
  )
  return 1
}

async function status(root) {
  const { needed, judgment, exempt, entries } = await stagedClassification(root)
  if (needed.length + judgment.length + exempt.length === 0) {
    console.log('Nothing is staged.')
    return 0
  }
  for (const change of exempt) {
    console.log(`exempt  ${change.status} ${change.path}: ${change.reason}`)
  }
  for (const change of judgment) {
    console.log(`judgment ${change.status} ${change.path}: ${change.reason}`)
  }
  for (const change of needed) {
    const why = change.reason ? ` (${change.reason})` : ''
    console.log(`needs   ${change.status} ${change.path}${why}`)
  }
  if (needed.length + judgment.length === 0) {
    console.log('\nNo impact analysis is needed for this commit.')
    return 0
  }
  const uncovered = uncoveredEntries(readRecord(root, 'ack'), entries)
  if (uncovered.length === 0) {
    console.log('\nAcknowledged: the commit hook will pass.')
  } else {
    console.log(`\nNot acknowledged: ${uncovered.map((entry) => entry.path).join(', ')}`)
    console.log(
      'Work through the judgment, including the adversarial pass, then `pnpm impact ack --summary "..." --adversarial "..."`.',
    )
    if (needed.length > 0) {
      console.log('Run `pnpm impact report` first: a file here has surfaces for it to list.')
    }
  }
  return 0
}

async function report(root, options) {
  const source = options.base ? branchSource(root, options.base) : stagedSource(root)
  const result = await buildReport(root, source, { full: options.full, depth: options.depth })
  const revision = source.kind === 'index' ? '' : source.head
  const policyPath = 'tooling/docs/policy.json'
  if (readTrackedText(root, source, policyPath) !== null) {
    const { analyse, render } = require('../docs/report.cjs')
    const { trees } = require('../docs/snapshot.cjs')
    const optionsForDocs = revision ? { base: source.base, head: revision } : { staged: true }
    const documentation = analyse(trees(root, optionsForDocs))
    if (options.json) {
      result.documentation = documentation
    } else {
      console.log('## Documentation impact\n' + render(documentation))
    }
  }
  if (source.kind === 'index') {
    // Every staged report replaces the last, an empty one included.
    writeRecord(root, 'report', { entries: entriesOf(result.needed) })
  }
  if (options.json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(renderReport(result, CHECKLIST))
  }
  return 0
}

function readSummary(options) {
  const text = options['summary-file']
    ? readFileSync(options['summary-file'], 'utf8')
    : options.summary
  return (text ?? '').trim()
}

function summaryProblem(summary) {
  return textProblem(
    summary,
    'a summary',
    'what you checked, what you found and what you fixed',
    /<what you checked/i,
  )
}

function textProblem(text, name, contents, placeholder) {
  if (text.length < MIN_SUMMARY_LENGTH) {
    return `Give ${name} of at least ${MIN_SUMMARY_LENGTH} characters: ${contents}.`
  }
  if (placeholder.test(text)) {
    return 'Replace the example text with your own account.'
  }
  return null
}

async function acknowledge(root, options) {
  const { check, needed, entries, surfaceEntries } = await stagedClassification(root)
  if (check.length === 0) {
    console.log('No staged change needs an impact analysis; nothing to acknowledge.')
    return 0
  }
  if (needed.length > 0) {
    const unreported = uncoveredEntries(readRecord(root, 'report'), surfaceEntries)
    if (unreported.length > 0) {
      console.error(
        'Run `pnpm impact report` on the staged changes first. The last report does not cover:',
      )
      unreported.forEach((entry) =>
        console.error(
          `  ${entry.path}: ${entry.why === 'changed since' ? 'changed since the report' : 'not in the report'}`,
        ),
      )
      return 1
    }
  }
  const summary = readSummary(options)
  const problem = summaryProblem(summary)
  if (problem) {
    console.error(problem)
    return 1
  }
  const adversarial = (options.adversarial ?? '').trim()
  const adversarialProblem = textProblem(
    adversarial,
    'an adversarial pass',
    'what you tried to break and what you found',
    /<what you tried/i,
  )
  if (adversarialProblem) {
    console.error(adversarialProblem)
    return 1
  }
  writeRecord(root, 'ack', { entries, summary, adversarial })
  console.log(
    `Impact analysis acknowledged for ${check.length} staged file(s). Commit now; editing them again voids the acknowledgement.`,
  )
  return 0
}

function importers(root, positionals, options) {
  const [path] = positionals
  if (!path) {
    throw new UsageError('importers needs a repository-relative path')
  }
  const source = options.base ? branchSource(root, options.base) : stagedSource(root)
  const graph = buildGraph(root, source)
  if (!graph.paths.has(path)) {
    console.error(`${path} is not tracked in the ${source.kind === 'index' ? 'index' : 'branch'}.`)
    return 1
  }
  const layers = importerLayers(graph, path, options.depth ?? 3)
  if (layers.length === 0) {
    console.log(`No file imports ${path} statically. Try \`pnpm impact refs\` for its names.`)
  }
  layers.forEach((layer, index) => {
    console.log(`${index === 0 ? 'Direct' : `${index + 1} steps away`} (${layer.length}):`)
    layer.forEach((importer) => console.log(`  ${importer}`))
  })
  return 0
}

function refs(root, positionals) {
  const [name] = positionals
  if (!name) {
    throw new UsageError('refs needs a name to search for')
  }
  const sites = searchTracked(root, stagedSource(root), [name], { word: true })
  if (sites.length === 0) {
    console.log(`No tracked file uses ${name}.`)
  }
  sites.forEach((site) => console.log(`${site.path}:${site.line}  ${site.text.trim()}`))
  return 0
}

const OPTIONS = {
  base: { type: 'string' },
  depth: { type: 'string' },
  full: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  json: { type: 'boolean' },
  summary: { type: 'string' },
  adversarial: { type: 'string' },
  'summary-file': { type: 'string' },
}

function parse(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: OPTIONS,
    allowPositionals: true,
  })
  if (values.depth !== undefined) {
    const depth = Number(values.depth)
    if (!Number.isInteger(depth) || depth < 1) {
      throw new UsageError('--depth must be a whole number of at least 1')
    }
    values.depth = depth
  }
  return { command: positionals[0] ?? 'help', positionals: positionals.slice(1), options: values }
}

async function main(argv) {
  const { command, positionals, options } = parse(argv)
  if (command === 'help' || options.help) {
    console.log(HELP)
    return 0
  }
  const root = repositoryRoot(process.cwd())
  switch (command) {
    case 'gate':
      return gate(root)
    case 'status':
      return status(root)
    case 'report':
      return report(root, options)
    case 'ack':
      return acknowledge(root, options)
    case 'importers':
      return importers(root, positionals, options)
    case 'refs':
      return refs(root, positionals)
    default:
      throw new UsageError(`unknown command: ${command}`)
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (status) => {
      process.exitCode = status
    },
    (error) => {
      if (error instanceof UsageError || error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
        console.error(`${error.message}\n\n${USAGE}`)
        process.exitCode = 2
        return
      }
      console.error(error)
      process.exitCode = 1
    },
  )
}

module.exports = { main }
