import { checked } from '@invimport/contracts/testing'
import type { HeaderWorkDto, MatchWorkDto } from '@invimport/contracts'

export type ImportRun = Extract<HeaderWorkDto['work'][number], { kind: 'import' }>
type RunSegments = {
  dispatch: ImportRun['steps'][number]['state']
  inventory: 'none' | 'confirmed' | 'mixed' | 'unknown'
}

/**
 * How far an import run in each state has got. The state and its dispatch agree as
 * `reportedRunState` (`intake-server/src/review/run-state.ts`) has them; its certainty follows the
 * run journal's state (`snapshot`, `intake-server/src/execution/authority.service.ts`): complete
 * only when every effect is confirmed. A running run can have any other certainty.
 */
const RUN_SEGMENTS: Record<ImportRun['state'], RunSegments> = {
  queued: { dispatch: 'queued', inventory: 'none' },
  running: { dispatch: 'running', inventory: 'none' },
  stopping: { dispatch: 'running', inventory: 'none' },
  recovery_required: { dispatch: 'interrupted', inventory: 'unknown' },
  // Some of its lots were added and the rest weren't, so a later round can import those.
  settled_incomplete: { dispatch: 'finished', inventory: 'mixed' },
  settled_complete: { dispatch: 'finished', inventory: 'confirmed' },
}

/**
 * An import run's header row as `importHeaderWork` (`intake-server/src/header/imports.service.ts`)
 * builds it: always the approval, dispatch and inventory segments, the approval always confirmed and
 * the inventory never while the round needs somebody.
 */
export function importRun(
  run: Pick<ImportRun, 'id' | 'batch_id' | 'state' | 'round_need'>,
  running: Partial<RunSegments> = {},
): ImportRun {
  const { dispatch, inventory } = { ...RUN_SEGMENTS[run.state], ...running }
  const isShort = run.round_need && inventory === 'confirmed'
  return {
    kind: 'import',
    id: run.id,
    batch_id: run.batch_id,
    stage: 'inventory',
    state: run.state,
    ...(run.round_need ? { round_need: run.round_need } : {}),
    steps: [
      { name: 'approval', state: 'confirmed' },
      { name: 'dispatch', state: dispatch },
      { name: 'inventory', state: isShort ? 'mixed' : inventory },
    ],
    steps_complete: false,
  }
}

/** A settled batch's Match work: no lot asks, searches or is held. */
export const settledMatchWork: MatchWorkDto = {
  examine: { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 },
  research: { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 },
  open_questions: 0,
  held: { research: { choice: 0, other: 0 }, images: { choice: 0, other: 0 } },
}

/** A header work read, once the contract the client validates it against accepts it. */
export function headerRead(read: HeaderWorkDto): HeaderWorkDto {
  return checked('HeaderWork', read)
}
