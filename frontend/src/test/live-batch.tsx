import { act } from '@testing-library/react'
import { useEffect, useState, type ReactNode, type Dispatch, type SetStateAction } from 'react'
import type { CaptureEditDto, CaptureSnapshotDto } from '@invimport/contracts'
import type { CaptureEditOrUnknown } from '#/capture/types'
import type { RecordSave } from '#/components/review/records/draft'
import { SavingContext, useEdits } from '#/context'
import { createEdits } from '#/edits/edits'
import type { SavedValue } from '#/edits/saved-value'
import { createEditServer, Refused, withRead } from './edit-server'
import { inventreeReads } from './inventree-picks'
import { partA, readBatch } from './records-stage'
import { render } from './render'

/** Gives the page's edits each batch the page reads, as `Batch` does. */
export function ReadsBatch({ batch }: { batch: CaptureSnapshotDto }) {
  const edits = useEdits()
  useEffect(() => edits.read(batch), [edits, batch])
  return null
}

type Answer = 'lost' | 'lost unsaved'

/**
 * Draws a form of `partA` over a batch that its saves and another client change. Saves end as
 * `commit` in `Batch` ends them: with the batch, false when nothing was saved, or null.
 */
export function drawLive(
  form: (batch: CaptureSnapshotDto, save: RecordSave) => ReactNode,
  start: CaptureSnapshotDto = readBatch,
  inventree: Omit<Parameters<typeof inventreeReads>[0], 'batch'> = {},
) {
  const server = createEditServer(partA, start)
  const edits = createEdits()
  const sent: CaptureEditDto[] = []
  const answers: Answer[] = []
  let intent: { asked: string; request: CaptureEditDto; key: string } | null = null
  let keys = 0
  let held: Promise<void> | undefined

  let show: Dispatch<SetStateAction<CaptureSnapshotDto>> = () => {}

  const editOrUnknown: CaptureEditOrUnknown = async (change, revision, _basis, replan) => {
    const first = { expected_revision: revision!, change }
    intent ??= { asked: JSON.stringify(first), request: first, key: String((keys += 1)) }
    if (intent.asked !== JSON.stringify(first)) {
      return false
    }
    let rebased = 0
    for (;;) {
      sent.push(intent.request)
      await held
      const answer = answers.shift()
      try {
        const reply = answer === 'lost unsaved' ? null : server.edit(intent.request, intent.key)
        if (answer) {
          return null
        }
        intent = null
        show(reply!)
        return reply!
      } catch (error) {
        intent = null
        if (!(error instanceof Refused)) {
          throw error
        }
        // `commit` in `Batch` plans again only for a batch that moved on (`classifyFailure`,
        // operator/command-failure.ts), and at most three times.
        if (!replan || error.status !== 412 || (rebased += 1) > 3) {
          return false
        }
        const latest = server.read()
        const next = replan(latest)
        if ('problem' in next) {
          return false
        }
        const request = { expected_revision: latest.revision, change: next.change }
        intent = { asked: JSON.stringify(first), request, key: String((keys += 1)) }
      }
    }
  }

  let drawn = start

  /** The record's save, for a button that still sends its own (`RecordsStage`). */
  const save: RecordSave = async (change, basis, after, replan) =>
    (await editOrUnknown(change, after ?? drawn.revision, basis, replan)) as Awaited<
      ReturnType<RecordSave>
    >

  function Page() {
    const [batch, setBatch] = useState(start)
    const [saving, setSaving] = useState(false)
    show = setBatch
    drawn = batch
    return (
      <SavingContext.Provider value={{ saving, setSaving }}>
        <ReadsBatch batch={batch} />
        {form(batch, save)}
      </SavingContext.Provider>
    )
  }

  const forgetUnanswered = () => {
    intent = null
  }

  const { clients, observe } = inventreeReads({ batch: start, ...inventree }, (observation) => {
    server.observe(observation)
    // The page adds the record alone, and sees nothing else that changed.
    show((now) => withRead(now, observation))
  })

  render(<Page />, {
    edits,
    clients,
    commands: { editOrUnknown, forgetUnanswered, observe },
  })

  const read = () => act(() => show(server.read()))

  return {
    edits,
    server,
    read,
    observe,
    /** What each save sent, in order. */
    changes: () => sent.map(({ change }) => change),
    /** Keeps each save on its way until `until` ends. */
    hold: (until: Promise<void>) => {
      held = until
    },
    /** The next save's answer is lost, with or without its being saved. */
    lose: (answer: Answer = 'lost') => void answers.push(answer),
    /** Another client saves a value, and the page reads it. */
    savedElsewhere<Value>(value: SavedValue<Value>, next: Value) {
      server.other(value as SavedValue<unknown>, next)
      read()
    },
  }
}
