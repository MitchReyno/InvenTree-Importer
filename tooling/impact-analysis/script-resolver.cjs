'use strict'

// TypeScript and JavaScript imports, read and resolved by the TypeScript compiler itself, against
// the tracked files of one source (the index or a commit) rather than the working tree. Each
// importer uses the `paths` of its nearest tsconfig.json and the package.json `imports` and
// `exports` the compiler reads, with bundler resolution, so `./x.js` finds `x.ts`. Workspace
// packages resolve through node_modules, which is not tracked; the caller falls back for those.

const { posix } = require('node:path')

// A root no real file lives under, so the compiler can only see what the host gives it.
const VIRTUAL_ROOT = '/__tracked__'
// Calls the preprocessor does not report: mocks, and a require made with createRequire and
// called at once, `createRequire(import.meta.url)('./x.cjs')`.
const EXTRA_SPECIFIERS = [
  /\b(?:vi|jest)\.mock\(\s*(['"])([^'"\n]+)\1/g,
  /\bcreateRequire\([^()]*\)\(\s*(['"])([^'"\n]+)\1/g,
]

let typescript = null

/** Loaded on first use: the commit gate never builds a graph and should not pay for it. */
function compiler() {
  typescript ??= require('typescript')
  return typescript
}

/** Specifiers of `export * as name from` statements, which the preprocessor does not report. */
function namespaceReExports(text) {
  const ts = compiler()
  const file = ts.createSourceFile('module.ts', text, ts.ScriptTarget.Latest, false)
  return file.statements
    .filter(
      (statement) =>
        ts.isExportDeclaration(statement) &&
        statement.exportClause &&
        ts.isNamespaceExport(statement.exportClause) &&
        statement.moduleSpecifier,
    )
    .map((statement) => statement.moduleSpecifier.text)
}

/** Every module specifier in a source file, including `vi.mock` and `jest.mock` targets. */
function scriptSpecifiers(text) {
  const info = compiler().preProcessFile(text, true, true)
  const specifiers = info.importedFiles.map((file) => file.fileName)
  // A cheap prefilter; the syntax tree decides, so comments and `type` between the words are fine.
  // TODO(#710): a `/*` inside a string is taken for a comment and can hide a re-export.
  const withoutComments = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
  if (/\bexport\b/.test(withoutComments) && /\*\s*as\b/.test(withoutComments)) {
    specifiers.push(...namespaceReExports(text))
  }
  for (const pattern of EXTRA_SPECIFIERS) {
    for (const match of text.matchAll(pattern)) {
      specifiers.push(match[2])
    }
  }
  return specifiers
}

function toVirtual(path) {
  return path ? `${VIRTUAL_ROOT}/${path}` : VIRTUAL_ROOT
}

function fromVirtual(path) {
  return path.startsWith(`${VIRTUAL_ROOT}/`) ? path.slice(VIRTUAL_ROOT.length + 1) : null
}

function ancestorDirectories(paths) {
  const directories = new Set([''])
  for (const path of paths) {
    for (let dir = posix.dirname(path); dir !== '.'; dir = posix.dirname(dir)) {
      directories.add(dir)
    }
  }
  return directories
}

/**
 * A resolver over tracked `paths`. `readText(path)` returns a tracked file's text, or null; it is
 * asked only for package.json and tsconfig files.
 */
function createScriptResolver(paths, readText) {
  const ts = compiler()
  const directories = ancestorDirectories(paths)
  const host = {
    fileExists: (file) => paths.has(fromVirtual(file)),
    readFile: (file) => readText(fromVirtual(file)) ?? undefined,
    directoryExists: (dir) => dir === VIRTUAL_ROOT || directories.has(fromVirtual(dir)),
    realpath: (file) => file,
    getCurrentDirectory: () => VIRTUAL_ROOT,
    useCaseSensitiveFileNames: true,
    // Only `files`/`include` expansion asks for listings; resolution does not need them.
    readDirectory: () => [],
  }
  const optionsByConfig = new Map()
  const configByDirectory = new Map()
  const resolved = new Map()

  function nearestConfig(dir) {
    if (configByDirectory.has(dir)) {
      return configByDirectory.get(dir)
    }
    const candidate = dir === '.' ? 'tsconfig.json' : `${dir}/tsconfig.json`
    let config = null
    if (paths.has(candidate)) {
      config = candidate
    } else if (dir !== '.') {
      config = nearestConfig(posix.dirname(dir))
    }
    configByDirectory.set(dir, config)
    return config
  }

  function optionsFor(config) {
    if (optionsByConfig.has(config)) {
      return optionsByConfig.get(config)
    }
    let options = {}
    if (config) {
      const parsed = ts.parseConfigFileTextToJson(config, readText(config) ?? '{}')
      const dir = posix.dirname(config)
      options = ts.parseJsonConfigFileContent(
        parsed.config ?? {},
        host,
        toVirtual(dir === '.' ? '' : dir),
      ).options
    }
    const forced = {
      ...options,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowJs: true,
      resolveJsonModule: true,
      allowImportingTsExtensions: true,
    }
    optionsByConfig.set(config, forced)
    return forced
  }

  /** The tracked file `specifier` names from `importer`, or null. */
  function resolve(importer, specifier) {
    const dir = posix.dirname(importer)
    const config = nearestConfig(dir)
    const key = `${config}\0${dir}\0${specifier}`
    if (!resolved.has(key)) {
      const result = ts.resolveModuleName(specifier, toVirtual(importer), optionsFor(config), host)
      const file = result.resolvedModule
        ? fromVirtual(result.resolvedModule.resolvedFileName)
        : null
      resolved.set(key, file && paths.has(file) ? file : null)
    }
    return resolved.get(key)
  }

  return { resolve }
}

module.exports = { compiler, createScriptResolver, scriptSpecifiers }
