#!/usr/bin/env node
'use strict'

// Bundles the VM guest's entry points for the runner image, so a turn starts from plain
// JavaScript instead of loading TypeScript through tsx.
//
//   node scripts/build-guest.cjs                          every entry, into dist/guest
//   node scripts/build-guest.cjs --entry <file> --name <basename> --outdir <dir>

const { execFile } = require('node:child_process')
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { basename, extname, join, resolve } = require('node:path')
const { promisify } = require('node:util')
const esbuild = require('esbuild')

const run = promisify(execFile)

const PACKAGE_ROOT = resolve(__dirname, '..')
const GUEST_ENTRIES = [
  'src/agents/shared-vm/guest-main.ts',
  'src/agents/shared-vm/tool-worker.ts',
  'src/agents/shared-vm/credential-main.ts',
  'src/agents/shared-vm/catalog-main.ts',
  'src/agents/shared-vm/rollback-main.ts',
]
const DEFAULT_OUTDIR = 'dist/guest'
const TYPESCRIPT_PATH = /\.(c|m)?tsx?$/
// A bare specifier: not relative, absolute or a `#/*` subpath import.
const BARE_SPECIFIER = /^[^./#]/
const WORKSPACE_PACKAGE = /^@invimport\//
const PROBE_SOURCE = 'src/agents/shared-vm/source-map-probe.ts'
const PROBE_RUN_MS = 10_000
const RESOLVE_RUN_MS = 30_000
// Kept beside the bundles, for tracing an import edge later.
const METAFILE = 'metafile.json'
const RESOLVE_CHECK = '.resolve-check.mjs'
// How esbuild defines its require shim in an ESM output.
const REQUIRE_SHIM = 'var __require = '
// Run from the output directory: resolves each external as Node will when a bundle loads it.
// import.meta.resolve doesn't check the file exists, so the check stats what it returns, and a
// package can export TypeScript under a bare name, so it also refuses a TypeScript file.
const RESOLVE_CHECK_SOURCE = `import { statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const failed = []
for (const specifier of JSON.parse(process.argv[2])) {
  try {
    const found = new URL(import.meta.resolve(specifier))
    if (found.protocol === 'file:' && !statSync(fileURLToPath(found)).isFile()) {
      throw new Error('not a file')
    }
    if (/\\.(c|m)?tsx?$/.test(found.pathname)) {
      throw new Error('TypeScript')
    }
  } catch {
    failed.push(specifier)
  }
}
if (failed.length > 0) {
  console.error(failed.join(String.fromCharCode(10)))
  process.exit(1)
}
`

function usage() {
  return new Error(
    'usage: build-guest.cjs [--outdir <dir>] | [--entry <file> --name <basename> --outdir <dir>]',
  )
}

/** The guest entries the image ships, keyed by output basename. */
function defaultEntries() {
  const entries = {}
  for (const entry of GUEST_ENTRIES) {
    entries[basename(entry, extname(entry))] = entry
  }
  return entries
}

/** The entries to build, keyed by output basename, and the output directory. */
function requestedBuild(argv) {
  if (argv.length === 0) {
    return { entries: defaultEntries(), outdir: resolve(PACKAGE_ROOT, DEFAULT_OUTDIR) }
  }
  const options = {}
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]
    const value = argv[index + 1]
    const missingValue = !value || value.startsWith('--')
    if (
      !['--entry', '--name', '--outdir'].includes(flag) ||
      missingValue ||
      flag.slice(2) in options
    ) {
      throw usage()
    }
    options[flag.slice(2)] = value
  }
  if (options.outdir && !options.entry && !options.name) {
    return { entries: defaultEntries(), outdir: resolve(PACKAGE_ROOT, options.outdir) }
  }
  if (
    !options.entry ||
    !options.name ||
    !options.outdir ||
    !/^[a-z][a-z0-9-]*$/.test(options.name)
  ) {
    throw usage()
  }
  return {
    entries: { [options.name]: options.entry },
    outdir: resolve(PACKAGE_ROOT, options.outdir),
  }
}

/**
 * Leaves every third-party package external, and fails the build on one that doesn't resolve from
 * the output directory, where the bundle will look for it at run time.
 */
function externalPackages(outdir) {
  return {
    name: 'external-packages',
    setup(build) {
      build.onResolve({ filter: BARE_SPECIFIER }, async (args) => {
        if (args.pluginData?.fromOutput || WORKSPACE_PACKAGE.test(args.path)) {
          return undefined
        }
        const found = await build.resolve(args.path, {
          kind: args.kind,
          resolveDir: outdir,
          pluginData: { fromOutput: true },
        })
        if (found.errors.length > 0) {
          return {
            errors: [
              {
                text: `${args.path} does not resolve from ${outdir} (imported by ${args.importer})`,
              },
            ],
          }
        }
        return { path: args.path, external: true }
      })
    },
  }
}

