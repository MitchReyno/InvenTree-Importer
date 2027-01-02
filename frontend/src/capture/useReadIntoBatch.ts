import { useEffect, useRef, useState } from 'react'
import type { CaptureObservationDto, InventoryModelDto } from '@invimport/contracts'
import { useIntentTicket } from '#/capture/useIntentTicket'
import { useBatchCommands } from '#/context'

type Options = {
  /** Why a record just read can't be the answer, as "now holds only subcategories", or null. */
  unfit: (observation: CaptureObservationDto) => string | null
  /** Given the record once the batch holds it. */
  onRead: (observation: CaptureObservationDto) => void
  /** Called when a record just read can't be the answer, so the list it came from is old. */
  onUnfit: () => void
  /** Told in the click that starts a read, and after the render that gives its choice. */
  onReading?: (reading: boolean) => void
}

/**
 * Reads the record a picker's option stands for into the batch, and gives it to the form once it
 * is saved. Only the newest pick counts, and `cancel` forgets it.
 */
export function useReadIntoBatch({ unfit, onRead, onUnfit, onReading }: Options) {
  const { observe } = useBatchCommands()
  const [reading, setReading] = useState('')
  const [problem, setProblem] = useState('')
  const intent = useIntentTicket()
  // A read outlives the render it began in, and the form may have changed since.
  const latestRead = useRef(onRead)
  latestRead.current = onRead
  const latestReading = useRef(onReading)
  latestReading.current = onReading
  const isReading = Boolean(reading)
  const told = useRef(false)

  const tellEnded = () => {
    if (told.current) {
      told.current = false
      latestReading.current?.(false)
    }
  }

  // After the render that gives the choice, so the form has it before the read ends.
  useEffect(() => {
    if (!isReading) {
      tellEnded()
    }
  })
  // Also when the picker goes before the read does, even in the render that began it.
  useEffect(() => tellEnded, [])

  function cancel() {
    intent.take()
    setProblem('')
    setReading('')
  }

  async function read(model: InventoryModelDto, record: { pk: string; name: string }) {
    const ticket = intent.take()
    setProblem('')
    setReading(record.name)
    if (!told.current) {
      told.current = true
      onReading?.(true)
    }
    const observation = await observe(model, record.pk, undefined, () => intent.isCurrent(ticket))
    if (!intent.isCurrent(ticket)) {
      return
    }
    setReading('')
    if (!observation) {
      setProblem(`“${record.name}” could not be read into this batch. The earlier choice is kept.`)
      return
    }
    // The list can be older than the read.
    const reason = unfit(observation)
    if (reason) {
      setProblem(`“${record.name}” ${reason}. The earlier choice is kept.`)
      onUnfit()
    } else {
      latestRead.current(observation)
    }
  }

  return { read, cancel, reading, problem }
}
