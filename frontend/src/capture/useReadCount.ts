import { useRef } from 'react'

/** Lets several pickers read at once: the form is told only of the first start and the last end. */
export function useReadCount(onReading: (reading: boolean) => void) {
  const reads = useRef(0)

  return (reading: boolean) => {
    reads.current += reading ? 1 : -1
    onReading(reads.current > 0)
  }
}
