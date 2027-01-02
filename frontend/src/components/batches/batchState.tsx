import type { InboxWorkflowDto, RoundNeedDto } from '@invimport/contracts'
import type { CaptureList } from '@invimport/contracts/api'
import type { ReactNode } from 'react'
import styled from 'styled-components'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'
import { Pill } from '#/components/ui'

/**
 * A batch as the Batches list reads it. Its saved workflow counts are absent until they are read,
 * and null when its saved records can't be.
 */
export type InboxBatch = CaptureList['batches'][number] & { workflow?: InboxWorkflowDto | null }

/** What rounds that stopped need. One nobody has queued yet is said after the batch's questions. */
const STOPPED: Partial<Record<RoundNeedDto, ReactNode>> = {
  recover: <Pill status="failed">Needs recovery</Pill>,
  check: <Pill status="failed">Needs recovery</Pill>,
  not_made: <Pill status="warning">Some changes weren’t made</Pill>,
}
const SETTLED = new Set(['settled_complete', 'settled_incomplete'])

/** Every lot approved, the last round complete, and no round that needs anybody. */
// TODO(#2022): an earlier round that was resumed is being worked on, and this still says complete.
function addedComplete(workflow: InboxWorkflowDto) {
  const { approved, lots, latest_round: round, round_need: need } = workflow
  return approved >= lots && round?.state === 'settled_complete' && !need
}

/** A batch's one-word state, from its saved workflow counts and its import rounds. */
export function BatchState({ workflow }: Pick<InboxBatch, 'workflow'>) {
  if (workflow === null) {
    return <Pill status="failed">Can’t be read</Pill>
  }
  if (!workflow) {
    return null
  }
  const need = workflow.round_need
  const stopped = need && STOPPED[need]
  if (stopped) {
    // Before Processing: the row's stage line still says what the agents are doing.
    return stopped
  }
  // The batch-level Examine can run or ask before any lot exists, so work outranks Draft.
  if (workflow.active_jobs > 0) {
    // `active_jobs` counts queued jobs too, so this does not claim an agent has started.
    return <Pill status="processing">Processing</Pill>
  }
  const round = workflow.latest_round
  const added = workflow.lots > 0 && workflow.approved >= workflow.lots
  // A question may be left when its lot is approved, so it never hides how its rounds went.
  if (workflow.open_questions > 0 && !added) {
    return <Pill status="needs-answer">{workflow.open_questions} need you</Pill>
  }
  if (workflow.lots === 0) {
    return <Pill status="draft">Draft</Pill>
  }
  if (need === 'queue') {
    return <Pill status="needs-answer">Waiting to be queued</Pill>
  }
  if (round && !SETTLED.has(round.state)) {
    return <Pill status="processing">Working in InvenTree</Pill>
  }
  if (added) {
    return addedComplete(workflow) ? (
      <Pill status="complete">Complete</Pill>
    ) : (
      <Pill tone="acc" glyph="◐">
        Approved
      </Pill>
    )
  }
  if (workflow.approved > 0) {
    return (
      <Pill tone="acc" glyph="◐">
        Partly complete
      </Pill>
    )
  }
  if (workflow.ready > 0) {
    return <Pill status="ready">{workflow.ready} ready</Pill>
  }
  return <Pill tone="neutral">In review</Pill>
}

const LATER_STEPS = [
  ['research', 'Research'],
  ['images', 'Images'],
] as const

/** What the batch's agents are doing now: "Sorting into lots · 5 found so far", "Research · 3 of 5". */
export function stageLine(workflow: InboxWorkflowDto) {
  const steps = workflow.steps
  if (!steps) {
    return null
  }
  if (steps.examine.running > 0) {
    return workflow.lots > 0
      ? `Sorting into lots · ${workflow.lots} found so far`
      : 'Sorting into lots'
  }
  const running = LATER_STEPS.find(([step]) => steps[step].running > 0)
  if (!running) {
    return null
  }
  const counts = steps[running[0]]

  return `${running[1]} · ${counts.ready} of ${counts.jobs}`
}

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** The batch's evidence by kind: "4 photos · 1 document". */
export function evidenceLine(workflow: InboxWorkflowDto) {
  const evidence = workflow.evidence
  if (!evidence) {
    return null
  }
  const parts = [
    evidence.photos ? counted(evidence.photos, 'photo', 'photos') : '',
    evidence.documents ? counted(evidence.documents, 'document', 'documents') : '',
    evidence.other ? counted(evidence.other, 'other file', 'other files') : '',
  ].filter(Boolean)

  return parts.length ? parts.join(' · ') : null
}

/** How much of the batch is approved, as a thin bar; it turns green only once added complete. */
export function AddedBar({ workflow }: Pick<InboxBatch, 'workflow'>) {
  if (!workflow || workflow.lots === 0) {
    return null
  }
  const share = Math.min(1, workflow.approved / workflow.lots)
  return (
    <Bar aria-hidden="true" data-complete={addedComplete(workflow)}>
      <span style={{ width: `${Math.round(share * 100)}%` }} />
    </Bar>
  )
}

/** The counts that matter, with the numbers in bold. */
export function BatchCounts({ workflow }: { workflow: InboxWorkflowDto }) {
  const parts: [number, string][] = [
    [workflow.lots, workflow.lots === 1 ? 'lot proposed' : 'lots proposed'],
    [workflow.ready, 'ready'],
    [workflow.open_questions, workflow.open_questions === 1 ? 'question' : 'questions'],
    [workflow.blocked, 'blocked'],
    [
      workflow.possible_duplicates,
      workflow.possible_duplicates === 1 ? 'possible duplicate' : 'possible duplicates',
    ],
  ]
  return (
    <Counts aria-label="Batch counts">
      {parts
        .filter(([value], index) => index === 0 || value > 0)
        .map(([value, word]) => (
          <span key={word}>
            <b>{value}</b> {word}
          </span>
        ))}
    </Counts>
  )
}

const Bar = styled.span`
  display: block;
  width: 120px;
  height: 6px;
  overflow: hidden;
  border-radius: ${radius.pill};
  background: ${color.surface2};
  span {
    display: block;
    height: 100%;
    background: ${color.accent};
  }
  &[data-complete='true'] span {
    background: ${color.ok};
  }
`

const Counts = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[2]} ${space[6]};
  font-size: ${typeVar.small.size};
`
