'use strict'

// Which staged changes need an impact analysis. Formatting-only edits and unchanged merge
// results skip the whole check. An unnamed doc, plan or test skips only the surface search;
// the judgment still applies. docs/impact-analysis.md lists the rules.

const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, posix } = require('node:path')

const { entryAt, readBlobs, readTrackedText, searchTracked } = require('./git.cjs')

// Instructions that steer agents or define behaviour: always analysed, even though they are Markdown.
const ALWAYS_ANALYSED = [
  /^\.claude\//,
  /^\.agents\//,
  /^\.codex\//,
  /^\.github\//,
  /^openspec\/specs\//,
  /^openspec\/schemas\//,
  /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/,
]

// Locations a tool reads as data about other files, found by location rather than by name, so no
// file names them. A tool that only checks a file's own content (a linter, a formatter, the test
// placement check) is not listed: it runs in the hooks or CI either way. Add a row when a tool
// starts reading docs, plans or tests this way; docs/impact-analysis.md records the audit.
const LOCATION_READERS = [
  {
    pattern: /^openspec\/changes\/(?!archive\/)[^/]+\/specs\//,
    reader: 'tooling/openspec/overlap.mjs (pnpm openspec:overlap)',
  },
]

const PLAN = /^openspec\/changes\//
const DOCUMENT = /\.(?:md|mdx|markdown|txt|rst)$/i
const DOCS_ASSET = /^docs\/.+\.(?:png|jpe?g|gif|svg|webp)$/i
const TEST_FILE = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|test_[^/]+\.py|[^/]+_test\.py)$/

// Languages Prettier formats. A change is formatting-only when Prettier formats the old and the new
// text identically: formatting preserves meaning, so the two versions mean the same. Embedded
// languages (CSS in template literals) stay unformatted, so template text is compared exactly.
const PRETTIER_FORMATTED = /\.(?:[cm]?[jt]sx?|jsonc?|css|scss)$/i

// Names shared by many files. A reference to one of these by bare name says nothing about which
// file it means, so only the full path counts, except for the root-level file itself.
const SHARED_BASENAMES = new Set([
  'ARCHITECTURE.md',
  'CHANGELOG.md',
  'CODE_GUIDELINES.md',
  'README.md',
  'SKILL.md',
  'TESTING.md',
  'design.md',
  'index.md',
  'notes.md',
  'proposal.md',
  'spec.md',
  'tasks.md',
])

const EXEMPT_REASONS = {
  plan: 'OpenSpec plan or notes',
  docs: 'documentation that no code, script or configuration reads',
  test: 'test file that nothing else imports or names',
  formatting: 'formatting-only change: Prettier formats the old and new versions identically',
  merge: "merge result identical to the merged branch's version",
}

/** The kind of leaf file `path` is, or null. An unnamed leaf skips the surface search. */
/** The tool that reads `path` by location as data about other files, or null. */
function locationReader(path) {
  return LOCATION_READERS.find((entry) => entry.pattern.test(path))?.reader ?? null
}

