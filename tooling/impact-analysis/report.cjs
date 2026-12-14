'use strict'

// The impact report: for each change that needs analysis, the code, tests, docs and configuration
// it can reach. It lists where to look; deciding what breaks stays with the reader.

const { posix } = require('node:path')

const { classifyChanges, namesFile } = require('./classify.cjs')
const { changedFiles, diffHunks, searchTracked, readBlobs } = require('./git.cjs')
const { buildGraph, importerLayers } = require('./graph.cjs')
const { ownerOf, pathNotes } = require('./owners.cjs')
const { changedSymbols } = require('./symbols.cjs')

const TEST_FILE =
  /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|test_[^/]+\.py|[^/]+_test\.py|conftest\.py)$|(?:^|\/)tests?\//
const MARKDOWN = /\.(?:md|mdx|markdown)$/i
const BINARY_SAMPLE_BYTES = 8000
const MIN_SEARCHABLE_LENGTH = 3

// Names too common for a whole-repository search to say anything about this change.
const COMMON_NAMES = new Set(
  (
    'close config constructor create data default delete error format get handler id index init ' +
    'items key load main message name open options parse path props read render result run save ' +
    'set setup start state stop test text type update value write'
  ).split(' '),
)

// Plans describe intended or past code, not readers of it; searching them only adds noise.
const SEARCH_EXCLUSIONS = [':(exclude,glob)openspec/changes/**']

const DEFAULT_LIMITS = { depth: 2, symbols: 12, sites: 6, files: 12 }
const FULL_LIMITS = { depth: 4, symbols: Infinity, sites: Infinity, files: Infinity }

function textOf(blobs, sha) {
  if (!sha || !blobs.has(sha)) {
    return null
  }
  const buffer = blobs.get(sha)
  if (buffer.subarray(0, BINARY_SAMPLE_BYTES).includes(0)) {
    return null
  }
  return buffer.toString('utf8')
}

function searchableSymbols(symbols, limit) {
  const ordered = [...symbols.removedExports, ...symbols.reachable]
  const unique = [...new Set(ordered)].filter(
    (name) =>
      name.length >= MIN_SEARCHABLE_LENGTH && !name.startsWith('__') && !COMMON_NAMES.has(name),
  )
  return unique.slice(0, limit)
}

function changePaths(change) {
  return [...new Set([change.path, change.oldPath].filter(Boolean))]
}

