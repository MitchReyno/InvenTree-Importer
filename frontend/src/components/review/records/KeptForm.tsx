import type { ReactNode, RefObject } from 'react'
import styled from 'styled-components'
import { useFocusOnLeaving } from '#/navigation/focus-after'
import { KeptNotice } from './KeptNotice'
import { useKeptForm } from './useKeptForm'

type Parts = {
  /** Given to the form, which can save nothing once the batch has nothing for it to edit. */
  disabled: boolean
  reportFor: (source: string) => (dirty: boolean) => void
}

type Props<View> = {
  /** What the form is drawn with; null while the batch has nothing for it to edit. */
  view: View | null
  /** What changed when `view` is null, as a sentence. */
  why: string
  disabled: boolean
  report: (dirty: boolean) => void
  /** The record itself is gone, and its own notice says so. */
  dropped: boolean
  /** Takes the focus when the form goes with it. */
  recordTitle: RefObject<HTMLElement | null>
  children: (view: View, parts: Parts) => ReactNode
}

/** A form of a record, which stays while it has unsaved work: see `useKeptForm`. */
export function KeptForm<View extends object>({
  view,
  why,
  disabled,
  report,
  dropped,
  recordTitle,
  children,
}: Props<View>) {
  const { shown, closed, discard, reportFor } = useKeptForm(view, report)
  const { ref } = useFocusOnLeaving(recordTitle)
  if (!shown) {
    return null
  }
  return (
    <Whole ref={ref}>
      {closed && !dropped && <KeptNotice why={why} onDiscard={discard} />}
      {children(shown, { disabled: disabled || closed, reportFor })}
    </Whole>
  )
}

/** Only tells where the focus is, so the form is laid out as part of its record. */
const Whole = styled.div`
  display: contents;
`
