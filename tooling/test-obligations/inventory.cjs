'use strict'

// The source files of each TypeScript package: the one list that coverage counts and that the
// obligations check reads. See TESTING.md, "What a change ships".

const { readdirSync } = require('node:fs')
const { join, matchesGlob } = require('node:path')

// `aliases` are the package's own import prefixes, each with the directory it stands for.
const PACKAGES = {
  frontend: {
    directory: 'frontend',
    include: ['src/**/*.{ts,tsx}'],
    exclude: [
      'src/**/*.test.{ts,tsx}',
      'src/**/*.d.ts',
      'src/test/**',
      // Demo pages for the proof fixtures, and the made-up data they show; no product code runs them.
      'src/**/fixtures/**',
      'src/test-setup.ts',
      'src/theme/generated/**',
    ],
    aliases: { '#/': 'src/' },
  },
  contracts: {
    directory: 'contracts',
    include: ['src/**/*.ts'],
    exclude: ['src/**/*.test.ts', 'src/**/*.d.ts'],
    aliases: {},
  },
  'test-kit': {
    directory: 'test-kit',
    include: ['src/**/*.ts'],
    exclude: ['src/**/*.test.ts', 'src/**/*.d.ts'],
    aliases: {},
  },
  'media-decoder': {
    directory: 'media-decoder',
    include: ['src/**/*.ts'],
    exclude: ['src/**/*.test.ts', 'src/**/*.d.ts'],
    aliases: {},
  },
  'intake-server': {
    directory: 'intake-server',
    include: ['src/**/*.ts'],
    exclude: ['src/**/*.test.ts', 'src/**/*.d.ts'],
    aliases: { '#/': 'src/', '#test/': 'tests/' },
  },
}

/** The include and exclude globs a package's coverage config uses, relative to the package. */
function coverageGlobs(name) {
  const { include, exclude } = PACKAGES[name]
  return { include: [...include], exclude: [...exclude] }
}

/** Whether a package-relative path is a source file of the package. */
function isInventoryFile(name, file) {
  const { include, exclude } = PACKAGES[name]
  const matches = (glob) => matchesGlob(file, glob)
  return include.some(matches) && !exclude.some(matches)
}

function walk(directory, prefix, found) {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') {
      return found
    }
    throw error
  }
  for (const entry of entries) {
    const path = `${prefix}${entry.name}`
    if (entry.isDirectory()) {
      walk(join(directory, entry.name), `${path}/`, found)
    } else if (entry.isFile()) {
      found.push(path)
    }
  }
  return found
}

/** Every file under a package's `src`, package-relative and sorted. */
function sourceTree(root, name) {
  const { directory } = PACKAGES[name]
  return walk(join(root, directory, 'src'), 'src/', []).sort()
}

/** A package's source files, package-relative and sorted. */
function inventory(root, name) {
  return sourceTree(root, name).filter((file) => isInventoryFile(name, file))
}

/** The package a repository-relative path belongs to, with the path inside it. */
function packageOf(path) {
  for (const [name, { directory }] of Object.entries(PACKAGES)) {
    if (path.startsWith(`${directory}/`)) {
      return { name, file: path.slice(directory.length + 1) }
    }
  }
  return null
}

module.exports = { PACKAGES, coverageGlobs, inventory, isInventoryFile, packageOf, sourceTree }