function wordPattern(name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`)
}

function codeBeforeDocs(left, right) {
  return Number(MARKDOWN.test(left.path)) - Number(MARKDOWN.test(right.path))
}

/** One search for every name; each name keeps the lines that use it, outside its own file. */
function referenceSearch(root, source, wanted) {
  const names = [...new Set(wanted.flatMap((entry) => entry.names))]
  const matches = searchTracked(root, source, names, { word: true, pathspecs: SEARCH_EXCLUSIONS })
  const patterns = new Map(names.map((name) => [name, wordPattern(name)]))
  return wanted.map(({ names: own, paths }) =>
    own.map((name) => {
      const pattern = patterns.get(name)
      const sites = matches
        .filter((site) => !paths.includes(site.path) && pattern.test(site.text))
        .sort(codeBeforeDocs)
      const files = new Set(sites.map((site) => site.path))
      return { symbol: name, total: sites.length, files: files.size, sites }
    }),
  )
}

/** One search for every changed path; each change keeps the lines that name it. */
function pathMentions(root, source, changes) {
  const basenames = [...new Set(changes.flatMap(changePaths).map((path) => posix.basename(path)))]
  const matches = searchTracked(root, source, basenames, { pathspecs: SEARCH_EXCLUSIONS })
  return changes.map((change) => {
    const paths = changePaths(change)
    return matches.filter(
      (match) =>
        !paths.includes(match.path) &&
        paths.some((path) => namesFile(path, match.text, match.path)),
    )
  })
}

function importersOfChange(graphs, change, depth) {
  const layers = []
  if (change.newBlob) {
    layers.push(...importerLayers(graphs.after, change.path, depth))
  }
  if (
    change.oldPath &&
    (change.status === 'D' || change.oldPath !== change.path) &&
    graphs.before
  ) {
    importerLayers(graphs.before, change.oldPath, depth).forEach((layer, index) => {
      layers[index] = [...new Set([...(layers[index] ?? []), ...layer])].sort()
    })
  }
  return layers
}

function testsFor(change, importerFiles, references, mentions, graph) {
  const tests = new Set(importerFiles.filter((path) => TEST_FILE.test(path)))
  for (const reference of references) {
    reference.sites
      .filter((site) => TEST_FILE.test(site.path))
      .forEach((site) => tests.add(site.path))
  }
  mentions
    .filter((mention) => TEST_FILE.test(mention.path))
    .forEach((mention) => tests.add(mention.path))
  const stem = posix.basename(change.path).replace(/\.[^.]+$/, '')
  for (const path of graph.paths) {
    const name = posix.basename(path)
    if (
      (name.startsWith(`${stem}.`) && name.includes('.test.')) ||
      name.startsWith(`${stem}.spec.`) ||
      name === `test_${stem}.py`
    ) {
      tests.add(path)
    }
  }
  tests.delete(change.path)
  return [...tests].sort()
}

function symbolsOf(root, blobs, change) {
  const oldText = textOf(blobs, change.oldBlob)
  const newText = textOf(blobs, change.newBlob)
  const hunks =
    oldText !== null && newText !== null ? diffHunks(root, change.oldBlob, change.newBlob) : null
  return changedSymbols(change.path, oldText, newText, hunks)
}

function assembleFile(context, change, symbols, references, mentions) {
  const { graphs, limits, staged } = context
  const importers = importersOfChange(graphs, change, limits.depth)
  const owner = ownerOf(change.path)
  const trackedBlob = (path) => graphs.after.blobOf.get(path) ?? null
  return {
    path: change.path,
    oldPath: change.oldPath,
    status: change.status,
    reason: change.reason,
    symbols,
    importers,
    references,
    mentions: {
      code: mentions.filter((mention) => !MARKDOWN.test(mention.path)),
      docs: mentions.filter((mention) => MARKDOWN.test(mention.path)),
    },
    tests: testsFor(change, importers.flat(), references, mentions, graphs.after),
    guides: owner ? owner.guides : [],
    checks: owner ? owner.checks : [],
    notes: pathNotes(change, staged, trackedBlob),
  }
}

function hasRemovedPaths(changes) {
  return changes.some(
    (change) => change.oldPath && (change.status === 'D' || change.oldPath !== change.path),
  )
}

/** Build the report for `source`. `full` lifts the display caps and deepens the importer walk. */
async function buildReport(root, source, { full = false, depth } = {}) {
  const limits = { ...(full ? FULL_LIMITS : DEFAULT_LIMITS) }
  if (depth) {
    limits.depth = depth
  }
  const classified = await classifyChanges(root, source, changedFiles(root, source))
  const needed = classified.filter((change) => change.script)
  const judgment = classified.filter((change) => !change.exempt && !change.script)
  const exempt = classified.filter((change) => change.exempt)
  if (needed.length === 0) {
    return { source, classified, needed, judgment, exempt, files: [], limits }
  }
  const graphs = {
    after: buildGraph(root, source),
    before: hasRemovedPaths(needed)
      ? buildGraph(root, { kind: 'commit', head: source.base })
      : null,
  }
  const blobs = readBlobs(
    root,
    needed.flatMap((change) => [change.oldBlob, change.newBlob]),
  )
  const symbols = needed.map((change) => symbolsOf(root, blobs, change))
  const references = referenceSearch(
    root,
    source,
    needed.map((change, index) => ({
      names: searchableSymbols(symbols[index], limits.symbols),
      paths: changePaths(change),
    })),
  )
  const mentions = pathMentions(root, source, needed)
  const staged = new Map(classified.map((change) => [change.path, change.newBlob]))
  const context = { graphs, limits, staged }
  const files = needed.map((change, index) =>
    assembleFile(context, change, symbols[index], references[index], mentions[index]),
  )
  return { source, classified, needed, judgment, exempt, files, limits }
}

const STATUS_NAMES = {
  A: 'added',
  M: 'modified',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'type changed',
}

function capped(items, limit, render) {
  const shown = items.slice(0, limit).map(render)
  if (items.length > limit) {
    shown.push(`… ${items.length - limit} more (use --full)`)
  }
  return shown
}

function code(text) {
  return `\`${text}\``
}

function siteLine(site) {
  const text = site.text.trim().slice(0, 110)
  return `${site.path}:${site.line}  ${text}`
}

