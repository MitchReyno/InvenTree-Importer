import { removeSpentCheckLists } from './check-list.repository.ts'
import { pruneVersionRows } from '#/agents/model-catalog/vm-catalog.repository.ts'
import { notifyBefore } from '#/agents/providers/provider-status-channel.ts'
import { vmAgentProfile } from '#/processing/sessions/session-policy.ts'
import type { Pool } from 'pg'
import { CREDENTIAL_COMMAND_BUDGET_MS } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { clock, every } from '#/time/clock.ts'
import type { CommandRunner } from './credential-command-channel.ts'
import {
  credentialOwnerId,
  credentialResolutions,
  lockVmCredentials,
  type CredentialKind,
} from './credential-holds.repository.ts'
import {
  removeOldTombstones,
  type CleanupRow,
  cleanupRows,
  claimDeletions,
  finishDeletion,
  knownHoldIds,
} from './credential-cleanup.repository.ts'

const RETENTION_DAYS = 7
const RETIREMENT_GRACE_MS = 10 * 60 * 1000
const OWNED_ORPHAN_AGE_MS = 60 * 60 * 1000

export function canRetire(row: CleanupRow, protectedVersions: ReadonlySet<string> | string | null) {
  const blocked =
    typeof protectedVersions === 'string'
      ? row.version_id === protectedVersions
      : protectedVersions !== null && protectedVersions.has(row.version_id)
  if (blocked) {
    return false
  }
  switch (row.state) {
    case 'adopted':
      return false
    case 'held':
      return row.expired
    case 'retired':
      return row.age_ms >= RETIREMENT_GRACE_MS
    case 'released':
    case 'deleting':
      return true
  }
}

function commandRoute(kind: CredentialKind) {
  if (kind.authentication === 'api_key') {
    return { provider: kind.provider, kind: 'key' } as const
  }
  return kind.provider === 'claude'
    ? ({ provider: 'claude', kind: 'token' } as const)
    : ({ provider: 'codex', kind: 'signin' } as const)
}

/** Neither list nor delete holds a database connection or the save lock. */
export async function cleanCredentialKind(
  pool: Pool,
  kind: CredentialKind,
  send: CommandRunner,
  signal?: AbortSignal,
) {
  const route = commandRoute(kind)
  const budget = CREDENTIAL_COMMAND_BUDGET_MS[kind.provider]
  const ownerId = await credentialOwnerId(pool)
  const list = await send({ ...route, action: 'list' }, budget)
  if (
    list.outcome !== 'versions' ||
    list.provider !== route.provider ||
    list.kind !== route.kind ||
    signal?.aborted
  ) {
    return
  }
  const { pending, orphans } = await transaction(pool, async (client) => {
    await lockVmCredentials(client)
    await removeSpentCheckLists(client)
    await removeOldTombstones(client, kind, RETENTION_DAYS)
    const rows = await credentialResolutions(client)
    const choice = rows.find(
      (row) => row.provider === kind.provider && row.authentication === kind.authentication,
    )
    const protectedVersions = new Set<string>()
    if (choice?.version_id) {
      protectedVersions.add(choice.version_id)
    }
    if (list.default.version_id) {
      protectedVersions.add(list.default.version_id)
    }
    const candidates = await cleanupRows(client, kind)
    const eligible = candidates.filter((row) => canRetire(row, protectedVersions))
    const pending = await claimDeletions(
      client,
      kind,
      eligible.map((row) => row.version_id),
      'deleting',
      // A hold is claimed while still held only once it has expired (canRetire).
      true,
    )
    const known = new Set(await knownHoldIds(client, kind))
    const orphans = list.versions
      .filter(
        (version) =>
          // TODO(#1656): a replaced sign-in an older image imported is still the guest's default and
          // has no owner, so it stays.
          version.owner_id === ownerId &&
          version.age_ms >= OWNED_ORPHAN_AGE_MS &&
          !protectedVersions.has(version.version_id) &&
          !known.has(version.version_id),
      )
      .map((version) => version.version_id)
    return { pending, orphans }
  })
  const targets = [
    ...pending.map(({ version_id }) => ({ version_id, tracked: true })),
    ...orphans.map((version_id) => ({ version_id, tracked: false })),
  ]
  for (const { version_id, tracked } of targets) {
    if (signal?.aborted) {
      return
    }
    const answer = await send({ ...route, action: 'delete', version_id, owner_id: ownerId }, budget)
    if (
      tracked &&
      answer.outcome === 'deleted' &&
      answer.provider === route.provider &&
      answer.version_id === version_id
    ) {
      await transaction(pool, async (client) => {
        await finishDeletion(client, kind, version_id, 'deleted')
        await pruneVersionRows(client, kind)
      })
    }
  }
}

export const CLEANUP_CHANNEL = 'bench_agent_credential_cleanup'
const MIN_PASS_MS = 60_000
const PERIOD_MS = 10 * MIN_PASS_MS

/** No overlap between passes. A reconnect inside the rate limit still gets its pass. */
export function scheduleCleanup(run: () => Promise<void>, failed: (error: unknown) => void) {
  let active: Promise<void> | undefined
  let cancelRetry: (() => void) | undefined
  let last = -Infinity
  let closed = false
  let queued = false

  function request() {
    if (closed || cancelRetry) {
      return
    }
    const wait = last + MIN_PASS_MS - clock.now()
    if (wait > 0) {
      cancelRetry = clock.after(
        wait,
        () => {
          cancelRetry = undefined
          request()
        },
        { unref: true },
      )
      return
    }
    if (active) {
      queued = true
      return
    }
    last = clock.now()
    active = run()
      .catch(failed)
      .finally(() => {
        active = undefined
        if (queued) {
          queued = false
          request()
        }
      })
  }

  const stopPeriodic = every(PERIOD_MS, request, { unref: true })
  request()
  return {
    request,
    async close() {
      closed = true
      stopPeriodic()
      cancelRetry?.()
      cancelRetry = undefined
      await active
    },
  }
}

export async function cleanCredentials(pool: Pool, send: CommandRunner, signal: AbortSignal) {
  for (const provider of ['claude', 'codex'] as const) {
    for (const authentication of ['subscription', 'api_key'] as const) {
      if (signal.aborted) {
        return
      }
      await cleanCredentialKind(pool, { provider, authentication }, send, signal)
    }
  }
}

/** Best-effort wakeup. The worker also runs on its own schedule. */
export function requestCleanup(pool: Pool, profile: string | undefined) {
  if (vmAgentProfile(profile)) {
    void notifyBefore(pool, CLEANUP_CHANNEL, '', clock.now() + 1000).catch(() => {})
  }
}