function buildOptions(entryPoints, outdir) {
  return {
    absWorkingDir: PACKAGE_ROOT,
    entryPoints,
    outdir,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node' + process.versions.node,
    outExtension: { '.js': '.mjs' },
    sourcemap: 'linked',
    metafile: true,
    logLevel: 'warning',
    plugins: [externalPackages(outdir)],
  }
}

/** Fails when any output still imports TypeScript source. */
// TODO(#548): a computed `import(path)` isn't in the metafile, so a `.ts` target passes here.
function refuseTypeScriptImports(metafile) {
  const found = []
  for (const [output, details] of Object.entries(metafile.outputs)) {
    for (const imported of details.imports) {
      if (TYPESCRIPT_PATH.test(imported.path)) {
        found.push(`${output} imports ${imported.path}`)
      }
    }
  }
  if (found.length > 0) {
    throw new Error(`guest_bundle_imports_typescript:\n${found.join('\n')}`)
  }
}

/**
 * Fails when Node can't resolve an external import from the output directory. esbuild's resolver
 * is looser: it finds `ajv/dist/2020` as `2020.js`, which Node's ESM loader does not.
 */
/**
 * Fails when an output defines esbuild's require shim, which throws when called from ESM. It is
 * emitted for any require call, including a computed one the metafile doesn't list.
 */
async function refuseRequireShim(metafile) {
  const found = []
  for (const output of Object.keys(metafile.outputs)) {
    if (
      output.endsWith('.mjs') &&
      (await readFile(join(PACKAGE_ROOT, output), 'utf8')).includes(REQUIRE_SHIM)
    ) {
      found.push(output)
    }
  }
  if (found.length > 0) {
    throw new Error(`guest_bundle_require_shim:\n${found.join('\n')}`)
  }
}

async function checkNodeResolution(metafile, outdir) {
  const externals = new Set()
  const required = []
  for (const [output, details] of Object.entries(metafile.outputs)) {
    for (const imported of details.imports) {
      if (!imported.external) {
        continue
      }
      // An ESM bundle has no require, built-ins included, so esbuild's shim throws when it runs.
      if (imported.kind.startsWith('require')) {
        required.push(`${output} requires ${imported.path}`)
      } else if (!imported.path.startsWith('node:')) {
        externals.add(imported.path)
      }
    }
  }
  if (required.length > 0) {
    throw new Error(`guest_bundle_external_require:\n${required.join('\n')}`)
  }
  const check = join(outdir, RESOLVE_CHECK)
  await writeFile(check, RESOLVE_CHECK_SOURCE)
  try {
    await run(process.execPath, [check, JSON.stringify([...externals])], {
      timeout: RESOLVE_RUN_MS,
    })
  } catch (failure) {
    throw new Error(`guest_bundle_external_unresolved:\n${failure.stderr || failure.message}`)
  } finally {
    await rm(check, { force: true })
  }
}

/** Fails unless a bundle built with these settings reports a thrown error at its source line. */
async function checkSourceMaps() {
  const directory = await mkdtemp(join(tmpdir(), 'guest-source-map-'))
  try {
    const options = buildOptions([], directory)
    delete options.entryPoints
    await esbuild.build({
      ...options,
      plugins: [],
      stdin: {
        contents: "\n\nthrow new Error('source map probe')\n",
        sourcefile: PROBE_SOURCE,
        resolveDir: PACKAGE_ROOT,
        loader: 'ts',
      },
      outfile: join(directory, 'probe.mjs'),
      outdir: undefined,
    })
    const result = await run(
      process.execPath,
      ['--enable-source-maps', join(directory, 'probe.mjs')],
      {
        timeout: PROBE_RUN_MS,
      },
    ).catch((failure) => failure)
    if (!String(result.stderr).includes(`${PROBE_SOURCE}:3`)) {
      throw new Error(`guest_source_maps_unmapped:\n${result.stderr}`)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function main() {
  const { entries, outdir } = requestedBuild(process.argv.slice(2))
  // Imported only by the bundled contracts. They must resolve from this package, and a literal
  // resolve here shows Knip they are used.
  require.resolve('@sinclair/typebox')
  require.resolve('ajv')
  require.resolve('jsonc-parser')
  await mkdir(outdir, { recursive: true })
  const result = await esbuild.build(buildOptions(entries, outdir))
  refuseTypeScriptImports(result.metafile)
  await checkNodeResolution(result.metafile, outdir)
  await refuseRequireShim(result.metafile)
  await checkSourceMaps()
  await writeFile(join(outdir, METAFILE), JSON.stringify(result.metafile))
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
