import { useState } from 'react'
import { Banner, Button } from '#/components/ui'
import { useQueryClient } from '@tanstack/react-query'
import type { CaptureSnapshotDto, MediaSnapshotDto } from '@invimport/contracts'
import { serverQueryKey } from '#/queries/scope'
import { worstStanding, type Standing } from '#/queries/standing'
import { useFreshRead } from '#/queries/useFreshRead'
import { freshReads } from '#/queries/fresh-reads'
import { RestructureDialog } from '#/components/operator/RestructureDialog'
import { SameItemNote } from '#/components/operator/SameItemNote'
import type { CaptureEdit } from '#/capture/types'

import { ReviewMap } from './ReviewMap'
import { TellExamine } from './TellExamine'
import { useDirtySources } from '#/operator/useDirtySources'
import { showsAsk, type RegionAsk } from '#/operator/region-ask'
import { drawnRegionNames } from '#/operator/review-map'
import { regionPlace } from '#/operator/useRegionChoice'
import { useShownRegions, type ShownRegion } from '#/operator/useShownRegions'
import {
  useApiClients,
  useServerScope,
  useBatchCommands,
  useReportRefreshing,
  useRetainedPollInterval,
} from '#/context'

type Props = {
  batch: CaptureSnapshotDto
  retiredLotIds: ReadonlySet<string>
  predecessors?: ReadonlyMap<string, readonly string[]>
  approvedLotIds?: ReadonlySet<string>
  /** True while the latest operator review is unread, so added lots may not be known yet. */
  restructureUnavailable?: boolean
  /** How the batch and its lot history stand; the evidence has its own read here. */
  standing: Standing
  onDirtyChange: (dirty: boolean) => void
  /** Counts discards of the batch's local edits; an unsaved region draft is dropped on each. */
  discarded?: number
}

/** A lot made from a file (then linked to it) or a region (then moved into it). */
type LotSource = { kind: 'file'; evidenceId: string } | { kind: 'region'; observationId: string }
type Unfinished = {
  from: LotSource
  label: string
  lotId: string
  lotLabel: string
  /** Where the region was when the lot was asked for; finishing the move replaces it. */
  place: string | null
  /** The region has changed since, so its move is no longer offered even if it changes back. */
  overtaken?: boolean
}

type MapAlert = {
  text: string
  /** What the command that failed asked for. The alert shows only while the batch has not. */
  asked?: RegionAsk
}

