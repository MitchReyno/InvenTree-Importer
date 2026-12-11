'use strict'

// Names a change touches, found with line patterns rather than a parser. They seed the reference
// search, so a missed name costs a search, never a false exemption.

const { scriptSurface } = require('./script-surface.cjs')

const SCRIPT = /\.[cm]?[jt]sx?$/
const PYTHON = /\.py$/

const IDENTIFIER = '[A-Za-z_$][\\w$]*'

// A function-valued local inside another function: a declaration to read, but not reachable.
const NESTED_ARROW = new RegExp(
  `^\\s+(?:const|let)\\s+(${IDENTIFIER})\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|${IDENTIFIER})\\s*=>`,
)

const SCRIPT_DECLARATIONS = [
  new RegExp(
    `^\\s*export\\s+(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?` +
      `(?:function\\*?|class|const|let|var|type|interface|enum|namespace)\\s+(${IDENTIFIER})`,
  ),
  new RegExp(`^(?:async\\s+)?function\\*?\\s+(${IDENTIFIER})`),
  new RegExp(`^(?:const|let|var|class|type|interface|enum)\\s+(${IDENTIFIER})`),
  new RegExp(
    `^\\s+(?:(?:public|private|protected|static|async|readonly|override|get|set)\\s+)*` +
      `(${IDENTIFIER})\\s*(?:<[^>]*>)?\\([^)]*\\)\\s*(?::[^={]+)?\\{\\s*$`,
  ),
  NESTED_ARROW,
]

const PYTHON_DECLARATIONS = [
  /^\s*(?:async\s+)?def\s+(\w+)/,
  /^\s*class\s+(\w+)/,
  /^([A-Z][A-Z0-9_]*)\s*[:=]/,
]

// Method-call shaped lines that the method pattern would otherwise read as declarations.
const NOT_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with'])

function languageOf(path) {
  if (SCRIPT.test(path)) {
    return 'script'
  }
  if (PYTHON.test(path)) {
    return 'python'
  }
  return null
}

function declarationName(line, language) {
  const patterns = language === 'python' ? PYTHON_DECLARATIONS : SCRIPT_DECLARATIONS
  for (const pattern of patterns) {
    const match = pattern.exec(line)
    if (match && !NOT_NAMES.has(match[1])) {
      return match[1]
    }
  }
  return null
}

function indentation(line) {
  return /^\s*/.exec(line)[0].length
}

/** Names of the declarations that enclose (or are) line `index`, innermost first. */
function enclosingDeclarations(lines, index, language) {
  const names = []
  const own = declarationName(lines[index] ?? '', language)
  if (own) {
    names.push(own)
  }
  let limit = lines[index] && lines[index].trim() ? indentation(lines[index]) : Infinity
  for (let at = index - 1; at >= 0 && limit > 0; at -= 1) {
    const line = lines[at]
    if (!line.trim() || indentation(line) >= limit) {
      continue
    }
    limit = indentation(line)
    const name = declarationName(line, language)
    if (name) {
      names.push(name)
    }
  }
  return names
}

function pythonSurface(text) {
  const names = new Set()
  for (const line of text.split('\n')) {
    if (indentation(line) > 0) {
      continue
    }
    const name = declarationName(line, 'python')
    if (name && !name.startsWith('_')) {
      names.add(name)
    }
  }
  return {
    names,
    runtime: names,
    aliases: new Map(),
    stars: new Set(),
    runtimeStars: new Set(),
    statements: new Map(),
  }
}

const EMPTY_SURFACE = {
  names: new Set(),
  runtime: new Set(),
  aliases: new Map(),
  stars: new Set(),
  runtimeStars: new Set(),
  statements: new Map(),
}

/** `export *` sources gone from the module, and runtime ones that became `export type *`. */
function removedReExports(before, after) {
  const gone = [...before.stars].filter((source) => !after.stars.has(source))
  const nowTypeOnly = [...before.runtimeStars].filter(
    (source) => after.stars.has(source) && !after.runtimeStars.has(source),
  )
  return [...gone, ...nowTypeOnly].sort()
}

