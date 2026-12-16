import { describe, expect, test } from 'vitest'
import { validate } from '@invimport/contracts'
import { agentSettings } from '#/test/agent-settings'
import {
  changedElsewhere,
  ownVersions,
  unreadSaves,
  pageChanges,
  pageProblems,
  pageValues,
  rebaseDraft,
  saveRequest,
  withoutCredential,
  type PageValues,
} from './page-draft'

const claude = { provider: 'claude', authentication: 'subscription', model: 'opus' } as const
const SAVE_ID = '10000000-0000-4000-8000-000000000001'
const HOLD = {
  hold_id: 'a'.repeat(32),
  checked_at: '2026-12-15T03:00:00.000Z',
  expires_at: '2026-12-15T04:00:00.000Z',
  model_count: 14,
}

function fields(overrides = {}) {
  const { revision: _revision, ...settings } = agentSettings('3', claude, overrides)

  return settings
}

const present = () => 'present' as const

function edited(change: (values: PageValues) => void, overrides = {}) {
  const values = pageValues(fields(overrides))
  change(values)

  return values
}

describe('saveRequest', () => {
  test('an unchanged draft sends the saved settings and no credentials', () => {
    const saved = fields({ stage_instructions: { research: 'Datasheets first.' } })
    const request = saveRequest(pageValues(saved), '3', SAVE_ID)

    expect(request).toEqual({ page_save: 1, expected_revision: '3', save_id: SAVE_ID, ...saved })
    expect(() => validate('AgentSettingsUpdate', request)).not.toThrow()
  })

  test('names a held credential by its hold and a removal as one', () => {
    const values = edited((draft) => {
      draft.credentials.claude.api_key = { kind: 'hold', hold: HOLD }
      draft.credentials.codex.subscription = { kind: 'remove' }
    })

    expect(saveRequest(values, '3', SAVE_ID).credentials).toEqual({
      claude: { api_key: { hold_id: HOLD.hold_id } },
      codex: { subscription: { remove: true } },
    })
  })

  test('a step back on Default and an emptied instruction box are left out', () => {
    const values = edited(
      (draft) => {
        draft.stages.research = { provider: '', model: '' }
        draft.stage_instructions.research = ''
      },
      {
        stage_selections: { research: { provider: 'claude', model: 'sonnet' } },
        stage_instructions: { research: 'Datasheets first.' },
      },
    )
    const request = saveRequest(values, '3', SAVE_ID)

    expect(request.stage_selections).toEqual({})
    expect(request.stage_instructions).toEqual({})
  })
})

describe('pageChanges', () => {
  test('saved settings have no changes', () => {
    expect(pageChanges(pageValues(fields()), fields())).toEqual([])
  })

  test('names each change in page order, credentials last', () => {
    const values = edited((draft) => {
      draft.stages.research = { provider: 'codex', model: 'gpt-6.2-sol', effort: 'high' }
      draft.providers.claude.authentication = 'api_key'
      draft.credentials.claude.api_key = { kind: 'hold', hold: HOLD }
    })

    expect(pageChanges(values, fields()).map((change) => change.label)).toEqual([
      'Claude sign-in',
      'Research model and effort',
      'Claude’s new key',
    ])
  })

  test('a step’s change is named for the part that changed', () => {
    const step = { provider: 'claude', model: 'opus', effort: 'high' } as const
    const saved = { stage_selections: { research: step } }

    const label = (change: (values: PageValues) => void) =>
      pageChanges(edited(change, saved), fields(saved)).map((made) => made.label)

    expect(
      label((draft) => {
        draft.stages.research = { ...step, effort: 'low' }
      }),
    ).toEqual(['Research effort'])
    expect(
      label((draft) => {
        draft.stages.research = { ...step, model: 'sonnet' }
      }),
    ).toEqual(['Research model'])
  })

  test('a field set back to its saved value is no longer a change', () => {
    const values = edited((draft) => {
      draft.session_concurrency = 5
    })
    expect(pageChanges(values, fields())).toHaveLength(1)
    values.session_concurrency = fields().session_concurrency

    expect(pageChanges(values, fields())).toEqual([])
  })

  test('a sign-out and a removal are named as what they do', () => {
    const values = edited((draft) => {
      draft.credentials.codex.subscription = { kind: 'remove' }
      draft.credentials.claude.subscription = { kind: 'remove' }
    })

    expect(pageChanges(values, fields()).map((change) => change.label)).toEqual([
      'Claude’s token removal',
      'Codex sign-out',
    ])
  })
})

