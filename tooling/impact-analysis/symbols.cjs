'use strict'

// Names a change touches, found with line patterns rather than a parser. They seed the reference
// search, so a missed name costs a search, never a false exemption.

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

function exportListNames(list) {
  return list
    .split(',')
    .map((item) => item.trim().replace(/^type\s+/, ''))
    .filter(Boolean)
    .map((item) =>
      item
        .split(/\s+as\s+/)
        .pop()
        .trim(),
    )
    .filter((name) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== 'default')
}

/** Local names that a module exports under another name: `export { a as b }`, `{ b: a }`. */
function exportAliases(text, language) {
  const aliases = new Map()
  if (language !== 'script') {
    return aliases
  }
  const add = (local, exported) => {
    if (local !== exported && /^[A-Za-z_$][\w$]*$/.test(local)) {
      aliases.set(local, [...(aliases.get(local) ?? []), exported])
    }
  }
  for (const match of text.matchAll(/\bexport\s+(?:type\s+)?\{([^}]*)\}/g)) {
    for (const item of match[1].split(',')) {
      const [local, exported] = item
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)
      if (exported) {
        add(local.trim(), exported.trim())
      }
    }
  }
  for (const match of text.matchAll(/\bmodule\.exports\s*=\s*\{([^}]*)\}/g)) {
    for (const item of match[1].split(',')) {
      const [exported, local] = item.split(':').map((part) => part.trim())
      if (local) {
        add(local, exported)
      }
    }
  }
  return aliases
}

/** Names a module makes available to other files. */
function exportedNames(text, language) {
  const names = new Set()
  if (language === 'python') {
    for (const line of text.split('\n')) {
      if (indentation(line) > 0) {
        continue
      }
      const name = declarationName(line, language)
      if (name && !name.startsWith('_')) {
        names.add(name)
      }
    }
    return names
  }
  if (language !== 'script') {
    return names
  }
  const exportDeclaration = SCRIPT_DECLARATIONS[0]
  for (const line of text.split('\n')) {
    const match = exportDeclaration.exec(line)
    if (match) {
      names.add(match[1])
    }
  }
  for (const match of text.matchAll(/\bexport\s+(?:type\s+)?\{([^}]*)\}/g)) {
    exportListNames(match[1]).forEach((name) => names.add(name))
  }
  for (const match of text.matchAll(/\bmodule\.exports\s*=\s*\{([^}]*)\}/g)) {
    exportListNames(match[1].replace(/:\s*[^,]+/g, '')).forEach((name) => names.add(name))
  }
  for (const match of text.matchAll(/\bexport\s+(?:type\s+)?\*\s+as\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(match[1])
  }
  for (const match of text.matchAll(/\b(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/g)) {
    names.add(match[1])
  }
  return names
}

/** Modules a file re-exports whole with `export * from`, whose names it cannot list. */
function starReExports(text, language) {
  if (language !== 'script' || text === null) {
    return new Set()
  }
  const sources = [...text.matchAll(/\bexport\s+(?:type\s+)?\*\s+from\s*(['"])([^'"]+)\1/g)]
  return new Set(sources.map((match) => match[2]))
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
  const before = oldText === null ? new Set() : exportedNames(oldText, language)
  const after = newText === null ? new Set() : exportedNames(newText, language)
  const exported = new Set([...before, ...after])
  const fileLocal = new Set(
    [oldText, newText]
      .filter((text) => text !== null)
      .flatMap((text) => localNames(text, language))
      .filter((name) => !exported.has(name)),
  )
  // Unexported top-level names and function locals cannot be used elsewhere; methods can, and a
  // name exported under an alias is used by its alias.
  const reachable = new Set([...touched].filter((name) => !fileLocal.has(name)))
  for (const text of [oldText, newText].filter((value) => value !== null)) {
    for (const [local, aliases] of exportAliases(text, language)) {
      if (touched.has(local)) {
        aliases.forEach((alias) => reachable.add(alias))
      }
    }
  }
  return {
    language,
    touched: [...touched].sort(),
    reachable: [...reachable].sort(),
    removedExports: [...before].filter((name) => !after.has(name)).sort(),
    addedExports: [...after].filter((name) => !before.has(name)).sort(),
    removedReExports: [...starReExports(oldText, language)]
      .filter((source) => !starReExports(newText, language).has(source))
      .sort(),
  }
}

/** Names declared where no other file can reach them: top level, or local to a function. */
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