/** Exports gone from the module, and runtime exports that became type-only, which JavaScript loses. */
function removedExports(before, after) {
  const gone = [...before.names].filter((name) => !after.names.has(name))
  const nowTypeOnly = [...before.runtime].filter(
    (name) => after.names.has(name) && !after.runtime.has(name),
  )
  return [...gone, ...nowTypeOnly].sort()
}

/** What a module makes available to other files; scripts are read from the compiler's syntax. */
function surfaceOf(path, text, language) {
  if (text === null || !language) {
    return EMPTY_SURFACE
  }
  return language === 'python' ? pythonSurface(text) : scriptSurface(path, text)
}

/** Names a module makes available to other files, `default` included. */
function exportedNames(text, language, path = 'module.ts') {
  return surfaceOf(path, text, language).names
}

function changedLineIndexes(hunks, side, lineCount) {
  if (!hunks) {
    return Array.from({ length: lineCount }, (_, index) => index)
  }
  const indexes = []
  for (const hunk of hunks) {
    const start = side === 'old' ? hunk.oldStart : hunk.newStart
    const count = side === 'old' ? hunk.oldCount : hunk.newCount
    for (let line = start; line < start + count; line += 1) {
      indexes.push(line - 1)
    }
  }
  return indexes
}

function collectTouched(text, hunks, side, language, touched) {
  if (text === null) {
    return
  }
  const lines = text.split('\n')
  for (const index of changedLineIndexes(hunks, side, lines.length)) {
    enclosingDeclarations(lines, index, language).forEach((name) => touched.add(name))
  }
}

/**
 * What a change touches. `hunks` is null when one side is absent (an added or deleted file),
 * and then every line of the present side counts as changed.
 */
function changedSymbols(path, oldText, newText, hunks) {
  const language = languageOf(path)
  if (!language) {
    return {
      language: null,
      touched: [],
      reachable: [],
      removedExports: [],
      addedExports: [],
      removedReExports: [],
    }
  }
  const touched = new Set()
  collectTouched(oldText, hunks, 'old', language, touched)
  collectTouched(newText, hunks, 'new', language, touched)
  const before = surfaceOf(path, oldText, language)
  const after = surfaceOf(path, newText, language)
  const exported = new Set([...before.names, ...after.names])
  const fileLocal = new Set(
    [oldText, newText]
      .filter((text) => text !== null)
      .flatMap((text) => localNames(text, language))
      .filter((name) => !exported.has(name)),
  )
  // Unexported top-level names and function locals cannot be used elsewhere; methods can, and a
  // name exported under an alias is used by its alias.
  const reachable = new Set([...touched].filter((name) => !fileLocal.has(name)))
  // An export statement that changed (a new source, a new local) changes what its names mean.
  for (const [mine, theirs] of [
    [before, after],
    [after, before],
  ]) {
    for (const [text, names] of mine.statements) {
      if (!theirs.statements.has(text)) {
        names.forEach((name) => reachable.add(name))
      }
    }
  }
  for (const surface of [before, after]) {
    for (const [local, aliases] of surface.aliases) {
      if (touched.has(local)) {
        aliases.forEach((alias) => reachable.add(alias))
      }
    }
  }
  return {
    language,
    touched: [...touched].sort(),
    reachable: [...reachable].sort(),
    removedExports: removedExports(before, after),
    addedExports: [...after.names].filter((name) => !before.names.has(name)).sort(),
    removedReExports: removedReExports(before, after),
  }
}

function localNames(text, language) {
  const names = []
  for (const line of text.split('\n')) {
    if (line.trim() && indentation(line) === 0) {
      names.push(declarationName(line, language))
    } else if (language === 'script') {
      names.push(NESTED_ARROW.exec(line)?.[1])
    }
  }
  return names.filter(Boolean)
}

module.exports = { changedSymbols, enclosingDeclarations, exportedNames, languageOf }
