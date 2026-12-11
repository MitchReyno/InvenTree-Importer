'use strict'

// Which staged changes need an impact analysis. A change is exempt only when nothing else can
// depend on it; docs/impact-analysis.md lists the rules for readers.

const { posix } = require('node:path')

const { blobAt, searchTracked, readBlobs } = require('./git.cjs')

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

const PLAN = /^openspec\/changes\//
const DOCUMENT = /\.(?:md|mdx|markdown|txt|rst)$/i
const DOCS_ASSET = /^docs\/.+\.(?:png|jpe?g|gif|svg|webp)$/i
const TEST_FILE = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|test_[^/]+\.py|[^/]+_test\.py)$/

// Languages where a change of whitespace between tokens cannot change behaviour. Python, YAML and
// Markdown are left out: their indentation or line breaks carry meaning.
const WHITESPACE_INSENSITIVE = /\.(?:[cm]?[jt]sx?|jsonc?|css|scss|html?)$/i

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
  whitespace:
    'whitespace-only change in a language where whitespace between tokens is not meaningful',
  merge: "merge result identical to the merged branch's version",
}

/** The kind of leaf file `path` is, or null. A leaf is exempt unless something names it. */
function leafKind(path) {
  if (ALWAYS_ANALYSED.some((pattern) => pattern.test(path))) {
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

/** Does `text` name the file at `path`, by its full path or a distinctive basename? */
function namesFile(path, text) {
  const basename = posix.basename(path)
  const isRootFile = basename === path
  if (!isRootFile && text.includes(path)) {
    return true
  }
  if (!isRootFile && SHARED_BASENAMES.has(basename)) {
    return false
  }
  const bounded = new RegExp(`(?:^|[^\\w./-])${escapeRegex(basename)}(?![\\w-])`)
  return bounded.test(text)
}

/** Collapse whitespace so that only changes between tokens remain visible. */
function tokenText(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/ ?([^\w$ ]) ?/g, '$1')
    .trim()
}

function isWhitespaceOnly(oldText, newText) {
  return oldText !== newText && tokenText(oldText) === tokenText(newText)
}

/**
 * Non-Markdown tracked files that name each candidate path, keyed by path.
 * Plans and the file itself do not count as readers.
 */
function findReaders(root, source, paths) {
  const readers = new Map(paths.map((path) => [path, []]))
  if (paths.length === 0) {
    return readers
  }
  const basenames = [...new Set(paths.map((path) => posix.basename(path)))]
  const matches = searchTracked(root, source, basenames, {
    pathspecs: [
      ':(exclude,glob)**/*.md',
      ':(exclude,glob)**/*.mdx',
      ':(exclude,glob)openspec/changes/**',
    ],
  })
  for (const match of matches) {
    for (const path of paths) {
      if (match.path !== path && namesFile(path, match.text)) {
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
  return blobAt(root, source.mergeHead, change.path) === change.newBlob
}

function whitespaceExemption(change, blobs) {
  if (change.status !== 'M' || change.oldMode !== change.newMode) {
    return false
  }
  if (!WHITESPACE_INSENSITIVE.test(change.path)) {
    return false
  }
  const oldText = blobs.get(change.oldBlob)
  const newText = blobs.get(change.newBlob)
  if (!oldText || !newText) {
    return false
  }
  return isWhitespaceOnly(oldText.toString('utf8'), newText.toString('utf8'))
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

/**
 * Classify each change as exempt (with the rule) or needing analysis (with why).
 * Returns the changes with `exempt`, `rule` and `reason` added.
 */
function classifyChanges(root, source, changes) {
  const leafPaths = changes.filter(changeLeafKind).flatMap(changePaths)
  const readers = findReaders(root, source, leafPaths)
  const blobs = readBlobs(
    root,
    changes.flatMap((change) => [change.oldBlob, change.newBlob]),
  )
  return changes.map((change) => classifyChange(root, source, change, readers, blobs))
}

function classifyChange(root, source, change, readers, blobs) {
  if (mergeExemption(root, source, change)) {
    return { ...change, exempt: true, rule: 'merge', reason: EXEMPT_REASONS.merge }
  }
  const kind = changeLeafKind(change)
  if (kind) {
    const named = changePaths(change).flatMap((path) => readers.get(path) ?? [])
    if (named.length === 0) {
      return { ...change, exempt: true, rule: kind, reason: EXEMPT_REASONS[kind] }
    }
    const first = named[0]
    const more = named.length > 1 ? ` and ${named.length - 1} more` : ''
    return {
      ...change,
      exempt: false,
      rule: null,
      reason: `named by ${first.path}:${first.line}${more}`,
    }
  }
  if (whitespaceExemption(change, blobs)) {
    return { ...change, exempt: true, rule: 'whitespace', reason: EXEMPT_REASONS.whitespace }
  }
  return { ...change, exempt: false, rule: null, reason: null }
}

module.exports = {
  EXEMPT_REASONS,
  classifyChanges,
  isWhitespaceOnly,
  leafKind,
  namesFile,
}
