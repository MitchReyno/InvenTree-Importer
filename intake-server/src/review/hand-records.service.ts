import type { PoolClient } from 'pg'
import type { ManualRunDto, StepRecordDto } from '@invimport/contracts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { handFacts, type HandFacts } from './hand-answers.ts'
import { selectLatestHandRecords } from './hand-records.repository.ts'
import type { PreparedAgain } from './round-outcomes.service.ts'

/** What was, or can be, said by hand of each step of a round that no round can send. */
export async function handRecords(
  client: PoolClient,
  run: { runId: string; state: ManualRunDto['state']; stuck: readonly SupportedState[] },
  records: ReadonlyMap<string, { goes_on: StepRecordDto }>,
  { steps, chosenSince, isOpen }: Pick<PreparedAgain, 'steps' | 'chosenSince' | 'isOpen'>,
): Promise<Map<string, HandFacts>> {
  if (!run.stuck.length) {
    return new Map()
  }
  const keys = run.stuck.map((state) => state.operationKey)
  const { rows } = await selectLatestHandRecords(client, run.runId, keys)
  const latest = new Map(rows.map((row) => [row.change_key, row]))
  return new Map(
    run.stuck.map((state) => {
      const { operationKey: key } = state
      const way = steps.get(key)
      const step = {
        ...{ state, way, goesOn: records.get(key)?.goes_on },
        isAwaited: Boolean(way?.wanted_by?.some(isOpen)),
      }
      return [key, handFacts(step, run.state, latest.get(key), (at) => chosenSince(key, at))]
    }),
  )
}
