// What the bridge admits and how long it leaves a guest, shared by its services.
import { MAX_SESSION_SLOTS } from '#/agents/session/slots.service.ts'

/**
 * Turn connections the bridge holds. Busy ones never outnumber the slots, and each relay adds one
 * ready connection; this leaves room for every relay of a deployment beside the slots' turns.
 */
export const MAX_TURN_PEERS = 2 * MAX_SESSION_SLOTS
/** Status connections per provider, apart from turns: its relay's, with room for a reconnect. */
export const MAX_STATUS_PEERS_PER_PROVIDER = 2
const MAX_STATUS_PEERS = 2 * MAX_STATUS_PEERS_PER_PROVIDER
/** Catalogue connections per provider, apart from turns and status, on the same terms. */
export const MAX_CATALOG_PEERS_PER_PROVIDER = 2
const MAX_CATALOG_PEERS = 2 * MAX_CATALOG_PEERS_PER_PROVIDER
/** Credential command connections per provider, apart from the rest, on the same terms. */
export const MAX_COMMAND_PEERS_PER_PROVIDER = 2
const MAX_COMMAND_PEERS = 2 * MAX_COMMAND_PEERS_PER_PROVIDER
/** Every connection the bridge admits apart from lane offers. */
export const MAX_PEERS = MAX_TURN_PEERS + MAX_STATUS_PEERS + MAX_CATALOG_PEERS + MAX_COMMAND_PEERS

/** Time a guest's answer needs to arrive once its read has ended. */
export const GUEST_ANSWER_MARGIN_MS = 100
