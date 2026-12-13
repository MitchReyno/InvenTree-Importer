'use strict'

// A reverse import graph of the repository's TypeScript, JavaScript and Python. Script imports are
// read and resolved by the TypeScript compiler (script-resolver.cjs); workspace packages by name,
// which it would find only through untracked node_modules, fall back to the package manifests
// here. Python imports are read with patterns and resolved under their package roots. Computed
// specifiers are missed; the reference search covers those.

const { posix } = require('node:path')

const { readBlobs, trackedFiles } = require('./git.cjs')
const { createScriptResolver, scriptSpecifiers } = require('./script-resolver.cjs')

const SCRIPT_SOURCE = /\.(?:[cm]?[jt]sx?)$/
const PYTHON_SOURCE = /\.py$/
const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json']
// `from x import a, b` on one line, or a parenthesised list across several.
const PYTHON_FROM = /^\s*from\s+(\.+[\w.]*|[\w.]+)\s+import\s+(\([^)]*\)|[^#\n]*)/gm
const PYTHON_IMPORT = /^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/gm

/** Workspace packages by name, read from each tracked `package.json`. */
function workspacePackages(files, blobs) {
  const packages = new Map()
  for (const file of files) {
    if (posix.basename(file.path) !== 'package.json' || file.path.includes('node_modules/')) {
      continue
    }
    try {
      const manifest = JSON.parse(blobs.get(file.blob).toString('utf8'))
      if (manifest.name) {
        packages.set(manifest.name, { dir: posix.dirname(file.path), exports: manifest.exports })
      }
    } catch {
      // A manifest that does not parse names no package; the JSON hook reports it.
    }
  }
  return packages
}

/** Directories that hold top-level Python packages, keyed by package name. */
function pythonRoots(paths) {
  const initFiles = new Set(paths.filter((path) => posix.basename(path) === '__init__.py'))
  const roots = new Map()
  for (const init of initFiles) {
    const packageDir = posix.dirname(init)
    const parent = posix.dirname(packageDir)
    if (!initFiles.has(`${parent}/__init__.py`)) {
      const name = posix.basename(packageDir)
      roots.set(name, [...(roots.get(name) ?? []), parent === '.' ? '' : parent])
    }
  }
  return roots
}

function nearestPackageDir(path, packageDirs) {
  let dir = posix.dirname(path)
  while (dir !== '.' && !packageDirs.has(dir)) {
    dir = posix.dirname(dir)
  }
  return dir
}

function scriptCandidates(target) {
  const withoutJs = target.replace(/\.(?:[cm]?js|jsx)$/, '')
  const stems = withoutJs === target ? [target] : [target, withoutJs]
  const candidates = []
  for (const stem of stems) {
    candidates.push(stem)
    for (const extension of SCRIPT_EXTENSIONS) {
      candidates.push(`${stem}${extension}`, `${stem}/index${extension}`)
    }
  }
  return candidates
}

function exportTarget(exportsField, subpath) {
  if (!exportsField) {
    return null
  }
  if (typeof exportsField === 'string') {
    return subpath === '.' ? exportsField : null
  }
  const entry = exportsField[subpath]
  if (typeof entry === 'string') {
    return entry
  }
  if (entry && typeof entry === 'object') {
    return entry.import ?? entry.default ?? entry.require ?? null
  }
  return null
}

function packageTarget(specifier, packages) {
  for (const [name, info] of packages) {
    if (specifier !== name && !specifier.startsWith(`${name}/`)) {
      continue
    }
    const subpath = specifier === name ? '.' : `./${specifier.slice(name.length + 1)}`
    const mapped = exportTarget(info.exports, subpath)
    if (mapped) {
      return posix.join(info.dir, mapped)
    }
    return posix.join(info.dir, subpath === '.' ? 'src/index' : posix.join('src', subpath))
  }
  return null
}

function resolveScript(importer, specifier, context) {
  let target = null
  if (specifier.startsWith('.')) {
    target = posix.join(posix.dirname(importer), specifier)
  } else if (
    specifier.startsWith('#test/') &&
    nearestPackageDir(importer, context.packageDirs) === 'intake-server'
  ) {
    target = posix.join('intake-server/tests', specifier.slice(6))
  } else if (specifier.startsWith('#/')) {
    const packageDir = nearestPackageDir(importer, context.packageDirs)
    target = posix.join(packageDir, 'src', specifier.slice(2))
  } else {
    target = packageTarget(specifier, context.packages)
  }
  if (!target) {
    return null
  }
  return scriptCandidates(target).find((candidate) => context.paths.has(candidate)) ?? null
}

function resolvePythonModule(moduleName, context) {
  const parts = moduleName.split('.')
  for (const root of context.pythonRoots.get(parts[0]) ?? []) {
    const base = posix.join(root, ...parts)
    for (const candidate of [`${base}.py`, `${base}/__init__.py`]) {
      if (context.paths.has(candidate)) {
        return candidate
      }
    }
  }
  return null
}

function absolutePythonModule(importer, moduleName) {
  const dots = /^\.*/.exec(moduleName)[0].length
  if (dots === 0) {
    return { module: moduleName, relativeBase: null }
  }
  let dir = posix.dirname(importer)
  for (let level = 1; level < dots; level += 1) {
    dir = posix.dirname(dir)
  }
  return { module: moduleName.slice(dots), relativeBase: dir }
}

function resolvePython(importer, moduleName, context) {
  const { module, relativeBase } = absolutePythonModule(importer, moduleName)
  if (relativeBase === null) {
    return resolvePythonModule(module, context)
  }
  const base = module ? posix.join(relativeBase, ...module.split('.')) : relativeBase
  return [`${base}.py`, `${base}/__init__.py`].find((path) => context.paths.has(path)) ?? null
}

function scriptImports(path, text, context) {
  const targets = new Set()
  for (const specifier of scriptSpecifiers(text)) {
    const target =
      context.scriptResolver.resolve(path, specifier) ?? resolveScript(path, specifier, context)
    if (target && target !== path) {
      targets.add(target)
    }
  }
  return targets
}

function pythonImports(path, text, context) {
  const targets = new Set()
  const add = (moduleName) => {
    const target = resolvePython(path, moduleName, context)
    if (target && target !== path) {
      targets.add(target)
    }
  }
  for (const match of text.matchAll(PYTHON_FROM)) {
    const from = match[1]
    add(from)
    const list = match[2].replace(/#[^\n]*/g, '').replace(/[()]/g, '')
    for (const name of list.split(',')) {
      const imported = name.trim().split(/\s+as\s+/)[0]
      if (/^\w+$/.test(imported)) {
        add(from.endsWith('.') ? `${from}${imported}` : `${from}.${imported}`)
      }
    }
  }
  for (const match of text.matchAll(PYTHON_IMPORT)) {
    match[1].split(',').forEach((name) => add(name.trim()))
  }
  return targets
}

/** Build `{ importsOf, importersOf }` over every tracked source file, plus each path's blob. */
function buildGraph(root, source) {
  const files = trackedFiles(root, source)
  const sourceFiles = files.filter(
    (file) => SCRIPT_SOURCE.test(file.path) || PYTHON_SOURCE.test(file.path),
  )
  const manifests = files.filter((file) => posix.basename(file.path) === 'package.json')
  const configs = files.filter((file) =>
    /^tsconfig(?:\.[\w-]+)?\.json$/.test(posix.basename(file.path)),
  )
  const blobs = readBlobs(
    root,
    [...sourceFiles, ...manifests, ...configs].map((file) => file.blob),
  )
  const packages = workspacePackages(manifests, blobs)
  const paths = new Set(files.map((file) => file.path))
  const blobOf = new Map(files.map((file) => [file.path, file.blob]))
  const readText = (path) => blobs.get(blobOf.get(path))?.toString('utf8') ?? null
  const context = {
    paths,
    packages,
    scriptResolver: createScriptResolver(paths, readText),
    packageDirs: new Set([...packages.values()].map((info) => info.dir)),
    pythonRoots: pythonRoots([...paths]),
  }
  const importsOf = new Map()
  const importersOf = new Map()
  for (const file of sourceFiles) {
    const text = blobs.get(file.blob)?.toString('utf8') ?? ''
    const targets = PYTHON_SOURCE.test(file.path)
      ? pythonImports(file.path, text, context)
      : scriptImports(file.path, text, context)
    importsOf.set(file.path, targets)
    for (const target of targets) {
      if (!importersOf.has(target)) {
        importersOf.set(target, new Set())
      }
      importersOf.get(target).add(file.path)
    }
  }
  return { importsOf, importersOf, paths, blobOf }
}

/** Importers of `path` by distance: `[[direct...], [two steps...], ...]` up to `depth` layers. */
function importerLayers(graph, path, depth) {
  const seen = new Set([path])
  const layers = []
  let frontier = [path]
  for (let level = 0; level < depth && frontier.length > 0; level += 1) {
    const next = []
    for (const current of frontier) {
      for (const importer of graph.importersOf.get(current) ?? []) {
        if (!seen.has(importer)) {
          seen.add(importer)
          next.push(importer)
        }
      }
    }
    next.sort()
    if (next.length > 0) {
      layers.push(next)
    }
    frontier = next
  }
  return layers
}

module.exports = { buildGraph, importerLayers, pythonImports, resolveScript, scriptImports }
