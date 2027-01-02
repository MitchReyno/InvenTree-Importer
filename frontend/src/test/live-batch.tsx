import { act } from '@testing-library/react'
import { useEffect, useState, type ReactNode } from 'react'
import type { CaptureEditDto, CaptureSnapshotDto } from '@invimport/contracts'
import type { CaptureEditOrUnknown } from '#/capture/types'
import { useEdits } from '#/context'
import { createEdits } from '#/edits/edits'
import type { SavedValue } from '#/edits/saved-value'
import { createEditServer, Refused } from './edit-server'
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
  form: (batch: CaptureSnapshotDto) => ReactNode,
  start: CaptureSnapshotDto = readBatch,
) {
  const server = createEditServer(partA, start)
  const edits = createEdits()
  const sent: CaptureEditDto[] = []
  const answers: Answer[] = []
  let intent: { asked: string; request: CaptureEditDto; key: string } | null = null
  let keys = 0

  let show: (batch: CaptureSnapshotDto) => void = () => {}

  const editOrUnknown: CaptureEditOrUnknown = async (change, revision, _basis, replan) => {
    const first = { expected_revision: revision!, change }
    intent ??= { asked: JSON.stringify(first), request: first, key: String((keys += 1)) }
    if (intent.asked !== JSON.stringify(first)) {
      return false
    }
    for (;;) {
      sent.push(intent.request)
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
        if (error.status !== 412) {
          return false
        }
        const latest = server.read()
        const next = replan!(latest)
        if ('problem' in next) {
          return false
        }
        const request = { expected_revision: latest.revision, change: next.change }
        intent = { asked: JSON.stringify(first), request, key: String((keys += 1)) }
      }
    }
  }

  function Page() {
    const [batch, setBatch] = useState(start)
    show = setBatch
    return (
      <>
        <ReadsBatch batch={batch} />
        {form(batch)}
      </>
    )
  }

  const forgetUnanswered = () => {
    intent = null
  }

  render(<Page />, { edits, commands: { editOrUnknown, forgetUnanswered } })

  const read = () => act(() => show(server.read()))

  return {
    edits,
    server,
    read,
    /** What each save sent, in order. */
    changes: () => sent.map(({ change }) => change),
    /** The next save's answer is lost, with or without its being saved. */
    lose: (answer: Answer = 'lost') => void answers.push(answer),
    /** Another client saves a value, and the page reads it. */
    savedElsewhere<Value>(value: SavedValue<Value>, next: Value) {
      server.other(value as SavedValue<unknown>, next)
      read()
    },
  }
}
