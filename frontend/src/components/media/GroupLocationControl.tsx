import { useRef, useState } from 'react'
import type { CaptureAssignedLocationChangeDto, CaptureSnapshotDto } from '@invimport/contracts'
import { AssignedLocationField } from '#/components/capture/AssignedLocationField'
import { Small, Button } from '#/components/ui'
import { same } from '#/capture/replan'
import type { CaptureEdit, Replan, Snapshot } from '#/capture/types'
import { useMountedRef } from '#/lifecycle/useMountedRef'

interface Props {
  batch: CaptureSnapshotDto
  groupId: string
  name: string
  disabled: boolean
  edit: CaptureEdit
  /** The owner's explicit discard: reloads saved values and clears its retained command. */
  reload?: () => Promise<void>
  onDirtyChange: (dirty: boolean) => void
}

const groupLocation = (batch: Snapshot, groupId: string) =>
  batch.group_locations.find((item) => item.group_id === groupId)?.location

/**
 * Owns one group's location draft: the chosen value stays visible and dirty until the capture
 * command is acknowledged, and a refused or unconfirmed save offers the exact retry or discard.
 */
export function GroupLocationControl({
  batch,
  groupId,
  name,
  disabled,
  edit,
  reload,
  onDirtyChange,
}: Props) {
  const [draft, setDraft] = useState<CaptureAssignedLocationChangeDto | null>(null)
  const [state, setState] = useState<'idle' | 'saving' | 'failed' | 'discarding'>('idle')
  const [reloadFailed, setReloadFailed] = useState(false)
  // The location this would replace was changed elsewhere, so sending it again is refused again.
  const [overtaken, setOvertaken] = useState(false)
  const mounted = useMountedRef()
  const saved = groupLocation(batch, groupId)
  // What the operator's choice replaces: what was saved when they made it, before any read of it.
  const replaces = useRef<{ location: typeof saved } | null>(null)

  async function save(location: CaptureAssignedLocationChangeDto) {
    replaces.current ??= { location: saved }
    const before = replaces.current.location
    setDraft(location)
    onDirtyChange(true)
    if (!same(saved, before)) {
      setOvertaken(true)
      setState('failed')
      return
    }
    setState('saving')
    const change = { kind: 'group_location' as const, group_id: groupId, location }

    // An agent can write while the location is being read; only another location here stops this.
    const replan: Replan = (latest) => {
      if (same(groupLocation(latest, groupId), before)) {
        return { change }
      }
      setOvertaken(true)
      return { problem: 'This group’s location changed meanwhile. Discard your change to see it.' }
    }

    const result = await edit(change, undefined, undefined, replan)
    if (result === false) {
      setState('failed')
      return
    }
    replaces.current = null
    setDraft(null)
    setState('idle')
    onDirtyChange(false)
  }

  // A pick is saved as its read ends, and that save is unsaved work until it is answered.
  function reading(running: boolean) {
    if (running) {
      replaces.current = { location: saved }
    } else if (draft === null) {
      replaces.current = null
    }
    onDirtyChange(running || draft !== null)
  }

  /**
   * The unconfirmed command is retained by the batch owner, so discard reloads saved values there.
   * Success remounts Capture; while this control is still mounted the reload failed, so the draft
   * and its protection stay.
   */
  async function discard() {
    if (!reload) {
      return
    }
    setState('discarding')
    setReloadFailed(false)
    await reload()
    if (mounted.current) {
      setState('failed')
      setReloadFailed(true)
    }
  }

  const shown = draft ? (draft.mode === 'unset' ? undefined : draft) : saved
  return (
    <>
      <AssignedLocationField
        label={`Location for group ${name}`}
        scope="Applies to lots linked to this group's evidence when they use the batch default and their shared Part has no location. Different group locations for one lot must be resolved in Review."
        value={shown}
        batch={batch}
        inline
        disabled={disabled || state !== 'idle'}
        onChange={(location) => void save(location)}
        onReading={reading}
      />
      {state === 'saving' && <Small role="status">Saving the group location…</Small>}
      {state === 'discarding' && <Small role="status">Reloading saved values…</Small>}
      {reloadFailed && (
        <Small role="alert">Saved values could not be reloaded; the change is kept.</Small>
      )}
      {state === 'failed' && draft && (
        <>
          <Small role="alert">
            {overtaken
              ? 'The group location isn’t saved, because it was changed elsewhere.'
              : 'The group location isn’t confirmed as saved; the page’s message says why. Retry the same change or discard it.'}
          </Small>
          {!overtaken && (
            <Button type="button" disabled={disabled} onClick={() => void save(draft)}>
              Retry group location
            </Button>
          )}
          {reload && (
            <Button type="button" onClick={() => void discard()}>
              Discard group location change
            </Button>
          )}
        </>
      )}
    </>
  )
}
