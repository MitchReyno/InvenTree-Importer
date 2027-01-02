import { useCallback, useRef, useState, type FocusEvent } from 'react'
import styled from 'styled-components'
import { useQueryClient } from '@tanstack/react-query'
import type { CaptureSnapshotDto, LotFlagDto } from '@invimport/contracts'
import { Banner, Small } from '#/components/ui'
import { useApiClients, useConfirmation, useServerScope } from '#/context'
import { useDirtySources } from '#/operator/useDirtySources'
import { useLinkFocus } from '#/operator/useLinkFocus'
import { useLotFlags } from '#/processing/useLotFlags'
import { serverQueryKey } from '#/queries/scope'
import { space } from '#/theme/generated/tokens'
import { FlagLine } from './FlagLine'
import { clearOfFooter } from './line-strip'

/** Refusals that say the flag itself has gone, so they still hold once its line has. */
const GONE = new Set<string | null>(['flag_closed', 'flag_not_found', 'lot_retired'])

type Props = {
  batch: CaptureSnapshotDto
  lotId: string
  /** Nothing can be settled here, whatever the flags read says. */
  closed?: boolean
  report: (dirty: boolean) => void
  /** Takes the operator to the lot's problems, once; `onFocused` is told when that is done. */
  focusProblem?: boolean
  onFocused?: () => void
}

/** The problems and suggestions agents flagged on a lot, problems first. */
export function LotFlags({
  batch,
  lotId,
  closed = false,
  report,
  focusProblem = false,
  onFocused,
}: Props) {
  const { processing } = useApiClients()
  const confirm = useConfirmation()
  const queryClient = useQueryClient()
  const scope = useServerScope()
  const read = useLotFlags(batch.id)
  const { forSource } = useDirtySources(report)
  const region = useRef<HTMLElement>(null)
  // A flag with something unsent stays shown when it is settled elsewhere.
  const [unsent, setUnsent] = useState<ReadonlyMap<string, LotFlagDto>>(new Map())
  // Settled here, though the read showing it may still be on its way.
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set())
  // The region stays while it holds focus, so a line that goes away leaves focus somewhere.
  const [focusWithin, setFocusWithin] = useState(false)
  // Why settling a flag was refused, said here once the flag's own line has gone.
  const [refusal, setRefusal] = useState<{ flagId: string; message: string } | null>(null)

  // The server settles nothing on a retired lot, which the batch can say before this read does.
  const retired = batch.lots.some((lot) => lot.id === lotId && lot.retired)
  const over = closed || retired
  const open = (over ? [] : (read.data?.flags ?? [])).filter(
    (flag) => flag.lot_id === lotId && !settled.has(flag.id),
  )
  const openIds = new Set(open.map((flag) => flag.id))
  const shown = [...open, ...[...unsent.values()].filter((flag) => !openIds.has(flag.id))]
  const problems = shown.filter((flag) => flag.kind === 'problem')
  const suggestions = shown.filter((flag) => flag.kind === 'suggestion')
  // Said even when nothing was flagged before, so a lot is never taken as clear by mistake.
  const unread = !over && read.phase === 'failed'

  useLinkFocus(region, {
    active: focusProblem,
    found: problems.length > 0,
    known: read.verified || unread,
    onSpent: onFocused,
  })

  // Stable, since a line reports again whenever this changes.
  const reportFlag = useCallback(
    (flag: LotFlagDto, dirty: boolean) => {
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
      forSource(flag.id)(dirty)
    },
    [forSource],
  )

  const focusRegion = useCallback(() => region.current?.focus(), [])

  function left(event: FocusEvent<HTMLElement>) {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      setFocusWithin(false)
    }
  }

  /** Settling a flag can free the lot, so its review, approval and Needs you are read again too. */
  function refresh() {
    for (const name of ['processing', 'operator-review', 'manual', 'attention'] as const) {
      void queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, name, batch.id) })
    }
  }

  const refused = refusal && !shown.some((flag) => flag.id === refusal.flagId) ? refusal : null

  if (!shown.length && !settled.size && !unread && !focusWithin && !refused) {
    return null
  }

  const lines = (flags: LotFlagDto[], word: string) =>
    flags.map((flag, index) => (
      <FlagLine
        key={flag.id}
        flag={flag}
        name={flags.length > 1 ? `${word} ${index + 1} of ${flags.length}` : word}
        open={openIds.has(flag.id)}
        closed={over}
        canSettle={!batch.archived && processing?.resolveFlag !== undefined}
        // The command carries no revision, so it waits for a read made after the last update.
        waitReason={read.settledAfterHint ? undefined : (read.reason ?? 'Updating…')}
        readyNow={read.settledAfterHintNow}
        send={(input, key) => processing!.resolveFlag!(batch.id, flag.id, input, key)}
        onSettled={() => {
          setRefusal(null)
          setSettled((ids) => new Set(ids).add(flag.id))
          confirm(flag.kind === 'problem' ? 'Problem resolved' : 'Suggestion dismissed')
          focusRegion()
          refresh()
        }}
        onRefused={({ code, message }) => {
          setRefusal(GONE.has(code) ? { flagId: flag.id, message } : null)
          refresh()
        }}
        onDiscarded={() => setRefusal(null)}
        onDirtyChange={reportFlag}
        onGoneWithFocus={focusRegion}
      />
    ))

  return (
    <Region
      ref={region}
      tabIndex={-1}
      aria-label="Flagged by agents"
      onFocus={() => setFocusWithin(true)}
      onBlur={left}
    >
      {unread && (
        <Small role="status">
          What the agents flagged on this lot can’t be read right now
          {shown.length > 0 && ', so this may be out of date'}.
        </Small>
      )}
      {refused && (
        <div role="alert">
          <Banner tone="bad">{refused.message}</Banner>
        </div>
      )}
      {lines(problems, 'Problem')}
      {lines(suggestions, 'Suggestion')}
      {!shown.length && !unread && (
        <Small>
          {over
            ? 'This lot’s flags can’t be settled here any more.'
            : 'Nothing else is flagged on this lot.'}
        </Small>
      )}
    </Region>
  )
}

const Region = styled.section`
  display: grid;
  gap: ${space[3]};
  min-width: 0;
  ${clearOfFooter}
`