describe('rebaseDraft', () => {
  test('keeps the operator’s edits on newer settings and marks a field both changed', () => {
    const base = fields({ session_concurrency: 3 })
    const values = edited(
      (draft) => {
        draft.session_concurrency = 5
        draft.stages.research = { provider: 'claude', model: 'sonnet' }
        draft.credentials.claude.subscription = { kind: 'hold', hold: HOLD }
      },
      { session_concurrency: 3 },
    )
    const newer = fields({ session_concurrency: 2, auto_tags_default: false })
    const rebased = rebaseDraft(values, base, newer)

    expect(rebased.both).toEqual(['session_concurrency'])
    expect(rebased.values.session_concurrency).toBe(5)
    expect(rebased.values.stages.research).toEqual({ provider: 'claude', model: 'sonnet' })
    // A field only the other tab changed takes its value.
    expect(rebased.values.auto_tags_default).toBe(false)
    expect(rebased.values.credentials.claude.subscription).toEqual({ kind: 'hold', hold: HOLD })
    expect(pageChanges(rebased.values, newer).map((change) => change.key)).toEqual([
      'session_concurrency',
      'stage_selections.research',
      'credentials.claude.subscription',
    ])
  })

  test('an untouched draft becomes the newer settings', () => {
    const newer = fields({ session_concurrency: 2 })
    const rebased = rebaseDraft(pageValues(fields()), fields(), newer)

    expect(rebased.both).toEqual([])
    expect(pageChanges(rebased.values, newer)).toEqual([])
  })
})

describe('pageProblems', () => {
  test('a valid page has none', () => {
    expect(pageProblems(pageValues(fields()), present)).toEqual([])
  })

  test('marks an on provider without a key, an off default provider and a step on it', () => {
    const both = {
      providers: {
        claude: { enabled: true, authentication: 'subscription', default_model: 'opus' },
        codex: { enabled: true, authentication: 'subscription', default_model: 'gpt-6.2-sol' },
      },
      default_provider: 'codex',
      stage_selections: { research: { provider: 'codex', model: 'gpt-6.2-sol' } },
    }
    const values = edited((draft) => {
      draft.providers.claude.authentication = 'api_key'
      draft.providers.codex.enabled = false
    }, both)

    const presence = (_provider: string, method: string) =>
      method === 'api_key' ? ('missing' as const) : ('present' as const)

    expect(pageProblems(values, presence)).toEqual([
      { key: 'credentials.claude.api_key', code: 'missing_credential', text: 'On, but no key' },
      {
        key: 'default_provider',
        code: 'provider_off',
        text: 'Codex is the default provider, but it’s off. Turn Codex on, or choose Claude.',
      },
      {
        key: 'stage_selections.research',
        code: 'provider_off',
        text: 'Codex is off. Choose another model or turn Codex on.',
      },
    ])
  })

  test('no provider on is refused, and an unknown status does not block', () => {
    const values = edited((draft) => {
      draft.providers.claude.enabled = false
      draft.default_provider = ''
    })

    expect(pageProblems(values, () => 'unknown').map((problem) => problem.text)).toEqual([
      'Turn on at least one provider',
    ])
    expect(pageProblems(pageValues(fields()), () => 'unknown')).toEqual([])
  })

  test('a removal leaves an on provider without its credential; a held one counts as in place', () => {
    const removed = edited((draft) => {
      draft.credentials.claude.subscription = { kind: 'remove' }
    })
    expect(pageProblems(removed, present).map((problem) => problem.text)).toEqual([
      'On, but no token',
    ])
    const held = edited((draft) => {
      draft.credentials.claude.subscription = { kind: 'hold', hold: HOLD }
    })

    expect(pageProblems(held, () => 'missing')).toEqual([])
  })
})