function renderFile(file, limits) {
  const lines = []
  const status = STATUS_NAMES[file.status] ?? file.status
  const renamed = file.oldPath && file.oldPath !== file.path ? ` from ${code(file.oldPath)}` : ''
  lines.push(`## ${code(file.path)} (${status}${renamed})`, '')
  if (file.reason) {
    lines.push(`Not exempt: ${file.reason}.`, '')
  }
  const { symbols } = file
  if (symbols.removedExports.length > 0) {
    lines.push(
      `**Removed exports:** ${symbols.removedExports.map(code).join(', ')}. Each match below is a candidate caller to check: the search matches whole words, not uses.`,
    )
  }
  if (symbols.removedReExports.length > 0) {
    const sources = symbols.removedReExports.map((source) => code(`export * from '${source}'`))
    lines.push(
      `**Removed re-exports:** ${sources.join(', ')}. Every name those modules provided through this file is a candidate removed export: check what each importer below takes from it.`,
    )
  }
  if (symbols.addedExports.length > 0) {
    lines.push(`Added exports: ${symbols.addedExports.map(code).join(', ')}`)
  }
  if (symbols.touched.length > 0) {
    lines.push(
      `Touched declarations: ${capped(symbols.touched, limits.files * 2, code).join(', ')}`,
    )
  }
  // TODO(#709): direct importers past the cap are hidden unless the report runs with --full.
  file.importers.forEach((layer, index) => {
    const label = index === 0 ? 'Direct importers' : `Importers ${index + 1} steps away`
    lines.push(
      '',
      `${label} (${layer.length}):`,
      ...capped(layer, limits.files, (path) => `- ${path}`),
    )
  })
  if (file.importers.length === 0 && symbols.language) {
    lines.push(
      '',
      'Importers: none found by static import (check the references and mentions below).',
    )
  }
  const found = file.references.filter((reference) => reference.total > 0)
  if (found.length > 0) {
    lines.push('', 'References to touched names elsewhere:')
    for (const reference of found) {
      lines.push(
        `- ${code(reference.symbol)}: ${reference.total} lines in ${reference.files} files`,
      )
      reference.sites.slice(0, limits.sites).forEach((site) => lines.push(`  - ${siteLine(site)}`))
      if (reference.total > limits.sites) {
        lines.push(`  - … run \`pnpm impact refs ${reference.symbol}\` for all`)
      }
    }
  }
  if (file.mentions.code.length > 0) {
    lines.push(
      '',
      'Code, scripts and configuration that name this path:',
      ...capped(file.mentions.code, limits.files, (site) => `- ${siteLine(site)}`),
    )
  }
  if (file.mentions.docs.length > 0) {
    lines.push(
      '',
      'Docs that name this path (check they still describe the code):',
      ...capped(file.mentions.docs, limits.files, (site) => `- ${siteLine(site)}`),
    )
  }
  lines.push(
    '',
    file.tests.length > 0
      ? 'Tests that reach it:'
      : 'Tests that reach it: none found. Consider whether the change needs one.',
  )
  lines.push(...capped(file.tests, limits.files, (path) => `- ${path}`))
  if (file.guides.length > 0 || file.checks.length > 0) {
    lines.push(
      '',
      `Guidelines: ${file.guides.join(', ')}`,
      `Checks: ${file.checks.map(code).join('; ')}`,
    )
  }
  if (file.notes.length > 0) {
    lines.push('', ...file.notes.map((note) => `> ${note}`))
  }
  lines.push('')
  return lines
}

/** Markdown for people and agents. `checklist` is the text that closes the report. */
function renderReport(report, checklist) {
  const where =
    report.source.kind === 'index'
      ? 'staged changes'
      : `changes since ${report.source.base.slice(0, 12)}`
  const lines = [`# Impact report: ${where}`, '']
  const judgment = report.judgment ?? []
  lines.push(
    `${report.needed.length} file(s) need a surface search; ${judgment.length} need a judgment only; ${report.exempt.length} exempt.`,
    '',
  )
  if (judgment.length > 0) {
    lines.push(
      'Judgment only (no surface search):',
      ...judgment.map((change) => `- ${change.path}: ${change.reason}`),
      '',
    )
  }
  if (report.exempt.length > 0) {
    lines.push(
      'Exempt:',
      ...report.exempt.map((change) => `- ${change.path}: ${change.reason}`),
      '',
    )
  }
  if (report.needed.length === 0) {
    lines.push(
      judgment.length === 0
        ? 'Nothing needs an impact analysis.'
        : 'No file has surfaces for the search to list. The judgment, including the adversarial pass, is still acknowledged.',
    )
    if (judgment.length > 0) {
      lines.push('', checklist)
    }
    return lines.join('\n')
  }
  for (const file of report.files) {
    lines.push(...renderFile(file, report.limits))
  }
  lines.push(checklist)
  return lines.join('\n')
}

module.exports = { buildReport, renderReport }
