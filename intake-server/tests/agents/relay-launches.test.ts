import { test } from 'node:test'
import assert from 'node:assert/strict'
import { relayLaunches } from '#test/support/relay-launches.ts'
import { describe } from 'node:test'

describe('relay-launches', () => {
  const RUN = '0f8fad5b-d9cb-469f-a165-70867728950e'
  const OTHER = '7c9e6679-7425-40de-944b-e07fc1f90ae7'

  function record(fields: Record<string, unknown>) {
    return JSON.stringify({ event: 'guest_launch', ...fields }) + '\n'
  }

  test("a tool turn's container records are not launches, and a record still being written is skipped", () => {
    const log =
      'guest says hello\n' +
      record({ run_id: RUN, lane_port: 50001, role: 'dispatch' }) +
      record({ run_id: RUN, role: 'egress', name: `bench-tool-${RUN}-egress` }) +
      record({ run_id: RUN, role: 'worker', name: `bench-tool-${RUN}` }) +
      record({ run_id: RUN, role: 'supervisor', name: `bench-tool-${RUN}-peer` }) +
      record({ run_id: OTHER, lane_port: 50002, role: 'dispatch' }) +
      record({ run_id: OTHER, role: 'egress' }).slice(0, 30)
    assert.deepEqual(relayLaunches(log), [
      { runId: RUN, lanePort: 50001 },
      { runId: OTHER, lanePort: 50002 },
    ])
  })

  test("the keeper's plain supervisor record is not a launch; the relay's dispatch is", () => {
    const log =
      record({ run_id: RUN, lane_port: 50001, role: 'dispatch' }) +
      record({ run_id: RUN, role: 'supervisor', name: `bench-turn-${RUN}` })
    assert.deepEqual(relayLaunches(log), [{ runId: RUN, lanePort: 50001 }])
  })
})
