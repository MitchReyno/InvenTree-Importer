import { useEffect, useRef, useState } from 'react'
import { useReportDirty } from '#/navigation/useReportDirty'

/**
 * Tells the page of unsaved changes: an edit, or a pick still being read. Each is told in the event
 * that makes it, and neither can be told without the other, so clearing an edit never lets go of a
 * read. The end of a read is told after the render that has its choice.
 */
export function useUnsaved(edited: boolean, report: (unsaved: boolean) => void) {
  const [reading, setRead] = useState(false)
  // An event can follow another before the page is drawn again.
  const isReading = useRef(false)
  const unsaved = edited || reading

  // An edit that matches what was saved elsewhere becomes clean with no event here.
  useEffect(() => {
    report(unsaved)
  }, [unsaved, report])
  useReportDirty(unsaved, report)

  return {
    reading,
    tellEdited: (now: boolean) => report(now || isReading.current),
    setReading: (now: boolean) => {
      isReading.current = now
      setRead(now)
      if (now) {
        report(true)
      }
    },
  }
}
