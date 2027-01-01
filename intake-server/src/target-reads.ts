import { lookupReaders } from '#/agents/catalogue-lookup/readers.service.ts'
import { catalogueReader, type CatalogueReader } from '#/capture/catalogue.ts'
import { captureRead } from '#/capture/read.ts'
import type { LookupReaders } from '#/agents/catalogue-lookup/inventree.service.ts'
import type { CaptureRead } from '#/capture/routes.ts'
import { matchReader, type PartReader } from '#/inventory/match-reads.ts'
import { orderReader, type OrderReader } from '#/inventory/order-reads.ts'
import type { inventoryTransport, ReadOperation, TargetBinding } from '#/inventory/transport.ts'
import type { TargetProbe } from '#/header/connection.ts'
import type { ManualAttachmentRead } from '#/review/part-attachments.service.ts'

/** What the web process reads from its one InvenTree. No member can write or reach another. */
export interface TargetReads {
  /** One record, as InvenTree answers it. */
  record: (operation: ReadOperation) => Promise<Response>
  capture: CaptureRead
  catalogue: CatalogueReader
  lookups: LookupReaders
  match: PartReader
  orders: OrderReader
  attachments: ManualAttachmentRead
  probe: TargetProbe
  serverVersion: TargetProbe
}

/** Fixes one target on the read-only transport, so callers receive reads and never the transport. */
export function targetReads(
  transport: ReturnType<typeof inventoryTransport>,
  binding: TargetBinding,
): TargetReads {
  const target: Parameters<typeof lookupReaders>[0] & Parameters<typeof orderReader>[0] = {
    targetContextId: binding.contextId,
    read: (operation) => transport.read(binding, operation),
    list: (operation, timeoutMs) => transport.list(binding, operation, timeoutMs),
    matchList: (operation, timeoutMs) => transport.matchList(binding, operation, timeoutMs),
    readOrders: (operation, timeoutMs) => transport.readOrders(binding, operation, timeoutMs),
  }
  return {
    record: target.read,
    capture: captureRead(target.read),
    catalogue: catalogueReader(target),
    lookups: lookupReaders(target),
    match: matchReader(target),
    orders: orderReader(target),
    attachments: {
      metadata: (pk) => transport.readPartAttachmentMetadata(binding, pk),
      file: (input) => transport.readPartAttachmentFile(binding, input),
    },
    probe: (signal) => transport.probe(binding, signal),
    serverVersion: (signal) => transport.serverVersion(binding, signal),
  }
}
