import type { GivenAnswer } from '#/execution/effects/create-answers.ts'
import { onceWaited } from './create-answers.ts'
import { effectsRun } from './effects-run.ts'
import type { FakeExecutor } from './fake-executor.ts'
import type { Call, Fields, Instead } from './fake-inventory.ts'
import {
  BOOK,
  datasheetPlan,
  HELD_MAKER_PART,
  placedKeys,
  type DatasheetOn,
} from './manufacturer-datasheets.ts'

const NONE = { status: 200, body: { count: 0, next: null, previous: null, results: [] } }
export const asks = ([method, asked]: Call, kind: string) =>
  method === 'matchList' && (asked as { kind: string }).kind === kind

/** A run whose manufacturer part gets a datasheet, and whose replies a test may change as it goes. */
export async function startDatasheets(
  on: DatasheetOn = 'held',
  version = BOOK,
  state?: FakeExecutor,
) {
  const { plan } = datasheetPlan(on, version)
  let instead: Instead = () => undefined
  const run = await effectsRun(plan, (call) => instead(call), state)
  const { records, calls } = run.inventory
  // `supplier_part.json`'s manufacturer part, cut to what the run reads.
  records.set(`other:${HELD_MAKER_PART}`, { pk: HELD_MAKER_PART, part: '144', MPN: 'MPN-1' })
  const [datasheet, book] = placedKeys(on, version)
  return {
    ...run,
    datasheet: () => run.state(datasheet!),
    book: () => run.state(book!),
    uploads: () => calls.filter(([method]) => method === 'sendManufacturerDatasheet'),
    look: async () => run.apply([await run.recover(datasheet!, 'verify_effect')]),
    /** Resumes the book, once the run offers it. */
    resume: async () => run.apply([await run.recover(book!, 'resume_effect')]),
    /** Gives the operator's answer for `key`, the datasheet's unless named. */
    say: (answer: GivenAnswer, key = datasheet!) =>
      onceWaited(async () => run.apply([await run.recover(key, answer)])),
    /** The files on manufacturer parts, in the order they were added. */
    files: () => [...records.values()].filter((row) => row.model_type === 'manufacturerpart'),
    answer(next: Instead) {
      instead = next
    },
  }
}
/** The existing Part as one that can take its first manufacturer part. */
export const partWithNone: Instead = (call) => {
  if (asks(call, 'list_manufacturer_parts')) {
    return NONE
  }
  const [method, asked] = call
  return method === 'read' && (asked as Fields).pk === '144'
    ? { status: 200, body: { pk: 144, name: 'NE555P', locked: false, purchaseable: true } }
    : undefined
}
/** A file someone else put on the held manufacturer part. */
export const otherFile = (comment: string, pk = '900'): Fields => ({
  pk,
  model_type: 'manufacturerpart',
  model_id: HELD_MAKER_PART,
  comment,
  filename: 'other.pdf',
  attachment: '/media/attachments/manufacturerpart/88/other.pdf',
})
