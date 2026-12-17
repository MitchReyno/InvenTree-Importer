import type { CredentialResolution } from './credential-holds.repository.ts'
import { assert } from '@invimport/test-kit/assert'
import { describe, test } from 'vitest'
import { canRetire } from './credential-cleanup.service.ts'
import type { CleanupRow } from './credential-cleanup.repository.ts'
import { pageFacts } from '#/agents/agent-page.service.ts'
import { projectReadiness } from '#/agents/agent-readiness.service.ts'
import { unsavedAgentSettings } from '#/agents/settings.service.ts'

const events = [
  'check',
  'refusal',
  'lostCheck',
  'release',
  'expiry',
  'save',
  'otherScope',
  'remove',
  'list',
  'mark',
  'delete',
  'lostDelete',
  'dispatch',
  'mount',
  'stop',
  'killStart',
  'killStop',
  'keeperRestart',
  'workerRestart',
] as const

function run(seed: number, trace: string[]) {
  let random = seed
  function index(length: number) {
    random = (Math.imul(1664525, random) + 1013904223) >>> 0
    return Math.floor((random / 4294967296) * length)
  }
  const kind = { provider: 'claude', authentication: 'api_key' } as const
  const settings = unsavedAgentSettings()
  settings.providers.claude.enabled = true
  settings.providers.claude.authentication = kind.authentication
  settings.default_provider = 'claude'
  const rows = new Map<string, CleanupRow>()
  const sharedDefault = 'd'.repeat(32)
  const foreignVersion = 'f'.repeat(32)
  const ownerA = '11111111-1111-4111-8111-111111111111'
  const ownerB = '22222222-2222-4222-8222-222222222222'
  const guest = new Map<string, { secret: string; owner_id: string | null; age_ms: number }>([
    [sharedDefault, { secret: 'synthetic-secret-default', owner_id: null, age_ms: 7200000 }],
    [foreignVersion, { secret: 'synthetic-secret-foreign', owner_id: ownerB, age_ms: 7200000 }],
  ])
  const journal = new Set<string>()
  let selected: string | null = null
  let dispatched: string | null = null
  let listed: Array<{ version_id: string; owner_id: string | null; age_ms: number }> | undefined
  let pending: Array<{ version_id: string; tracked: boolean }> = []
  let mounted: string | null = null
  const revisions = [0, 0]
  for (let step = 1; step <= 96; step++) {
    const event = events[index(events.length)]!
    const held = [...rows.values()].filter((row) => row.state === 'held' && !row.expired)
    const chosen = held[index(held.length)]
    trace.push(event + ' ' + (chosen?.version_id.slice(-2) ?? '-'))
    for (const row of rows.values()) {
      row.age_ms += 60000
      row.expired = row.age_ms >= 3600000
    }
    for (const entry of guest.values()) {
      entry.age_ms += 60000
    }
    // shared-vm/credentials/credential-command.ts check creates an immutable guest version bound to owner_id.
    // A lost answer creates no server hold. Removal needs matching owner_id and keeper retirement.
    switch (event) {
      case 'check':
      case 'lostCheck': {
        if (held.length >= 4) break
        const version_id = step.toString(16).padStart(32, '0')
        guest.set(version_id, {
          secret: 'synthetic-secret-' + step,
          owner_id: ownerA,
          age_ms: 0,
        })
        if (event === 'check')
          rows.set(version_id, { version_id, state: 'held', age_ms: 0, expired: false })
        break
      }
      case 'refusal':
        break
      case 'release':
        if (chosen) chosen.state = 'released'
        break
      case 'expiry':
        if (chosen) {
          chosen.age_ms = 3600000
          chosen.expired = true
        }
        break
      case 'save':
      case 'otherScope':
      case 'remove': {
        const scope = event === 'otherScope' ? 1 : 0
        const facts = pageFacts(
          [],
          [...rows.values()].map((row) => ({ ...kind, ...row })),
        )
        if (
          event !== 'remove' &&
          (!chosen || facts.hold(kind.provider, kind.authentication, chosen.version_id) !== 'held')
        )
          break
        if (selected) {
          const old = rows.get(selected)!
          old.state = 'retired'
          old.age_ms = 0
        }
        selected = event === 'remove' ? null : chosen!.version_id
        if (selected) rows.get(selected)!.state = 'adopted'
        revisions[scope]++
        break
      }
      case 'list':
        listed = [...guest.entries()].map(([version_id, entry]) => ({
          version_id,
          owner_id: entry.owner_id,
          age_ms: entry.age_ms,
        }))
        break
      case 'mark': {
        if (!listed) break
        pending = []
        const protectedVersions = new Set<string>([sharedDefault])
        if (selected) protectedVersions.add(selected)
        for (const row of rows.values()) {
          if (!canRetire(row, protectedVersions)) continue
          if (row.state === 'held') assert.ok(row.expired)
          if (row.state === 'retired') assert.ok(row.age_ms >= 600000)
          assert.notStrictEqual(row.state, 'adopted')
          row.state = 'deleting'
          pending.push({ version_id: row.version_id, tracked: true })
        }
        for (const entry of listed) {
          if (
            entry.owner_id === ownerA &&
            entry.age_ms >= 3600000 &&
            !protectedVersions.has(entry.version_id) &&
            !rows.has(entry.version_id)
          ) {
            pending.push({ version_id: entry.version_id, tracked: false })
          }
        }
        listed = undefined
        break
      }
      case 'delete':
      case 'lostDelete': {
        const target = pending.pop()
        if (target && !journal.has(target.version_id)) {
          const entry = guest.get(target.version_id)
          if (entry) {
            assert.notStrictEqual(target.version_id, sharedDefault)
            assert.strictEqual(entry.owner_id, ownerA)
            if (target.tracked) {
              assert.strictEqual(rows.get(target.version_id)?.state, 'deleting')
            } else {
              assert.ok(entry.age_ms >= 3600000)
              assert.ok(!rows.has(target.version_id))
            }
            guest.delete(target.version_id)
          }
          if (target.tracked && event === 'delete') rows.delete(target.version_id)
        }
        break
      }
      case 'dispatch':
        if (!mounted) dispatched = selected
        break
      // As in the keeper, ownership enters the journal before the mount, and survives
      // a killed launcher until removal is confirmed, including across keeper restarts.
      case 'killStart':
      case 'mount':
        if (dispatched && guest.has(dispatched)) {
          journal.add(dispatched)
          if (event === 'mount') mounted = dispatched
        }
        break
      case 'killStop':
        mounted = null
        dispatched = null
        break
      case 'stop':
        journal.clear()
        mounted = null
        dispatched = null
        break
      case 'workerRestart':
        pending = []
        listed = undefined
        break
      case 'keeperRestart':
        if (!mounted) journal.clear()
        break
    }
    assert.ok(guest.has(sharedDefault))
    assert.ok(guest.has(foreignVersion))
    if (selected) assert.ok(guest.has(selected))
    if (mounted) assert.strictEqual(mounted, dispatched)
    for (const id of journal) assert.ok(guest.has(id))
    for (const row of rows.values()) {
      if (row.state === 'held' || row.state === 'adopted') assert.ok(guest.has(row.version_id))
      assert.ok(!JSON.stringify(row).includes('synthetic-secret-'))
    }
    const resolution: CredentialResolution = { ...kind, version_id: selected, selected: true }
    const available =
      pageFacts([resolution], []).presence(kind.provider, kind.authentication) === 'present'
    assert.strictEqual(available, projectReadiness(settings, [resolution], []).state === 'ready')
    assert.strictEqual(available, !!selected)
  }
}

describe('credential-sequence', () => {
  test('holds, saves, interrupted launches and cleanup preserve credential identity', () => {
    const count = Number(process.env.CREDENTIAL_SEQUENCE_SEEDS ?? 10)
    assert.ok(Number.isSafeInteger(count) && count > 0)
    for (let seed = 1; seed <= count; seed++) {
      const trace: string[] = []
      try {
        run(seed, trace)
      } catch (cause) {
        throw new Error('seed ' + seed + ' ' + trace.join(', '), { cause })
      }
    }
  })
})
