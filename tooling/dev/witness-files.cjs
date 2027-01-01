// The record the app keeps beside its database of each InvenTree write, for the command that
// empties that database. The app itself never moves or removes one.

const { lstat, mkdir, mkdtemp, readdir, realpath, rename } = require('node:fs/promises')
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

module.exports = { setAsideRoot, setWitnessesAside, witnessFiles }
