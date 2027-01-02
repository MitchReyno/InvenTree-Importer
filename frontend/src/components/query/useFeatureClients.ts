import { useMemo } from 'react'
import type { BootstrapDto } from '@invimport/contracts'
import {
  agentsClient,
  attentionClient,
  batchDefaultsClient,
  captureClient,
  catalogueClient,
  headerClient,
  inboxClient,
  manualClient,
  mediaClient,
  operatorReviewClient,
  processingClient,
  recordsClient,
} from '@invimport/contracts/client'
import type { ApiClients } from '#/context'
import type { WriteGate } from '#/lifecycle/write-gate'

/** The server scope and every feature's client, for the bootstrap the page works on. */
export function useFeatureClients({
  bootstrap,
  history,
  historyEpoch,
  writeGate,
}: {
  bootstrap: BootstrapDto | undefined
  history: string | undefined
  historyEpoch: number
  writeGate: WriteGate
}) {
  const actorId = bootstrap?.actor_id
  const targetId = bootstrap?.target_id
  const targetContextId = bootstrap?.target_context_id
  const scope = useMemo(
    () =>
      actorId && targetId && targetContextId
        ? {
            origin: location.origin,
            actorId,
            targetId,
            targetContextId,
            historyId: history,
          }
        : undefined,
    [actorId, targetId, targetContextId, history],
  )
  // Clients send through a fetch bound to this server-state mount, so none outlives a restore.
  const scopedFetch = useMemo(() => writeGate.bound(historyEpoch), [writeGate, historyEpoch])
  const client = useMemo(
    () =>
      bootstrap?.csrf_token
        ? {
            ...captureClient(location.origin, bootstrap.csrf_token, scopedFetch),
            ...inboxClient(location.origin, bootstrap.csrf_token, scopedFetch),
          }
        : null,
    [bootstrap, scopedFetch],
  )
  const agents = useMemo(
    () =>
      bootstrap?.csrf_token
        ? agentsClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : null,
    [bootstrap, scopedFetch],
  )
  const manual = useMemo(
    () =>
      bootstrap?.csrf_token
        ? manualClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : null,
    [bootstrap, scopedFetch],
  )
  const processing = useMemo(
    () =>
      bootstrap?.csrf_token
        ? processingClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap, scopedFetch],
  )
  const operator = useMemo(
    () =>
      bootstrap?.csrf_token
        ? operatorReviewClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap, scopedFetch],
  )
  const catalogue = useMemo(
    () =>
      bootstrap?.csrf_token
        ? catalogueClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap, scopedFetch],
  )
  const batchDefaults = useMemo(
    () =>
      bootstrap?.csrf_token
        ? batchDefaultsClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap, scopedFetch],
  )
  const media = useMemo(
    () =>
      bootstrap?.csrf_token && bootstrap.media_enabled === true
        ? mediaClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap, scopedFetch],
  )
  const attention = useMemo(
    () =>
      bootstrap?.csrf_token
        ? attentionClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap?.csrf_token, scopedFetch],
  )
  const records = useMemo(
    () =>
      bootstrap?.csrf_token
        ? recordsClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : undefined,
    [bootstrap?.csrf_token, scopedFetch],
  )
  const header = useMemo(
    () =>
      bootstrap?.csrf_token
        ? headerClient(location.origin, bootstrap.csrf_token, scopedFetch)
        : null,
    [bootstrap?.csrf_token, scopedFetch],
  )
  const apiClients = useMemo<ApiClients>(
    () => ({
      agents: agents ?? undefined,
      attention,
      batchDefaults,
      catalogue,
      media,
      operator,
      processing,
      records,
    }),
    [agents, attention, batchDefaults, catalogue, media, operator, processing, records],
  )

  return { agents, apiClients, client, header, manual, scope }
}
