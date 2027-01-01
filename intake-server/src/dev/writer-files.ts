import { lstat, readFile, readdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

// Erasable TypeScript only: the dev supervisor loads this module through Node's type stripping.

/** The runner's private configuration, beside the gate in retained state. */
export function localRunnerConfigPath(root: string) {
  return join(root, 'retained/runner.json')
}

/** The gate whose activation the runner checks before each write. */
export function localGateRoot(root: string) {
  return join(root, 'retained/gate')
}

/** Removes what a write of `path` left behind when it stopped before its rename. */
export async function removeTemporaries(path: string) {
  const prefix = `${basename(path)}.`
  const names = await readdir(dirname(path)).catch(() => [])
  for (const name of names) {
    if (name.startsWith(prefix) && name.endsWith('.tmp')) {
      await rm(join(dirname(path), name), { force: true })
    }
  }
}

/** Leaves no writer token on disk; the runner's roles and gate stay. */
export async function removeLocalRunnerConfig(root: string) {
  await rm(localRunnerConfigPath(root), { force: true })
  await removeTemporaries(localRunnerConfigPath(root))
}

async function exists(path: string) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw error
  }
}

export function activationExists(root: string) {
  return exists(join(localGateRoot(root), 'activation.json'))
}

/** A refusal with the lines that tell the operator what to do, which the launcher prints. */
function refusal(code: string, details: string[]) {
  return Object.assign(new Error(code), { details })
}

const NOT_DESIGNATED = [
  'This InvenTree has not been designated for writing by this app.',
  'Run `pnpm dev:designate --confirm-origin=<its address> --label=<a name for it>` with the same settings.',
]

function gateMissing(root: string) {
  return refusal('live_app_gate_missing', [
    "This app's permission to write was deleted after it was designated, so it can't write any more.",
    `To write again, remove ${root} and designate again. Its batches and its record of what it wrote go with it, so check InvenTree before approving the same lots.`,
  ])
}

/**
 * How far designating a live app's server got, from its private files alone. `writer` is saved
 * last, so a saved one with no activation means the gate was deleted since.
 */
async function liveAppProgress(root: string) {
  const path = join(root, 'app.json')
  if (!(await exists(path))) {
    return (await exists(join(root, 'initializing'))) ? 'setup_interrupted' : 'new'
  }
  let state: { target?: { live?: unknown } | null; writer?: unknown } | null
  try {
    state = JSON.parse(await readFile(path, 'utf8'))
  } catch {
    throw new Error('invalid_dev_state')
  }
  if (state?.target?.live !== true) {
    throw new Error('development_target_binding_changed')
  }
  if (!state.writer) {
    return 'unfinished'
  }
  return (await activationExists(root)) ? 'designated' : 'gate_missing'
}

/** A live app starts only once `pnpm dev:designate` has finished, and never finishes it itself. */
export async function requireDesignatedApp(root: string) {
  const progress = await liveAppProgress(root)
  if (progress === 'gate_missing') {
    throw gateMissing(root)
  }
  if (progress !== 'designated') {
    throw refusal('live_app_not_designated', NOT_DESIGNATED)
  }
}

/** `pnpm dev:designate` starts a designation or finishes one, and never repeats or repairs one. */
export async function requireUndesignatedApp(root: string) {
  const progress = await liveAppProgress(root)
  if (progress === 'designated') {
    throw refusal('designation_exists', [
      'This app is already designated. Start it with `pnpm dev`.',
    ])
  }
  if (progress === 'gate_missing') {
    throw gateMissing(root)
  }
  if (progress === 'setup_interrupted') {
    throw refusal('live_app_setup_interrupted', [
      'An earlier run stopped before anything was designated.',
      `Remove ${root}, then run this command again.`,
    ])
  }
}
