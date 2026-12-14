// What a lane was started for and what its guest mounted (design decision 6). The coordinator
// names a selector in the lane's start line; the turn keeper resolves it once, when it journals
// the run, and passes the run, the selector and the version to the guest's containers
// (`tooling/deployment/keeper/container-specs.mjs`, `laneEnvironment`); the guest greets with them;
// and the turn command carries the credential the guest must have mounted.

/** A credential version's ID, as the guest's versions store makes it. */
const VERSION_ID = /^[0-9a-f]{32}$/
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ROUTES = ['claude', 'codex', 'claude-key', 'codex-key', 'none'] as const
const BINDING_KEYS = ['credential_missing', 'route', 'run_id', 'selector', 'version_id']
const CREDENTIAL_KEYS = ['route', 'run_id', 'version_id']

/** The keeper's route: a provider and method, or `none` for the general relay. */
export type LaneRoute = (typeof ROUTES)[number]

/** What a start line asks the keeper to mount: the route's default, one version, or nothing. */
export type LaneSelector = 'default' | 'probe' | string

/** The guest's account of its lane, as its greeting carries it. */
export interface LaneBinding {
  selector: LaneSelector
  route: LaneRoute
  /** The version the keeper mounted, or null for none. */
  version_id: string | null
  /** The keeper's run, which names the run's containers and its removal record. */
  run_id: string
  /** The selector's version couldn't be mounted: retired, missing, or a default of none. */
  credential_missing: boolean
}

/** The turn command's `credential`: the route, the mounted version and the keeper's run. */
export interface TurnCredential {
  route: LaneRoute
  version_id: string | null
  run_id: string
}

export function providerRoute(
  provider: 'claude' | 'codex',
  method: 'subscription' | 'api_key',
): LaneRoute {
  if (method === 'subscription') {
    return provider
  }
  return provider === 'claude' ? 'claude-key' : 'codex-key'
}

/** Exactly one flag selects the provider and billing method. */
export function guestProvider(env: NodeJS.ProcessEnv) {
  const claude = env.INTAKE_VM_CLAUDE_SUBSCRIPTION === '1'
  const codex = env.INTAKE_VM_CODEX_SUBSCRIPTION === '1'
  const key = env.INTAKE_VM_API_KEY_PROVIDER
  if (key !== undefined) {
    if (claude || codex || (key !== 'codex' && key !== 'claude')) {
      throw new Error('invalid_lane')
    }
    return { provider: key, authentication: 'api_key' } as const
  }
  if (claude && codex) {
    throw new Error('invalid_lane')
  }
  if (!claude && !codex) {
    return undefined
  }
  return { provider: claude ? 'claude' : 'codex', authentication: 'subscription' } as const
}

export function isVersionId(value: unknown): value is string {
  return typeof value === 'string' && VERSION_ID.test(value)
}

export function isLaneSelector(value: unknown): value is LaneSelector {
  return value === 'default' || value === 'probe' || isVersionId(value)
}

function isRoute(value: unknown): value is LaneRoute {
  return ROUTES.some((route) => route === value)
}

function exactKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const present = Object.keys(value).sort()
  return present.length === keys.length && present.every((key, index) => key === keys[index])
}

/**
 * A lane binding with exactly its fields, and a version consistent with its selector: a probe or
 * the `none` route mounts nothing and misses nothing; otherwise the version is the one named (or
 * the default's), or none with the credential missing. Throws `invalid_lane` for anything else.
 */
export function laneBinding(value: unknown): LaneBinding {
  if (
    !exactKeys(value, BINDING_KEYS) ||
    !isLaneSelector(value.selector) ||
    !isRoute(value.route) ||
    typeof value.run_id !== 'string' ||
    !RUN_ID.test(value.run_id) ||
    typeof value.credential_missing !== 'boolean' ||
    !(value.version_id === null || isVersionId(value.version_id))
  ) {
    throw new Error('invalid_lane')
  }
  const binding = value as unknown as LaneBinding
  if (!mountFits(binding)) {
    throw new Error('invalid_lane')
  }
  return binding
}

/** Whether the binding's mount is one its selector can give. */
function mountFits(binding: LaneBinding) {
  const mountsNothing = binding.selector === 'probe' || binding.route === 'none'
  if (mountsNothing) {
    return binding.version_id === null && !binding.credential_missing
  }
  if (binding.credential_missing) {
    return binding.version_id === null
  }
  if (binding.selector === 'default') {
    return binding.version_id !== null
  }
  return binding.version_id === binding.selector
}

/** The credential a turn command on this lane carries. */
export function turnCredential(binding: LaneBinding): TurnCredential {
  return { route: binding.route, version_id: binding.version_id, run_id: binding.run_id }
}

/** A command's `credential` with exactly its fields, or undefined for anything else. */
export function commandCredential(value: unknown): TurnCredential | undefined {
  if (
    !exactKeys(value, CREDENTIAL_KEYS) ||
    !isRoute(value.route) ||
    typeof value.run_id !== 'string' ||
    !RUN_ID.test(value.run_id) ||
    !(value.version_id === null || isVersionId(value.version_id))
  ) {
    return undefined
  }
  return value as unknown as TurnCredential
}

export function sameCredential(a: TurnCredential, b: TurnCredential) {
  return a.route === b.route && a.version_id === b.version_id && a.run_id === b.run_id
}

/**
 * The lane the keeper started this guest for, from the variables it sets on the guest's
 * containers. Throws `invalid_lane` when they are missing or inconsistent: such a launcher is
 * from another release, and its guest must not greet as this one.
 */
export function laneFromEnvironment(env: NodeJS.ProcessEnv, route: LaneRoute): LaneBinding {
  const version = env.INTAKE_VM_CREDENTIAL_VERSION
  const missing = env.INTAKE_VM_CREDENTIAL_MISSING
  if (missing !== '0' && missing !== '1') {
    throw new Error('invalid_lane')
  }
  return laneBinding({
    selector: env.INTAKE_VM_LANE_SELECTOR,
    route,
    version_id: version === 'none' ? null : version,
    run_id: env.INTAKE_VM_RUN_ID,
    credential_missing: missing === '1',
  })
}
