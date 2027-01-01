#!/usr/bin/env node
'use strict'

// Runs one intake integration or functional shard. Vitest's `--shard` hashes each path and
// slices that list by count, so one long file can set the shard. This assigns files by the
// durations in `tests/shard-durations.json`. Unset `INTAKE_TEST_SHARD` runs every file.
// `INTAKE_TEST_DEEP_ELSEWHERE=1` leaves out the files in `tests/deep-files.json`, which CI's Deep
// jobs then run.

const { spawn } = require('node:child_process')
const { globSync, readFileSync } = require('node:fs')
const { dirname, join } = require('node:path')

const { PROJECTS, keptOnNodeTest } = require('../../tooling/test-placement/node-projects.cjs')

const PACKAGE_ROOT = join(__dirname, '..')
const DURATIONS = join(PACKAGE_ROOT, 'tests/shard-durations.json')
const DEEP_FILES = join(PACKAGE_ROOT, 'tests/deep-files.json')
const PROJECT_WORKERS = { integration: 4, functional: 2 }

const USAGE =
  'usage: run-duration-shard.cjs <integration|functional> [--list]\n' +
  'INTAKE_TEST_SHARD=<index>/<total> selects one shard. Unset, every file of the project runs.\n' +
  'INTAKE_TEST_DEEP_ELSEWHERE=1 leaves out the files in tests/deep-files.json.'

/** The Vitest files of one intake project, package-relative and sorted. */
function projectFiles(project, packageRoot = PACKAGE_ROOT) {
  const listed = PROJECTS['intake-server'].find((entry) => entry.name === project)
  if (!listed || !(project in PROJECT_WORKERS)) {
    throw new Error(`not a sharded intake project: ${project}`)
  }
  const kept = new Set(keptOnNodeTest('intake-server'))
  return globSync(listed.include, { cwd: packageRoot })
    .map((file) => file.split('\\').join('/'))
    .filter((file) => file.endsWith('.test.ts') && !kept.has(file))
    .sort()
}

function readDurations(project, path = DURATIONS) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'))
  const recorded = parsed[project]
  if (recorded === null || typeof recorded !== 'object' || Array.isArray(recorded)) {
    throw new Error(`${path} has no ${project} durations`)
  }
  return recorded
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) {
    return sorted[middle]
  }
  return (sorted[middle - 1] + sorted[middle]) / 2
}

function recordedSeconds(file, recorded) {
  if (!Object.hasOwn(recorded, file)) {
    return null
  }
  const seconds = recorded[file]
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    throw new Error(`duration for ${file} is not a number of seconds`)
  }
  return seconds
}

/**
 * Seconds for each file. A file with no recorded time takes the median of the files that have
 * one, so a new file is not treated as free.
 */
function fileSeconds(files, recorded) {
  const known = []
  for (const file of files) {
    const seconds = recordedSeconds(file, recorded)
    if (seconds !== null) {
      known.push(seconds)
    }
  }
  if (known.length === 0) {
    throw new Error('no recorded duration matches a file of this project')
  }
  const fallback = median(known)
  return new Map(
    files.map((file) => {
      const seconds = recordedSeconds(file, recorded)
      return [file, seconds === null ? fallback : seconds]
    }),
  )
}

function parseShard(text) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(text)
  if (!match) {
    throw new Error(`INTAKE_TEST_SHARD must be <index>/<total>, not ${text}`)
  }
  const index = Number(match[1])
  const total = Number(match[2])
  if (index > total) {
    throw new Error(`INTAKE_TEST_SHARD ${text} names a shard past the total`)
  }
  return { index, total }
}

/**
 * Assign every file to one shard. Longest first, onto the shard whose files so far take the
 * least time. A tie goes to the lower shard index.
 */
function assignShards(files, seconds, total) {
  if (total > files.length) {
    throw new Error(`shard count ${total} is larger than the ${files.length} files`)
  }
  const order = [...files].sort((left, right) => {
    const delta = seconds.get(right) - seconds.get(left)
    if (delta !== 0) {
      return delta
    }
    return left < right ? -1 : left > right ? 1 : 0
  })
  const shards = Array.from({ length: total }, () => ({ files: [], seconds: 0 }))
  for (const file of order) {
    let chosen = 0
    for (let index = 1; index < shards.length; index++) {
      if (shards[index].seconds < shards[chosen].seconds) {
        chosen = index
      }
    }
    shards[chosen].files.push(file)
    shards[chosen].seconds += seconds.get(file)
  }
  return shards.map((shard) => {
    if (shard.files.length === 0) {
      throw new Error('a shard was left with no file')
    }
    return shard.files.sort()
  })
}

function workerCount(project, env) {
  const raw = env.INTAKE_TEST_CONCURRENCY
  if (raw === undefined || raw === '') {
    return PROJECT_WORKERS[project]
  }
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(`INTAKE_TEST_CONCURRENCY must be a positive whole number, not ${raw}`)
  }
  return Number(raw)
}

function vitestCli(packageRoot) {
  const manifest = require.resolve('vitest/package.json', { paths: [packageRoot] })
  return join(dirname(manifest), require(manifest).bin.vitest)
}

function deepRunElsewhere(env) {
  const value = env.INTAKE_TEST_DEEP_ELSEWHERE
  if (value === undefined || value === '') {
    return false
  }
  if (value !== '1') {
    throw new Error(`INTAKE_TEST_DEEP_ELSEWHERE must be 1 or unset, not ${value}`)
  }
  return true
}

function selectedFiles(project, env, packageRoot = PACKAGE_ROOT, durationsPath = DURATIONS) {
  const elsewhere = new Set(
    deepRunElsewhere(env) ? JSON.parse(readFileSync(DEEP_FILES, 'utf8')) : [],
  )
  const files = projectFiles(project, packageRoot).filter((file) => !elsewhere.has(file))
  const shardText = env.INTAKE_TEST_SHARD
  if (shardText === undefined || shardText === '') {
    return files
  }
  const shard = parseShard(shardText)
  const seconds = fileSeconds(files, readDurations(project, durationsPath))
  return assignShards(files, seconds, shard.total)[shard.index - 1]
}

function parseArguments(argv) {
  const list = argv.includes('--list')
  const rest = argv.filter((argument) => argument !== '--list')
  if (rest.length !== 1 || !(rest[0] in PROJECT_WORKERS)) {
    throw new Error(USAGE)
  }
  return { project: rest[0], list }
}

function runVitest(project, files, env, packageRoot) {
  const sharded = env.INTAKE_TEST_SHARD !== undefined && env.INTAKE_TEST_SHARD !== ''
  const args = [
    vitestCli(packageRoot),
    'run',
    '--project',
    project,
    `--maxWorkers=${workerCount(project, env)}`,
  ]
  if (sharded || deepRunElsewhere(env)) {
    args.push(...files)
  }
  const child = spawn(process.execPath, args, {
    cwd: packageRoot,
    env,
    stdio: 'inherit',
  })
  return new Promise((resolveExit, reject) => {
    child.once('error', reject)
    child.once('close', (code) => resolveExit(code ?? 1))
  })
}

async function main(argv, env = process.env) {
  const { project, list } = parseArguments(argv)
  const files = selectedFiles(project, env)
  if (list) {
    process.stdout.write(`${files.join('\n')}\n`)
    return 0
  }
  return runVitest(project, files, env, PACKAGE_ROOT)
}

module.exports = {
  assignShards,
  fileSeconds,
  parseShard,
  projectFiles,
  selectedFiles,
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      process.stderr.write(`${error.message}\n`)
      process.exitCode = 1
    },
  )
}