function leafKind(path) {
  if (ALWAYS_ANALYSED.some((pattern) => pattern.test(path)) || locationReader(path)) {
    return null
  }
  if (PLAN.test(path)) {
    return 'plan'
  }
  if (DOCUMENT.test(path) || DOCS_ASSET.test(path)) {
    return 'docs'
  }
  if (TEST_FILE.test(path)) {
    return 'test'
  }
  return null
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function boundedMention(name, text, { slashBefore }) {
  const before = slashBefore ? '[^\\w.-]' : '[^\\w./-]'
  return new RegExp(`(?:^|${before})${escapeRegex(name)}(?![\\w-])`).test(text)
}

/**
 * Does `text`, a line of the file at `readerPath`, name the file at `path`? It does by the full
 * path, by the path relative to the reader's directory, or by a distinctive basename.
 */
function namesFile(path, text, readerPath) {
  const basename = posix.basename(path)
  const isRootFile = basename === path
  if (!isRootFile && text.includes(path)) {
    return true
  }
  const relative = posix.relative(posix.dirname(readerPath), path)
  const spellings = relative.startsWith('../') ? [relative] : [relative, `./${relative}`]
  if (spellings.some((spelling) => boundedMention(spelling, text, { slashBefore: false }))) {
    return true
  }
  if (joinedPieces(text).some((joined) => joined === path || joined === relative)) {
    return true
  }
  if (isRootFile) {
    return boundedMention(basename, text, { slashBefore: false })
  }
  if (SHARED_BASENAMES.has(basename)) {
    // A bare shared name means this file only to a reader in its directory or below it.
    const insideDirectory = readerPath.startsWith(`${posix.dirname(path)}/`)
    return insideDirectory && boundedMention(basename, text, { slashBefore: false })
  }
  return boundedMention(basename, text, { slashBefore: true })
}

/** Paths built from quoted pieces on one line, such as `ROOT / "backend" / "README.md"`. */
// TODO(#867): every contiguous join is built, so a line with thousands of quoted pieces exhausts the heap.
function joinedPieces(text) {
  const pieces = [...text.matchAll(/(['"`])([^'"`\s]+)\1/g)].map((match) => match[2])
  const joined = []
  for (let start = 0; start < pieces.length; start += 1) {
    for (let end = start + 2; end <= pieces.length; end += 1) {
      joined.push(posix.join(...pieces.slice(start, end)))
    }
  }
  return joined
}

let prettier = null

/** Loaded on first use, so a commit with no formatted-language change never pays for it. */
function formatter() {
  prettier ??= require('prettier')
  return prettier
}

async function formatted(path, text) {
  return formatter().format(text, { filepath: path, embeddedLanguageFormatting: 'off' })
}

/** Do two versions of `path` format identically? A version that does not parse never does. */
async function sameWhenFormatted(path, oldText, newText) {
  if (oldText === newText) {
    return false
  }
  try {
    return (await formatted(path, oldText)) === (await formatted(path, newText))
  } catch {
    return false
  }
}

/**
 * Non-Markdown tracked files that name each candidate path, keyed by path.
 * Plans and the file itself do not count as readers.
 */
/** A test's module name: its file name without the extension, as imports of it spell it. */
function moduleName(path) {
  return posix.basename(path).replace(/\.[^.]+$/, '')
}

/** Does `text` name the test at `path` as a module, as `tests.execution.test_x` or `./a.test` do? */
function namesModule(path, text) {
  return new RegExp(`(?:^|[^\\w-])${escapeRegex(moduleName(path))}(?![\\w-])`).test(text)
}

function namesLeaf(path, match) {
  if (namesFile(path, match.text, match.path)) {
    return true
  }
  return leafKind(path) === 'test' && namesModule(path, match.text)
}

function findReaders(root, source, paths) {
  const readers = new Map(paths.map((path) => [path, []]))
  if (paths.length === 0) {
    return readers
  }
  // A test's module name is part of its basename, so searching for it finds both.
  const terms = paths.map((path) =>
    leafKind(path) === 'test' ? moduleName(path) : posix.basename(path),
  )
  const matches = searchTracked(root, source, [...new Set(terms)], {
    pathspecs: [
      ':(exclude,glob)**/*.md',
      ':(exclude,glob)**/*.mdx',
      ':(exclude,glob)openspec/changes/**',
    ],
  })
  for (const match of matches) {
    for (const path of paths) {
      if (match.path !== path && namesLeaf(path, match)) {
        readers.get(path).push(match)
      }
    }
  }
  return readers
}

function mergeExemption(root, source, change) {
  if (!source.mergeHead) {
    return false
  }
  const renamedAway = change.oldPath && change.oldPath !== change.path && change.status === 'R'
  if (renamedAway && entryAt(root, source.mergeHead, change.oldPath)) {
    // The merged branch kept the old path, so removing it is this resolution's own change.
    return false
  }
  const incoming = entryAt(root, source.mergeHead, change.path)
  if (!incoming) {
    return change.newBlob === null
  }
  return incoming.blob === change.newBlob && incoming.mode === change.newMode
}

/**
 * Prettier's ignore rules as the snapshot has them, not as the working tree does, so `status` and
 * the hook (which stashes unstaged edits) agree. Prettier matches patterns relative to the ignore
 * file, so the snapshot's copy goes in a scratch directory and paths are asked for under it.
 */
function snapshotIgnores(root, source) {
  let directory = null
  return {
    async ignores(path) {
      if (directory === null) {
        directory = mkdtempSync(join(tmpdir(), 'impact-analysis-ignore-'))
        writeFileSync(
          join(directory, '.prettierignore'),
          readTrackedText(root, source, '.prettierignore') ?? '',
        )
      }
      const info = await formatter().getFileInfo(join(directory, path), {
        ignorePath: join(directory, '.prettierignore'),
      })
      return info.ignored || info.inferredParser === null
    },
    close() {
      if (directory !== null) {
        rmSync(directory, { recursive: true, force: true })
      }
    },
  }
}

async function formattingExemption(change, blobs, ignoreRules) {
  if (change.status !== 'M' || change.oldMode !== change.newMode) {
    return false
  }
  if (!PRETTIER_FORMATTED.test(change.path) || (await ignoreRules.ignores(change.path))) {
    return false
  }
  const oldText = blobs.get(change.oldBlob)
  const newText = blobs.get(change.newBlob)
  if (!oldText || !newText) {
    return false
  }
  return sameWhenFormatted(change.path, oldText.toString('utf8'), newText.toString('utf8'))
}

function changePaths(change) {
  return change.oldPath && change.oldPath !== change.path
    ? [change.oldPath, change.path]
    : [change.path]
}

/** A leaf kind shared by every path of the change, or null. */
function changeLeafKind(change) {
  const kinds = changePaths(change).map(leafKind)
  return kinds.every((kind) => kind && kind === kinds[0]) ? kinds[0] : null
}

/** Paths the change takes away: a deleted path, or the old path of a rename. */
function removedPaths(change) {
  if (change.newBlob === null) {
    return [change.path]
  }
  return change.oldPath && change.oldPath !== change.path ? [change.oldPath] : []
}

async function classifyChanges(root, source, changes) {
  const leaves = changes.filter(changeLeafKind)
  const readers = findReaders(root, source, leaves.flatMap(changePaths))
  // A removed path's readers may be removed in the same commit, so look in the base as well.
  const removed = leaves.flatMap(removedPaths)
  const baseReaders = findReaders(root, { kind: 'commit', head: source.base }, removed)
  for (const [path, matches] of baseReaders) {
    readers.get(path).push(...matches)
  }
  const blobs = readBlobs(
    root,
    changes.flatMap((change) => [change.oldBlob, change.newBlob]),
  )
  const ignoreRules = snapshotIgnores(root, source)
  try {
    const classified = []
    for (const change of changes) {
      classified.push(await classifyChange(root, source, change, { readers, blobs, ignoreRules }))
    }
    return classified
  } finally {
    ignoreRules.close()
  }
}

/**
 * Classify one change. `exempt` skips the whole check (formatting, or a merge result taken
 * unchanged). `script` is the surface search. A leaf that nothing else names has no surfaces, so
 * the search is skipped, and the judgment still applies (`exempt` false, `script` false).
 */
async function classifyChange(root, source, change, { readers, blobs, ignoreRules }) {
  if (mergeExemption(root, source, change)) {
    return { ...change, exempt: true, script: false, rule: 'merge', reason: EXEMPT_REASONS.merge }
  }
  const kind = changeLeafKind(change)
  if (kind) {
    const named = changePaths(change).flatMap((path) => readers.get(path) ?? [])
    if (named.length === 0) {
      return { ...change, exempt: false, script: false, rule: kind, reason: EXEMPT_REASONS[kind] }
    }
    if (await formattingExemption(change, blobs, ignoreRules)) {
      return {
        ...change,
        exempt: true,
        script: false,
        rule: 'formatting',
        reason: EXEMPT_REASONS.formatting,
      }
    }
    const first = named[0]
    const more = named.length > 1 ? ` and ${named.length - 1} more` : ''
    return {
      ...change,
      exempt: false,
      script: true,
      rule: null,
      reason: `named by ${first.path}:${first.line}${more}`,
    }
  }
  const locatedBy = changePaths(change).map(locationReader).find(Boolean)
  if (locatedBy) {
    return {
      ...change,
      exempt: false,
      script: true,
      rule: null,
      reason: `read by location by ${locatedBy}`,
    }
  }
  if (await formattingExemption(change, blobs, ignoreRules)) {
    return {
      ...change,
      exempt: true,
      script: false,
      rule: 'formatting',
      reason: EXEMPT_REASONS.formatting,
    }
  }
  return { ...change, exempt: false, script: true, rule: null, reason: null }
}

module.exports = {
  EXEMPT_REASONS,
  classifyChanges,
  leafKind,
  namesFile,
  sameWhenFormatted,
}
