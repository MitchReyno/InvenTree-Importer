// The record the app keeps beside its database of each InvenTree write, for the command that
// empties that database. The app itself never moves or removes one.

const { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename } = require('node:fs/promises')
const { join } = require('node:path')

const WITNESS = /^[a-f0-9-]{36}\.json$/

/** Outside the gate, which designation refuses when it holds anything unexpected. */
function setAsideRoot(root) {
  return join(root, 'retained/set-aside-witnesses')
}

/** Whether `path`, when it exists, is reached through a link. */
async function isLinked(path) {
  try {
    return (await realpath(path)) !== path
  } catch (error) {
    if (error.code === 'ENOENT') return (await lstat(path).catch(() => null)) !== null
    throw error
  }
}

/**
 * The app's witness files. Refuses a folder that holds anything else, and a linked folder for
 * either end of the move: media removal could delete files moved through one.
 */
async function witnessFiles(root) {
  const directory = join(await realpath(root), 'retained/gate/witnesses')
  const names = await readdir(directory).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  if (names.length === 0) {
    return { directory, names }
  }
  const aside = setAsideRoot(await realpath(root))
  if (await isLinked(aside)) {
    throw Object.assign(new Error('unexpected_gate_contents'), {
      details: [`${aside} must be a folder, not a link`],
    })
  }
  if ((await isLinked(directory)) || !names.every((name) => WITNESS.test(name))) {
    throw Object.assign(new Error('unexpected_gate_contents'), {
      details: [`Only the app's own files belong in ${directory}`],
    })
  }
  return { directory, names }
}

/** A file's JSON, or undefined when it is missing or is not whole JSON. */
async function readJson(path) {
  const text = await readFile(path, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * How many witness files the app has, and whether a wipe may move them: only when every one
 * stands for a write to the InvenTree at `origin`, the development one its record names. The
 * gate says where its deployment writes, and each file names its deployment.
 */
async function inspectWitnesses(root, origin) {
  const { directory, names } = await witnessFiles(root)
  if (names.length === 0) {
    return { count: 0, movable: true }
  }
  const activation = await readJson(join(directory, '../activation.json'))
  let movable = origin !== undefined && activation?.origin === origin
  for (const name of movable ? names : []) {
    const witness = await readJson(join(directory, name))
    // A file cut short by a crash stands for no write: each is whole before its request is sent.
    if (witness !== undefined && witness?.deploymentId !== activation.deploymentId) {
      movable = false
    }
  }
  return { count: names.length, movable }
}

/**
 * Moves every witness file to a new folder of its own, so nothing is overwritten. Stopping
 * part-way leaves the rest in place, where they still block writes until this runs again.
 */
async function setWitnessesAside(root, { move = rename } = {}) {
  const { directory, names } = await witnessFiles(root)
  if (names.length === 0) {
    return { count: 0 }
  }
  const parent = setAsideRoot(root)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const day = new Date().toISOString().slice(0, 10)
  const folder = await mkdtemp(join(parent, `${day}-`))
  for (const name of names) {
    await move(join(directory, name), join(folder, name))
  }
  return { count: names.length, folder }
}

module.exports = { inspectWitnesses, setAsideRoot, setWitnessesAside }
