import { describe, expect, test } from 'vitest'
import { agentSettings } from '#/test/agent-settings'
import { fieldValue, sameField, withFields } from './settings-fields'

const claude = { provider: 'claude', authentication: 'subscription', model: 'opus' } as const

function fields(revision: string, overrides = {}) {
  const { revision: _revision, ...settings } = agentSettings(revision, claude, overrides)
  return settings
}

describe('withFields', () => {
  test('copies only the named fields, leaving the others and the source untouched', () => {
    const confirmed = fields('3', { session_concurrency: 3, auto_tags_default: false })
    const draft = fields('3', {
      session_concurrency: 6,
      auto_tags_default: true,
      new_batch_instructions: 'half-typed',
      web: { public_pages: false, prefer_datasheets: false },
    })
    const sent = withFields(confirmed, draft, ['session_concurrency', 'web.public_pages'])
    expect(sent.session_concurrency).toBe(6)
    expect(sent.web).toEqual({ public_pages: false, prefer_datasheets: true })
    expect(sent.auto_tags_default).toBe(false)
    expect(sent.new_batch_instructions).toBe('')
    expect(confirmed.web.public_pages).toBe(true)
  })

  test('copies one stage’s lots per session, leaving the other stage’s and the source', () => {
    const confirmed = fields('3', { lots_per_session: { research: 5, images: 8 } })
    const draft = fields('3', { lots_per_session: { research: 2, images: 15 } })
    const sent = withFields(confirmed, draft, ['lots_per_session.images'])
    expect(sent.lots_per_session).toEqual({ research: 5, images: 15 })
    expect(fieldValue(sent, 'lots_per_session.images')).toBe(15)
    expect(sameField(sent, draft, 'lots_per_session.research')).toBe(false)
    expect(confirmed.lots_per_session.images).toBe(8)
  })

  test('copies one step’s instructions, or removes them, leaving the other steps’', () => {
    const confirmed = fields('3', {
      stage_instructions: { research: 'Datasheet first.', images: 'Keep the bag.' },
    })
    const draft = fields('3', { stage_instructions: { examine: 'Count reels.' } })
    const sent = withFields(confirmed, draft, [
      'stage_instructions.examine',
      'stage_instructions.research',
    ])
    expect(sent.stage_instructions).toEqual({ examine: 'Count reels.', images: 'Keep the bag.' })
    expect('research' in sent.stage_instructions).toBe(false)
    expect(fieldValue(sent, 'stage_instructions.images')).toBe('Keep the bag.')
    expect(sameField(sent, confirmed, 'stage_instructions.images')).toBe(true)
    expect(confirmed.stage_instructions.research).toBe('Datasheet first.')
  })

  test('copies one provider field and one step, including a step back on Default', () => {
    const confirmed = fields('3', {
      stage_selections: { research: { provider: 'claude', model: 'opus' } },
    })
    const draft = withFields(confirmed, confirmed, [])
    draft.providers.codex = { enabled: true, authentication: 'api_key', default_model: 'typed' }
    draft.stage_selections = { images: { provider: 'codex', model: 'gpt-6.1-sol' } }
    const sent = withFields(confirmed, draft, [
      'providers.codex.enabled',
      'stage_selections.research',
      'stage_selections.images',
    ])
    expect(sent.providers.codex).toEqual({
      ...confirmed.providers.codex,
      enabled: true,
    })
    expect(sent.stage_selections).toEqual({ images: { provider: 'codex', model: 'gpt-6.1-sol' } })
    expect(fieldValue(sent, 'stage_selections.research')).toBeUndefined()
    expect(sameField(sent, draft, 'providers.codex.default_model')).toBe(false)
  })
})

describe('sameField', () => {
  test('a step choice is the same whatever order its keys come in', () => {
    const page = fields('3', {
      stage_selections: { research: { provider: 'claude', model: 'opus', effort: 'high' } },
    })
    const stored = fields('3', {
      stage_selections: { research: { model: 'opus', effort: 'high', provider: 'claude' } },
    })
    const other = fields('3', {
      stage_selections: { research: { model: 'opus', effort: 'low', provider: 'claude' } },
    })

    expect(sameField(page, stored, 'stage_selections.research')).toBe(true)
    expect(sameField(page, other, 'stage_selections.research')).toBe(false)
  })
})
