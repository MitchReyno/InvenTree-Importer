import { describe, expect, it } from 'vitest'
import type { SupportedEffectResultDto } from '@invimport/contracts'
import {
  BARCODE_KEY,
  LOT,
  NOT_MADE,
  PARAMETER_KEY,
  PART_KEY,
  RULED_OUT,
  catalogueRun,
  categoryDeleted,
  kept,
  madeBefore,
  refusal,
} from '#/components/changes/fixtures/catalogue-round'
import { partRun } from '#/components/changes/fixtures/existing-part-round'
import { neverSentLead, sentAgain, wayOn } from './way-on'

type Results = Parameters<typeof catalogueRun>[0]
type Later = Pick<SupportedEffectResultDto, 'may_prepare_again' | 'prepared_again'>

const again: Later = { may_prepare_again: true }
const taken: Later = { ...again, prepared_again: { round_number: '3', run_id: null } }

function wayFor(key: string, results: Results, later: Later = {}, roundOver = true) {
  const effects = catalogueRun(results).supported_effects!
  const effect = effects.find((item) => item.operation_key === key)!
  return wayOn({ ...effect, ...later }, effects, roundOver)
}

describe('the one way on for a step a round never made', () => {
  it('is the later round that took it up, before any other', () => {
    expect(wayFor(LOT, { ...madeBefore(LOT), [LOT]: refusal() }, taken)).toEqual({
      text: 'Prepared again in round 3.',
      round: { round_number: '3', run_id: null },
    })
  })

  it('is what stopped it, where a lot that needs it can be prepared again', () => {
    const refused = { ...madeBefore(LOT), [LOT]: refusal('purchase_price_currency') }
    expect(wayFor(LOT, refused, again)).toEqual({
      text: 'Correct it in Review, then prepare again.',
      place: 'Review',
    })
    expect(wayFor(LOT, { ...madeBefore(LOT), [LOT]: NOT_MADE }, again)?.text).toMatch(
      /^Prepare the lot again/,
    )
  })

  it('goes with what it needs, or looks at that when it was kept as found', () => {
    const together = 'Preparing again sends this too, once what it needs can be made.'
    const partRefused = { ...madeBefore(PART_KEY), [PART_KEY]: refusal('name') }
    for (const key of [LOT, PARAMETER_KEY, BARCODE_KEY]) {
      expect(wayFor(key, partRefused, again)?.text, key).toBe(together)
      expect(wayFor(key, categoryDeleted(), again)?.text, key).toBe(together)
    }
    // The Part names the deleted category, so another can be chosen for it.
    expect(wayFor(PART_KEY, categoryDeleted(), again)?.text).toMatch(/^Choose another in Review/)

    const partKept = { ...madeBefore(PART_KEY), [PART_KEY]: kept('640') }
    expect(wayFor(LOT, partKept, again)).toEqual({
      text: 'Check the record it needs in Review, then prepare again.',
      place: 'Review',
    })
  })

  it('is the other datasheet’s going, for the pages left alone for it and the document beside them', () => {
    const { supported_effects: effects = [] } = partRun(
      { pages: { conflict: 'datasheet_present' }, book: { not_sent_because: 'not_made' } },
      { files: true },
    )
    const files = effects.filter((effect) => effect.kind === 'manufacturer_datasheet')
    expect(files).toHaveLength(2)
    for (const file of files) {
      expect(wayOn({ ...file, ...again }, effects, true)?.text).toBe(
        'Preparing again sends this only once the other datasheet is gone from InvenTree.',
      )
    }
  })

  it('is InvenTree for a value whose lots are done, once its round is over', () => {
    const refused = { ...madeBefore(PARAMETER_KEY), [PARAMETER_KEY]: refusal('data') }
    expect(wayFor(PARAMETER_KEY, refused)?.text).toBe('Add it to the Part in InvenTree instead.')
    // The round may still free the lot.
    expect(wayFor(PARAMETER_KEY, refused, {}, false)).toBeNull()
  })

  it('is nothing where InvenTree has no record to put it on, or it is a record of its own', () => {
    const partRefused = { ...madeBefore(PART_KEY), [PART_KEY]: refusal('name') }
    expect(wayFor(PARAMETER_KEY, partRefused)).toBeNull()
    expect(wayFor(PART_KEY, partRefused)).toBeNull()
    expect(wayFor(BARCODE_KEY, { ...madeBefore(LOT), [LOT]: RULED_OUT })).toBeNull()
  })

  it('is nothing for a step that was made, kept, or can still be sent', () => {
    expect(wayFor(PART_KEY, madeBefore(LOT))).toBeNull()
    expect(wayFor(PARAMETER_KEY, madeBefore(PARAMETER_KEY))).toBeNull()
    expect(wayFor(PART_KEY, { ...madeBefore(PART_KEY), [PART_KEY]: kept('640') })).toBeNull()
  })
})

describe('what a stopped step’s own words end with', () => {
  const effect = catalogueRun({}).supported_effects![0]

  it('says nothing comes only once the round is over and no lot can send it', () => {
    expect(sentAgain(effect, true)).toBe(' It isn’t sent again.')
    expect(sentAgain(effect, false)).toBe(' This round doesn’t send it again.')
    expect(neverSentLead(effect, true)).toBe('Not sent, and never will be')
    expect(neverSentLead(effect, false)).toBe('Not sent by this round')
  })

  it('leaves it out beside a later round', () => {
    for (const later of [again, taken]) {
      expect(sentAgain({ ...effect, ...later }, true)).toBe('')
      expect(neverSentLead({ ...effect, ...later }, true)).toBe('Not sent by this round')
    }
  })
})
