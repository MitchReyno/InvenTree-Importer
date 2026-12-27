/** A batch of two agent lots, and the row its database gives for the first one's latest facts. */
import type { CaptureSnapshotDto, ExamineFactsV1Dto } from '@invimport/contracts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  examineFacts,
  nextCapture,
  testId,
} from '@invimport/contracts/testing'
import type { Route } from '@invimport/test-kit/fake-pool'
import { sealed } from '#/processing/model.ts'

export const LOT = testId('a', 110)
export const SIBLING = testId('a', 111)
export const FACTS = testId('b', 1)

/** The batch, its first lot with this quantity of its own and the other with seven. */
export const lotCapture = (
  quantity: { mode: 'inherit' | 'unset' } | { mode: 'set'; value: string },
  stock?: CaptureSnapshotDto['stock'],
) =>
  nextCapture(captureSnapshot(), { events: 2, batch: 2 }, (read) => ({
    ...read,
    ...(stock ? { stock } : {}),
    lots: [
      captureLot({ id: LOT, origin: 'agent', quantity }),
      captureLot({ id: SIBLING, origin: 'agent', quantity: { mode: 'set', value: '7' } }),
    ],
    notes: [
      ...read.notes,
      captureNote({ id: testId('a', 412), subject_id: LOT }),
      captureNote({ id: testId('a', 413), subject_id: SIBLING }),
    ],
  }))

/** Examine's facts about the first lot, ten of it unless given otherwise. */
export function lotFacts(facts: Partial<ExamineFactsV1Dto> = {}) {
  const base = examineFacts(facts)
  return {
    ...base,
    subject_id: LOT,
    relies_on: {
      ...base.relies_on,
      sources: base.relies_on.sources.map((source) =>
        source.kind === 'observation_set' ? { ...source, lot_id: LOT } : source,
      ),
    },
  }
}

/** `selectLatestLotFacts`: that record for the first lot, when it is asked for. */
export function factsRoute(facts = lotFacts()): Route {
  const { bytes, digest } = sealed(facts)
  const row = { id: FACTS, message_id: testId('b', 4), value_bytes: bytes, value_digest: digest }
  return {
    match: 'DISTINCT ON (v.subject_id)',
    reply: ([, lots]) => ((lots as string[]).includes(LOT) ? [row] : []),
  }
}
