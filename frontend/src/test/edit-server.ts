import {
  applyRecordChange,
  RecordEditError,
  referenceKey,
  validate,
  type CaptureEditDto,
  type CaptureObservationDto,
  type CaptureSnapshotDto,
  type TemplateReferenceDto,
} from '@invimport/contracts'
import { nextCapture } from '@invimport/contracts/testing'
import { expect } from 'vitest'
import { parameterTarget } from '#/edits/part-parameter'
import type { SavedValue } from '#/edits/saved-value'
import { specOf } from '#/records/model'
import { chooses } from './records-stage'

/** The status the edit route answers with when it saves nothing. */
export class Refused extends Error {
  readonly status: number

  constructor(status: number) {
    super(String(status))
    this.status = status
  }
}

/** The batch once it has read a record (`observe`, capture/capture.service.ts). */
export function withRead(batch: CaptureSnapshotDto, observation: CaptureObservationDto) {
  if (batch.observations.some((item) => item.id === observation.id)) {
    throw new Error('the server gives each read its own ID')
  }
  return { ...batch, observations: [...batch.observations, observation] }
}

/** The batch's edit route, in the parts of it that edits of one Part meet. */
export function createEditServer(partId: string, start: CaptureSnapshotDto) {
  let batch = start
  const receipts = new Map<string, { payload: string; reply: CaptureSnapshotDto }>()

  function apply(change: CaptureEditDto['change']) {
    if (change.kind !== 'record') {
      throw new Error('only record edits are sent here')
    }
    // `applyRecordEdit` (capture/capture.service.ts) runs this same function, and answers 409 for
    // a value that changed and 422 for anything else.
    let spec
    try {
      spec = applyRecordChange(batch, change).specs.get(partId)!
    } catch (error) {
      if (!(error instanceof RecordEditError)) {
        throw error
      }
      throw new Refused(error.code === 'record_field_changed' ? 409 : 422)
    }
    batch = chooses(batch, partId, { mode: 'create', spec })
  }

  return {
    read: () => batch,
    edit(request: CaptureEditDto, key: string) {
      validate('CaptureEdit', request)
      const payload = JSON.stringify(request)
      // `idempotent` (db/authority.ts): a known key gives its first reply, and another payload
      // for it is refused. It looks before anything is compared.
      const prior = receipts.get(key)
      if (prior) {
        expect(prior.payload, 'one key carried two requests').toBe(payload)
        return prior.reply
      }
      // `lockCaptureForEdit` (capture/capture.service.ts) compares the revision first.
      if (request.expected_revision !== batch.revision) {
        throw new Refused(412)
      }
      apply(request.change)
      receipts.set(key, { payload, reply: batch })
      return batch
    },
    /** Another client's save of one value, over whatever is saved. */
    other: (value: SavedValue<unknown>, next: unknown) =>
      apply(value.change(next, value.read(batch, next), batch)),
    /** Any other edit of the batch raises its revision. */
    unrelated: () => {
      batch = nextCapture(batch, { events: 1, batch: 1 })
    },
    /** Another client takes the Part's choice away, or puts it back (the `part` edit). */
    takePart: () => {
      batch = chooses(batch, partId, { mode: 'unset' })
    },
    givePart: () => {
      batch = chooses(batch, partId, start.parts.find(({ id }) => id === partId)!.choice)
    },
    /** A record read into the batch, which leaves its revision alone (`observe`, in the same file). */
    observe: (observation: CaptureObservationDto) => {
      batch = withRead(batch, observation)
    },
    /** Any other change another client makes. */
    change: (next: (read: CaptureSnapshotDto) => CaptureSnapshotDto) => {
      batch = next(batch)
    },
    /** Another client's record edit, sent over what is saved. */
    record: (change: CaptureEditDto['change']) => apply(change),
    /** Another client removes the Part's parameter of `template`. */
    removeParameter: (template: TemplateReferenceDto) => {
      const base = specOf(batch, partId)!.parameters.find(
        (item) => referenceKey(item.template) === referenceKey(template),
      )!
      const target = parameterTarget(partId, template)
      apply({ kind: 'record', target, operation: { op: 'remove_parameter', base } })
    },
    hasPart: () => batch.parts.find(({ id }) => id === partId)!.choice.mode === 'create',
  }
}
