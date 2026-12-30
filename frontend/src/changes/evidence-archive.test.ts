import { describe, expect, test } from 'vitest'
import type { ManualEvidenceArchiveDto } from '@invimport/contracts'
import { archiveOutcome, mebibytes, plannedArchive } from './evidence-archive'
import type { RecordFiles } from './provenance-files'

const planned = (facts: Partial<ManualEvidenceArchiveDto> = {}) =>
  plannedArchive({
    chosen: true,
    held_already: false,
    byte_size: '8808038',
    file_count: '12',
    left_out: [],
    ...facts,
  })

type Archive = NonNullable<RecordFiles['round_archive']>

function outcome(result: Archive['result'], facts: Partial<RecordFiles> = {}, count = '12') {
  return archiveOutcome({
    state: 'ended',
    ended: 'failed',
    total: 3,
    attached: 3,
    unattached: [],
    can_attach: true,
    can_stop: false,
    round_archive: { file_count: count, left_out: [], result },
    ...facts,
  })
}

const AGAIN = 'Try again sends each file that isn’t attached.'
const LOOKS = ' It first looks in InvenTree for any that may be there already.'
const OWED = 'The order’s zip of photos and documents is still to be attached.'
const NOT = 'The order’s zip of photos and documents isn’t attached.'

describe('the zip an approval attaches', () => {
  test('says how much it holds and who can open it', () => {
    expect(planned()).toBe(
      'They go in one zip of 12 photos and documents, 8.4 MiB. Anyone who can open the order in InvenTree can open it.',
    )
    expect(planned({ file_count: '1' })).toContain('one zip of 1 photo or document,')
    expect(planned({ file_count: '0' })).toMatch(/^None of them fits.*so the zip only names them\./)
  })

  test('left out or already there, sends nothing', () => {
    expect(planned({ chosen: false })).toBe('The order gets only its provenance file.')
    expect(planned({ held_already: true })).toMatch(/already attached these files to the order/)
    expect(planned({ held_already: true, chosen: false })).toMatch(/^An earlier round/)
  })

  test('a small file has a size too', () => {
    expect(mebibytes('1')).toBe('0.1 MiB')
    expect(mebibytes('10485760')).toBe('10.0 MiB')
  })
})

describe('what became of a round’s zip', () => {
  test('a round without one says nothing', () => {
    expect(outcome('attached', { round_archive: undefined })).toBeNull()
  })

  test('attached or there already, nothing is left to do', () => {
    expect(outcome('attached')).toEqual({
      line: 'A zip of 12 photos and documents is attached to the order.',
      again: null,
    })
    expect(outcome('attached', {}, '0')!.line).toBe(
      'A zip naming the batch’s photos and documents is attached to the order.',
    )
    expect(outcome('held_already')!.line).toMatch(/^Another round already attached the zip/)
  })

  test('still to be sent or on its way, it is only waited for', () => {
    for (const state of ['waiting', 'queued', 'sending', 'stopping'] as const) {
      for (const result of ['not_sent', 'not_known'] as const) {
        expect(outcome(result, { state, ended: null })).toEqual({ line: OWED, again: null })
      }
    }
    expect(outcome('refused', { state: 'sending', ended: null })!.line).toContain('refused it')
  })

  test('not attached, it says why and what sends it again', () => {
    expect(outcome('refused')).toEqual({
      line: `${NOT} InvenTree refused it, though it may have kept it.`,
      again: AGAIN + LOOKS,
    })
    expect(outcome('not_sent')).toEqual({
      line: `${NOT} Not sent before the last attempt ended.`,
      again: AGAIN,
    })
    expect(outcome('record_deleted', { can_attach: false })).toEqual({
      line: `${NOT} The record was deleted in InvenTree, so it gets no file.`,
      again: null,
    })
  })

  test('why sending ended is said once, on the first line with a file left', () => {
    const stopped = { ended: 'stopped' } as const
    expect(outcome('not_sent', stopped)!.line).toBe(`${NOT} Sending was stopped.`)
    const unattached: RecordFiles['unattached'] = [
      { model: 'stockitem', pk: '7101', reason: 'not_sent' },
    ]
    expect(outcome('not_sent', { ...stopped, unattached })).toEqual({
      line: `${NOT} Not sent.`,
      again: null,
    })
  })
})
