import { useContext, type ReactNode, type RefObject } from 'react'
import styled from 'styled-components'
import { ClosedFormContext, useEdits, useRecordReload } from '#/context'
import { useFocusOnLeaving } from '#/navigation/focus-after'
import { KeptNotice } from './KeptNotice'
import { useKeptForm } from './useKeptForm'

/** Drawn without a page to load from, nothing can show how a save ended. */
const noReload = async () => false

type Parts = {
  /** Given to the form, which can save nothing once the batch has nothing for it to edit. */
  disabled: boolean
  /** The batch has nothing for it to edit, however long the page is open. */
  closed: boolean
  reportFor: (source: string) => (dirty: boolean) => void
}

type Props<View> = {
  /** What the form is drawn with; null while the batch has nothing for it to edit. */
  view: View | null
  /** Which thing `view` is of, where another can take its place in the same record. */
  subject?: string
  /** What changed when `view` is null, as a sentence, from what the form is still drawn with. */
  why: string | ((shown: View) => string)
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
  subject,
  why,
  disabled,
  report,
  dropped,
  recordTitle,
  children,
}: Props<View>) {
  const { shown, closed, subject: drawn, discard, reportFor } = useKeptForm(view, report, subject)
  const { ref } = useFocusOnLeaving(recordTitle)
  const reload = useRecordReload()
  const edits = useEdits()
  const insideClosed = useContext(ClosedFormContext)
  if (!shown) {
    return null
  }

  async function discardWork() {
    if (await edits.settled(reload ?? noReload)) {
      discard()
    }
  }

  return (
    <Whole key={drawn} ref={ref}>
      {closed && !dropped && (
        <KeptNotice
          why={typeof why === 'string' ? why : why(shown)}
          onDiscard={() => void discardWork()}
        />
      )}
      {/* No reload makes a closed form's work savable, so none is offered for a refused save. */}
      <ClosedFormContext.Provider value={closed || insideClosed}>
        {children(shown, { disabled: disabled || closed, closed, reportFor })}
      </ClosedFormContext.Provider>
    </Whole>
  )
}

/** Only tells where the focus is, so the form is laid out as part of its record. */
const Whole = styled.div`
  display: contents;
`
