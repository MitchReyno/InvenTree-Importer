import { describe, expect, it } from 'vitest'
import { SessionContinuation, type SessionContinuationDto } from '@invimport/contracts'
import { checkedPart } from '@invimport/contracts/testing'
import {
  continuationEnded,
  continuationNeedsSaying,
  continuationNote,
  deliveryNote,
} from './continuation'

const VIA = {
  job_id: '30000000-0000-4000-8000-000000000003',
  lot_id: '20000000-0000-4000-8000-000000000002',
}

const to = (
  action: SessionContinuationDto['action'],
  rest: Partial<SessionContinuationDto> = {},
): SessionContinuationDto => {
  return checkedPart('SessionContinuation', SessionContinuation, { action, needs: [], ...rest })
}

describe('continuationNeedsSaying', () => {
  it('leaves a session that is working, or waiting for a message, to itself', () => {
    expect(continuationNeedsSaying(undefined, 'interrupted')).toBe(false)
    expect(continuationNeedsSaying(to('running'), 'running')).toBe(false)
    expect(continuationNeedsSaying(to('message'), 'waiting_input')).toBe(false)
    expect(continuationNeedsSaying(to('queued'), 'queued')).toBe(false)
  })

  it('speaks up when something is in the way, or it has stopped', () => {
    for (const continuation of [
      to('message', { needs: ['resume_agents'] }),
      to('message', { waits_for: ['match'] }),
      to('message', { lot: { standing: 'held', via: VIA } }),
      to('fresh', { stopped: 'failed' }),
      to('replaced'),
      to('history'),
      to('none'),
    ]) {
      expect(continuationNeedsSaying(continuation, 'finished')).toBe(true)
    }
    expect(continuationNeedsSaying(to('message'), 'interrupted')).toBe(true)
  })
})

describe('continuationNote', () => {
  it('names the lot to message instead, when the page knows it', () => {
    const held = to('message', { lot: { standing: 'held', via: VIA } })

    const label = (lotId: string) => (lotId === VIA.lot_id ? 'Packet B' : undefined)

    expect(continuationNote(held, label)).toContain('from Packet B, a lot still in this session')
    expect(continuationNote(held)).toContain('from a lot still in this session')
  })
})

describe('continuationEnded', () => {
  it('is only for a session kept as history', () => {
    expect([to('replaced'), to('history')].map(continuationEnded)).toEqual([true, true])
    expect([to('fresh'), to('message'), undefined].map(continuationEnded)).toEqual([
      false,
      false,
      false,
    ])
  })
})

describe('deliveryNote', () => {
  const note = (continuation: SessionContinuationDto | undefined) =>
    deliveryNote(continuation, 'Examine')

  it.each([
    ['an older server', undefined, 'Examine hasn’t read it yet'],
    ['a running session', to('running'), 'waiting for Examine to read it'],
    ['an idle one', to('message'), 'Examine will read it when it resumes'],
    [
      'a stopped one',
      to('fresh', { stopped: 'failed' }),
      'Examine reads it once a fresh session starts',
    ],
    ['a replaced one', to('replaced'), 'Examine reads it in the lot’s next session'],
    [
      'a lot that left',
      to('message', { lot: { standing: 'departed', via: VIA } }),
      'Examine doesn’t read it while this lot is out of the session',
    ],
    [
      'a stopped one signed out',
      to('fresh', { needs: ['sign_in'], stopped: 'waiting_for_login' }),
      'Examine reads it once you sign the agent in again, then start a fresh session',
    ],
  ])('for %s says when it is read', (_name, continuation, expected) => {
    expect(note(continuation)).toBe(expected)
  })

  it('names every step and gate still in front of it', () => {
    expect(note(to('message', { needs: ['resume_agents'], waits_for: ['identity'] }))).toBe(
      "Examine reads it once you resume the batch's agents and the lot's identity is current again",
    )
  })

  it('waits for Match on a held lot, whatever its session waits for', () => {
    expect(
      note(to('queued', { waits_for: ['identity'], lot: { standing: 'held', via: VIA } })),
    ).toBe('Examine reads it once Match clears this lot')
  })

  it('says why a fresh session can’t start yet', () => {
    expect(note(to('fresh', { stopped: 'failed', fresh_refusal: 'match_waiting' }))).toMatch(
      /^Examine reads it in a fresh session, which can’t start yet: ./,
    )
  })
})
