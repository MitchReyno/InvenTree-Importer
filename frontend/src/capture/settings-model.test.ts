import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { describe, expect, it } from 'vitest'
import { classifyFailure, failureMessage } from '#/operator/command-failure'
import { settingsChange, settingsValues, unsavableSettings } from './settings-model'

const batch = {
  ...EMPTY_CAPTURE,
  id: '10000000-0000-4000-8000-000000000001',
  source_id: '20000000-0000-4000-8000-000000000002',
  actor_id: '30000000-0000-4000-8000-000000000003',
  target_context_id: '40000000-0000-4000-8000-000000000004',
  title: 'Two packets',
  revision: '1',
  updated_at: '2026-11-03T00:00:00Z',
  archived: false,
  defaults: { quantity: { mode: 'unknown' }, location: { mode: 'clear' } },
  lots: [],
  parts: [],
  notes: [],
  observations: [],
  cursor: { stream_id: '50000000-0000-4000-8000-000000000005', sequence: '0' },
} as unknown as CaptureSnapshotDto

describe('batch settings that cannot be saved', () => {
  it('say why when the contract refuses a value no field explains', () => {
    const values = { ...settingsValues(batch), batchNote: 'x'.repeat(9000) }
    expect(settingsChange(values, batch)).toBeNull()
    expect(unsavableSettings(values, batch)).toMatch(/can’t be saved as entered/)
    expect(unsavableSettings(settingsValues(batch), batch)).toBeNull()
  })

  it('leave a stock defaults problem to the stock defaults', () => {
    const values = settingsValues(batch)
    values.stock.tags = 'NSN 12'
    expect(settingsChange(values, batch)).toBeNull()
    expect(unsavableSettings(values, batch)).toBeNull()
  })
})

describe('stock refusals from the server', () => {
  it.each([
    ['nsn_invalid', /13 digits/],
    ['packaging_too_long', /50 characters/],
    ['price_too_precise', /six decimal places/],
    ['price_currency_required', /needs a currency/],
    ['tags_too_many', /at most 32/],
  ])('%s is shown with its reason', (code, reason) => {
    const failure = classifyFailure(new IntakeRequestError(409, code))
    expect(failureMessage(failure)).toMatch(reason)
  })
})