describe('withoutCredential', () => {
  test('drops one held credential and keeps every other change', () => {
    const values = edited((draft) => {
      draft.session_concurrency = 5
      draft.credentials.claude.api_key = { kind: 'hold', hold: HOLD }
      draft.credentials.codex.subscription = { kind: 'remove' }
    })
    const rest = withoutCredential(values, 'credentials.claude.api_key')

    expect(rest.credentials.claude.api_key).toBeNull()
    expect(rest.credentials.codex.subscription).toEqual({ kind: 'remove' })
    expect(rest.session_concurrency).toBe(5)
    expect(values.credentials.claude.api_key).not.toBeNull()
  })
})

describe('a page’s own saves of a credential', () => {
  const OLD = 'b'.repeat(32)
  const OTHER = 'c'.repeat(32)
  const KEY = 'credentials.claude.api_key'
  const sent = [
    { key: KEY, saveId: 'first', version: OLD },
    { key: 'credentials.codex.api_key', saveId: 'first', version: 'd'.repeat(32) },
    { key: KEY, saveId: 'second', version: null },
    { key: KEY, saveId: 'third', version: OTHER },
  ] as const

  test('a status that shows none of them leaves them all unread', () => {
    expect(unreadSaves(sent, KEY, 'e'.repeat(32))).toEqual(['first', 'second', 'third'])
  })

  test('a status that shows one leaves only the saves sent after it', () => {
    expect(unreadSaves(sent, KEY, OLD)).toEqual(['second', 'third'])
    expect(unreadSaves(sent, KEY, null)).toEqual(['third'])
    expect(unreadSaves(sent, KEY, OTHER)).toEqual([])
  })

  test('a draft accounts for its unread saves only while they may have applied', () => {
    const draft = { kind: 'hold', hold: HOLD, seen: [OLD], unread: ['second', 'third'] } as const

    expect(ownVersions(draft, KEY, sent)).toEqual([null, OTHER])
    expect(changedElsewhere(draft, null, ownVersions(draft, KEY, sent))).toBe(false)
    // The second save was refused, and forgotten: nothing in use is then someone else's doing.
    const left = sent.filter(({ saveId }) => saveId !== 'second')
    expect(ownVersions(draft, KEY, left)).toEqual([OTHER])
    expect(changedElsewhere(draft, null, ownVersions(draft, KEY, left))).toBe(true)
  })
})

describe('changedElsewhere', () => {
  const OLD = 'b'.repeat(32)
  const OTHER = 'c'.repeat(32)

  test('a change is in both places once another version than it was made over is in use', () => {
    const replace = { kind: 'hold', hold: HOLD, seen: [OLD] } as const
    expect(changedElsewhere(replace, OLD)).toBe(false)
    expect(changedElsewhere(replace, OTHER)).toBe(true)
    expect(changedElsewhere(replace, null)).toBe(true)

    const remove = { kind: 'remove', seen: [OLD] } as const
    expect(changedElsewhere(remove, OLD)).toBe(false)
    expect(changedElsewhere(remove, OTHER)).toBe(true)
    // Removed elsewhere already: the page's own removal changes nothing more.
    expect(changedElsewhere(remove, null)).toBe(false)

    const added = { kind: 'hold', hold: HOLD, seen: [null] } as const
    expect(changedElsewhere(added, null)).toBe(false)
    expect(changedElsewhere(added, OTHER)).toBe(true)
  })

  test('the page’s own doing is not elsewhere: its hold in use, or an unsettled save’s', () => {
    expect(changedElsewhere({ kind: 'hold', hold: HOLD, seen: [OLD] }, HOLD.hold_id)).toBe(false)
    expect(changedElsewhere({ kind: 'hold', hold: HOLD, seen: [OLD, OTHER] }, OTHER)).toBe(false)
  })

  test('nothing is said while the agent VM hasn’t said what is in use, then or now', () => {
    expect(changedElsewhere({ kind: 'hold', hold: HOLD }, OTHER)).toBe(false)
    expect(changedElsewhere({ kind: 'hold', hold: HOLD, seen: [OLD] }, undefined)).toBe(false)
    expect(changedElsewhere(null, OTHER)).toBe(false)
  })
})
