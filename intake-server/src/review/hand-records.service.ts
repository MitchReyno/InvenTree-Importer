import type { PoolClient } from 'pg'
import type { ManualRunDto, StepRecordDto } from '@invimport/contracts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { handFacts, type HandFacts } from './hand-answers.ts'
import { selectLatestHandRecords } from './hand-records.repository.ts'
import type { PreparedAgain } from './round-outcomes.service.ts'

/** What was, or can be, said by hand of each step of a round that no round can send. */
export async function handRecords(
  client: PoolClient,
  run: { runId: string; state: ManualRunDto['state']; states: readonly SupportedState[] },
  records: ReadonlyMap<string, { goes_on: StepRecordDto }>,
  { steps, chosenSince }: Pick<PreparedAgain, 'steps' | 'chosenSince'>,
): Promise<Map<string, HandFacts>> {
  if (!records.size) {
    return new Map()
  }
  const { rows } = await selectLatestHandRecords(client, run.runId, [...records.keys()])
  const latest = new Map(rows.map((row) => [row.change_key, row]))
  return new Map(
    run.states.flatMap((state) => {
      const { operationKey: key } = state
      const record = records.get(key)
      if (!record) {
        return []
      }
      const step = { state, goesOn: record.goes_on, way: steps.get(key) }
      return [
        [key, handFacts(step, run.state, latest.get(key), (at) => chosenSince(key, at))] as const,
      ]
    }),
  )
}