/** Review › Map: reads the evidence and applies its direct edits through the existing commands. */
export function ReviewMapStage({
  batch,
  retiredLotIds,
  predecessors,
  approvedLotIds = NO_LOTS,
  restructureUnavailable = false,
  standing,
  onDirtyChange,
  discarded,
}: Props) {
  const { edit, read, reload, reviewUnread } = useBatchCommands()
  const { media, operator } = useApiClients()
  const drafts = useDirtySources(onDirtyChange)
  const pollInterval = useRetainedPollInterval()
  const scope = useServerScope()
  const queryClient = useQueryClient()
  const key = serverQueryKey(scope, 'media', batch.id)
  // The Map's edits need a read of its own: cached data, and the receipt an edit writes, never do.
  const fresh = useFreshRead({
    queryKey: key,
    queryFn: () => media!.snapshot(batch.id),
    enabled: Boolean(media),
    refetchInterval: pollInterval,
  })
  const query = fresh.query
  const regionNames = drawnRegionNames(batch, query.data?.evidence)
  const regionOf = useShownRegions(batch.evidence_observations, regionNames)
  useReportRefreshing(fresh.phase === 'refreshing')
  const [busy, setBusy] = useState(false)
  const [alert, setAlert] = useState<MapAlert | null>(null)
  // What the last move or mark asked for, from when it was sent until the batch shows it.
  const [unmet, setUnmet] = useState<RegionAsk | null>(null)
  const [unfinished, setUnfinished] = useState<Unfinished | null>(null)
  const [restructure, setRestructure] = useState<{
    kind: 'split' | 'merge' | 'move'
    lotIds: string[]
  } | null>(null)

  /**
   * Links or unlinks a file at the media revision in the cache now. The operator's own press needs
   * the read the Map showed; the link that finishes a new lot was already checked when it started,
   * and a read landing meanwhile must not leave the lot half made, so it needs only a current read.
   */
  async function link(evidenceId: string, lotId: string, linked: boolean, continuation = false) {
    // Read at send time: a handler may run after its closure's media read was replaced.
    const snapshot = queryClient.getQueryData<MediaSnapshotDto>(key) ?? query.data
    const ready = continuation ? mediaReadCurrent() : fresh.commandsReadyNow()
    if (!media || !snapshot || !ready) {
      return false
    }
    setBusy(true)
    setAlert(null)
    try {
      const next = await media.edit(
        batch.id,
        {
          expected_revision: snapshot.revision,
          change: { kind: 'link', evidence_id: evidenceId, subject_id: lotId, linked },
        },
        crypto.randomUUID(),
      )
      queryClient.setQueryData(key, next)
      // The receipt is shown at once; reading it again verifies the Map's next edit.
      void queryClient.invalidateQueries({ queryKey: key })
      return true
    } catch {
      setAlert({ text: 'The link could not be saved. Refresh and try again.' })
      void query.refetch()
      return false
    } finally {
      setBusy(false)
    }
  }

  /**
   * The cache holds an HTTP read of the media, neither failed nor paused; a receipt written since
   * does not count. It may be newer than the read the Map showed.
   */
  function mediaReadCurrent() {
    const state = queryClient.getQueryState(key)
    const adopted = freshReads(queryClient).adoptedOrder(key) !== undefined
    return state?.status === 'success' && state.fetchStatus !== 'paused' && adopted
  }

  /** Where a region is now. Linking a file replaces nothing, so a file has no place to keep. */
  function placeOf(from: LotSource) {
    return from.kind === 'region'
      ? regionPlace(batch.evidence_observations, from.observationId)
      : null
  }

  function lotOf(observationId: string) {
    return batch.evidence_observations.find((item) => item.id === observationId)?.lot_id
  }

  /** Makes a lot, then links its file or moves its region into it once the save is confirmed. */
  async function newLot(from: LotSource, label: string, note: string, region?: ShownRegion) {
    if (!fresh.commandsReadyNow()) {
      return
    }
    const knownLotIds = batch.lots.map((lot) => lot.id)
    const place = placeOf(from)
    setBusy(true)
    setAlert(null)
    try {
      // The batch edit reports failure as false rather than throwing.
      const saved = await edit({ kind: 'add_lot', label, note, part_subject_id: null })
      if (saved === false) {
        return
      }
      // The server assigns the new lot's id, so it is found in the accepted snapshot.
      const accepted = typeof saved === 'object' ? saved : undefined
      const created = accepted?.lots.find(
        (lot) => !knownLotIds.includes(lot.id) && lot.label === label,
      )
      if (!accepted || !created) {
        setAlert({
          text:
            from.kind === 'file'
              ? 'The lot was made, but its file was not linked. Link it from the Map.'
              : 'The lot was made, but its region was not moved. Move it from the Map.',
        })
        return
      }
      // This closure's batch predates the new lot, so the move names the accepted revision.
      await finish(
        { from, label, lotId: created.id, lotLabel: created.label, place },
        region,
        accepted.revision,
        true,
      )
    } catch {
      setAlert({ text: 'The lot could not be made. Refresh and try again.' })
    } finally {
      setBusy(false)
    }
  }

  function newLotFrom(evidenceId: string, label: string) {
    return newLot({ kind: 'file', evidenceId }, label, `Made from evidence “${label}”.`)
  }

  /** The move that follows says what this press showed of the region. */
  function newLotFromRegion(region: ShownRegion, label: string) {
    const from = { kind: 'region' as const, observationId: region.id }
    return newLot(from, label, `Made from region “${label}”.`, region)
  }

  async function markSameItem(region: ShownRegion, sameAs: ShownRegion | null) {
    if (!mediaReadCurrent()) {
      return false
    }
    const observationId = region.id
    const partedFrom = region.shown.group.filter((id) => id !== observationId)
    const asked = sameAs ? { observationId, sameAs: sameAs.id } : { observationId, partedFrom }
    setUnmet(asked)
    setBusy(true)
    setAlert(null)
    try {
      const saved = await edit({
        kind: 'observation_same_item',
        observation_id: observationId,
        same_as: sameAs?.id ?? null,
        shown: region.shown,
        same_as_shown: sameAs?.shown ?? null,
      })
      if (saved === false) {
        setAlert({ text: 'The region could not be marked. Refresh and try again.', asked })
      }
      return saved !== false
    } catch {
      setAlert({ text: 'The region could not be marked. Refresh and try again.', asked })
      return false
    } finally {
      setBusy(false)
    }
  }

  async function moveRegion(
    region: ShownRegion,
    lotId: string | null,
    revision?: string,
    continuation = false,
  ) {
    // The move that finishes a new lot was checked when the lot was started.
    if (!continuation && !mediaReadCurrent()) {
      return false
    }
    const asked = { observationId: region.id, lotId }
    setUnmet(asked)
    setBusy(true)
    setAlert(null)
    try {
      const change = {
        kind: 'observation_move' as const,
        observation_id: region.id,
        lot_id: lotId,
        shown: region.shown,
      }
      const saved = await edit(change, revision)
      if (saved === false) {
        setAlert({ text: 'The region could not be moved. Refresh and try again.', asked })
        return false
      }
      return true
    } catch {
      setAlert({ text: 'The region could not be moved. Refresh and try again.', asked })
      return false
    } finally {
      setBusy(false)
    }
  }

  /**
   * Region edits are capture edits with the batch's revision; they name the media read's regions,
   * so they need an HTTP read of the media in the cache, not a receipt or a failed read. The editor
   * keeps its draft when refused.
   */
  const editRegion: CaptureEdit = async (...args) => {
    if (!mediaReadCurrent()) {
      return false
    }
    return edit(...args)
  }

  // The new lot exists; its file link or region move is kept until confirmed so it can be finished.
  async function finish(
    step: Unfinished,
    region?: ShownRegion | null,
    revision?: string,
    continuation = false,
  ) {
    setUnfinished(step)
    const done =
      step.from.kind === 'file'
        ? await link(step.from.evidenceId, step.lotId, true, continuation)
        : region && (await moveRegion(region, step.lotId, revision, continuation))
    if (done) {
      setUnfinished(null)
    }
  }

  // The move may have been saved without an answer.
  const landed =
    unfinished?.from.kind === 'region' && lotOf(unfinished.from.observationId) === unfinished.lotId
  if (landed) {
    setUnfinished(null)
  } else if (unfinished && !unfinished.overtaken && unfinished.place !== placeOf(unfinished.from)) {
    setUnfinished({ ...unfinished, overtaken: true })
  }
  // A command may be saved and then fail here, before or after the batch shows it. Once it has,
  // there is nothing to say of it.
  if (unmet && showsAsk(batch.evidence_observations, unmet)) {
    setUnmet(null)
  }
  const alertText = alert && (!alert.asked || alert.asked === unmet) ? alert.text : ''
  const retired = unfinished !== null && retiredLotIds.has(unfinished.lotId)
  const waiting =
    unfinished?.from.kind === 'region' ? regionOf(unfinished.from.observationId) : undefined
  const waitingName = (waiting && regionNames.get(waiting.id)) ?? unfinished?.label
  const disabled = busy || batch.archived || !media || !query.data || !fresh.commandsReady

  const tellExamine = (
    <TellExamine
      batchId={batch.id}
      archived={batch.archived}
      onDirtyChange={drafts.forSource('tell-examine')}
    />
  )

  return (
    <>
      {alertText && (
        <div role="alert">
          <Banner tone="bad">{alertText}</Banner>
        </div>
      )}
      {unfinished && !busy && (
        <Banner
          tone="warn"
          action={
            unfinished.overtaken || retired ? (
              <Button size="sm" onClick={() => setUnfinished(null)}>
                Dismiss
              </Button>
            ) : (
              <Button
                size="sm"
                // Null while a region of its group isn't drawn.
                disabled={waiting === null}
                aria-describedby={waiting?.describedBy}
                onClick={() => void finish(unfinished, waiting)}
              >
                {unfinished.from.kind === 'file'
                  ? `Link the file to lot ${unfinished.lotLabel}`
                  : `Move ${waitingName} into lot ${unfinished.lotLabel}`}
              </Button>
            )
          }
        >
          Lot {unfinished.lotLabel} was made, but{' '}
          {unfinished.from.kind === 'file' ? 'its file is not linked' : 'its region was not moved'}{' '}
          yet.
          {retired
            ? ' That lot is no longer in use.'
            : unfinished.overtaken &&
              ' The region changed since. Move it from the Map if it still belongs there.'}{' '}
          {!unfinished.overtaken && !retired && <SameItemNote region={waiting ?? null} />}
        </Banner>
      )}
      {fresh.phase === 'failed' && query.data && (
        <div role="alert">
          <Banner tone="bad">
            Evidence status is unavailable. The map shows the last read, and its edits wait for a
            fresh one.
          </Banner>
        </div>
      )}
      {!media ? (
        <div role="status">
          <Banner tone="bad">Evidence is not available in this setup.</Banner>
        </div>
      ) : (
        <ReviewMap
          batch={batch}
          evidence={query.data?.evidence}
          standing={worstStanding([standing, fresh.standing])}
          removed={query.data?.removed}
          loading={fresh.phase === 'empty'}
          approvedLotIds={approvedLotIds}
          restructureUnavailable={restructureUnavailable}
          retiredLotIds={retiredLotIds}
          predecessors={predecessors}
          disabled={disabled}
          link={link}
          newLotFrom={newLotFrom}
          moveRegion={(region, lotId) => moveRegion(region, lotId)}
          newLotFromRegion={newLotFromRegion}
          markSameItem={markSameItem}
          editRegion={editRegion}
          onRegionDirtyChange={drafts.forSource('region')}
          selectionLocked={drafts.isDirty('region')}
          discarded={discarded}
          openRestructure={
            operator ? (kind, lotIds) => setRestructure({ kind, lotIds }) : undefined
          }
          aside={tellExamine}
        />
      )}
      {!media && tellExamine}
      {restructure && operator && (
        <RestructureDialog
          kind={restructure.kind}
          batch={batch}
          lotIds={restructure.lotIds}
          client={operator}
          disabled={batch.archived || reviewUnread !== null}
          reviewUnread={reviewUnread}
          read={read}
          reload={reload}
          onClose={() => setRestructure(null)}
          onDirtyChange={drafts.forSource('restructure')}
        />
      )}
    </>
  )
}

const NO_LOTS: ReadonlySet<string> = new Set()
