import { describe, expect, test } from 'vitest'
import { validate } from '@invimport/contracts'
import { agentSettings } from '#/test/agent-settings'
import {
  changedElsewhere,
  editsOnTop,
  pageChanges,
  pageProblems,
  pageValues,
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
  models: null,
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

describe('editsOnTop', () => {
  test('an edit made since the save was sent stays; every other field is as read', () => {
    const sent = edited((draft) => {
      draft.session_concurrency = 5
    })
    const now = structuredClone(sent)
    now.stages.research = { provider: 'claude', model: 'sonnet' }
    now.credentials.claude.subscription = { kind: 'hold', hold: HOLD }
    // The read after a save that can't be proven: it never applied, and 2 was saved elsewhere.
    const read = fields({ session_concurrency: 2 })
    const draft = editsOnTop(now, sent, read)

    expect(draft.session_concurrency).toBe(2)
    expect(draft.credentials.claude.subscription).toEqual({ kind: 'hold', hold: HOLD })
    expect(pageChanges(draft, read).map((change) => change.key)).toEqual([
      'stage_selections.research',
      'credentials.claude.subscription',
    ])
  })

  test('the decision settings, which have no control yet, are saved as read and follow another tab', () => {
    const saved = fields({ low_confidence: 'holding', important_fields: ['condition', 'quantity'] })
    const request = saveRequest(pageValues(saved), '3', SAVE_ID)

    expect(request.low_confidence).toBe('holding')
    expect(request.important_fields).toEqual(['condition', 'quantity'])
    // Another tab changed them while this draft's own edit was unsaved.
    const sent = edited((draft) => {
      draft.session_concurrency = 5
    })
    const read = fields({ low_confidence: 'holding', important_fields: [] })
    const draft = editsOnTop(structuredClone(sent), sent, read)

    expect(draft.low_confidence).toBe('holding')
    expect(draft.important_fields).toEqual([])
    expect(pageChanges(draft, read)).toEqual([])
    // This draft's own change to them stays, and is named as a change.
    const mine = structuredClone(sent)
    mine.important_fields = ['packaging']
    const kept = editsOnTop(mine, sent, read)

    expect(kept.important_fields).toEqual(['packaging'])
    expect(pageChanges(kept, read).map((change) => change.key)).toEqual(['important_fields'])
  })

  test('a draft not edited since becomes the saved settings', () => {
    const sent = edited((draft) => {
      draft.session_concurrency = 5
    })
    const saved = fields({ session_concurrency: 5 })

    expect(pageChanges(editsOnTop(structuredClone(sent), sent, saved), saved)).toEqual([])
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

describe('changedElsewhere', () => {
  const page = {
    unsettled: false,
    dirty: true,
    conflicted: false,
    baseRevision: '11',
    readRevision: '12',
    knownRevision: '0',
  }

  test('a later revision under unsaved changes is a change elsewhere', () => {
    expect(changedElsewhere(page)).toBe(true)
    // Revisions compare as numbers, not text.
    expect(changedElsewhere({ ...page, baseRevision: '9', readRevision: '10' })).toBe(true)
    expect(changedElsewhere({ ...page, readRevision: '11' })).toBe(false)
    expect(changedElsewhere({ ...page, baseRevision: '12', readRevision: '11' })).toBe(false)
  })

  test('a revision a save told this browser of counts before the settings are read', () => {
    expect(changedElsewhere({ ...page, readRevision: '11', knownRevision: '12' })).toBe(true)
    expect(changedElsewhere({ ...page, readRevision: '11', knownRevision: '11' })).toBe(false)
  })

  test('a refused save says so before the newer settings are read', () => {
    expect(changedElsewhere({ ...page, readRevision: '11', conflicted: true })).toBe(true)
  })

  test('nothing unsaved has nothing to lose, and an unsettled save may be what moved it', () => {
    expect(changedElsewhere({ ...page, dirty: false })).toBe(false)
    expect(changedElsewhere({ ...page, dirty: false, conflicted: true })).toBe(false)
    expect(changedElsewhere({ ...page, unsettled: true })).toBe(false)
    expect(changedElsewhere({ ...page, unsettled: true, conflicted: true })).toBe(false)
  })
})
