import { useCallback, useEffect, useRef, useState } from 'react'
import styled from 'styled-components'
import { useQueryClient } from '@tanstack/react-query'
import type { CaptureSnapshotDto, LotFlagDto } from '@invimport/contracts'
import { Small } from '#/components/ui'
import { useApiClients, useConfirmation, useServerScope } from '#/context'
import { useDirtySources } from '#/operator/useDirtySources'
import { useLotFlags } from '#/processing/useLotFlags'
import { serverQueryKey } from '#/queries/scope'
import { space } from '#/theme/generated/tokens'
import { FlagLine } from './FlagLine'

type Props = {
  batch: CaptureSnapshotDto
  lotId: string
  report: (dirty: boolean) => void
  /** Takes the operator to the lot's problems, once; `onFocused` is told when that is done. */
  focusProblem?: boolean
  onFocused?: () => void
}

/** The problems and suggestions agents flagged on a lot, problems first. */
export function LotFlags({ batch, lotId, report, focusProblem = false, onFocused }: Props) {
  const { processing } = useApiClients()
  const confirm = useConfirmation()
  const queryClient = useQueryClient()
  const scope = useServerScope()
  const read = useLotFlags(batch.id)
  const drafts = useDirtySources(report)
  const region = useRef<HTMLElement>(null)
  // A flag with something unsent stays shown when it is settled elsewhere.
  const [unsent, setUnsent] = useState<ReadonlyMap<string, LotFlagDto>>(new Map())
  // Settled here, though the read showing it may still be on its way.
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set())

  const open = (read.data?.flags ?? []).filter(
    (flag) => flag.lot_id === lotId && !settled.has(flag.id),
  )
  const openIds = new Set(open.map((flag) => flag.id))
  const shown = [...open, ...[...unsent.values()].filter((flag) => !openIds.has(flag.id))]
  const problems = shown.filter((flag) => flag.kind === 'problem')
  const suggestions = shown.filter((flag) => flag.kind === 'suggestion')
  // Said even when nothing was flagged before, so a lot is never taken as clear by mistake.
  const unread = read.phase === 'failed'

  const { verified } = read
  const found = problems.length > 0
  useEffect(() => {
    if (!focusProblem || (!found && !verified)) {
      return
    }
    // The region's own focus scrolls it into view; a problem settled meanwhile has nowhere to go.
    if (found) {
      region.current?.focus()
    }
    onFocused?.()
  }, [focusProblem, found, verified, onFocused])

  const hold = useCallback((flag: LotFlagDto, dirty: boolean) => {
    setUnsent((held) => {
      if (held.has(flag.id) === dirty) {
        return held
      }
      const next = new Map(held)
      if (dirty) {
        next.set(flag.id, flag)
      } else {
        next.delete(flag.id)
      }
      return next
    })
  }, [])

  /** Settling a flag can free the lot, so its review, approval and Needs you are read again too. */
  function refresh() {
    for (const name of ['processing', 'operator-review', 'manual', 'attention']) {
      void queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, name, batch.id) })
    }
  }

  if (!shown.length && !settled.size && !unread) {
    return null
  }

  const lines = (flags: LotFlagDto[], word: string) =>
    flags.map((flag, index) => (
      <FlagLine
        key={flag.id}
        flag={flag}
        name={flags.length > 1 ? `${word} ${index + 1} of ${flags.length}` : word}
        open={openIds.has(flag.id)}
        canSettle={!batch.archived && processing?.resolveFlag !== undefined}
        // The command carries no revision, so it waits for a read made after the last update.
        waitReason={read.settledAfterHint ? undefined : (read.reason ?? 'Updating…')}
        readyNow={read.settledAfterHintNow}
        send={(input, key) => processing!.resolveFlag!(batch.id, flag.id, input, key)}
        onSettled={() => {
          setSettled((ids) => new Set(ids).add(flag.id))
          confirm(flag.kind === 'problem' ? 'Problem resolved' : 'Suggestion dismissed')
          region.current?.focus()
          refresh()
        }}
        onRefused={refresh}
        onDirtyChange={(dirty) => {
          hold(flag, dirty)
          drafts.forSource(flag.id)(dirty)
        }}
      />
    ))

  return (
    <Region ref={region} tabIndex={-1} aria-label="Flagged by agents">
      {unread && (
        <Small role="status">
          What the agents flagged on this lot can’t be read right now
          {shown.length > 0 && ', so this may be out of date'}.
        </Small>
      )}
      {lines(problems, 'Problem')}
      {lines(suggestions, 'Suggestion')}
      {!shown.length && !unread && <Small>Nothing else is flagged on this lot.</Small>}
    </Region>
  )
}

const Region = styled.section`
  display: grid;
  gap: ${space[3]};
  min-width: 0;
`
