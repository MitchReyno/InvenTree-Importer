/** The InvenTree releases a capability may write to: one series, from its oldest tested patch. */
interface SupportedInventree {
  /** API versions alone don't tell releases apart: 570 covers every 1.7 patch so far. */
  apiVersion: number
  series: string
  minPatch: number
}

/** The capabilities that write to a designated server. Each was tested against its oldest patch. */
const SUPPORTED: Readonly<Record<string, SupportedInventree>> = {
  'inventree-effects/1': { apiVersion: 530, series: '1.5', minPatch: 0 },
  'inventree-effects/2': { apiVersion: 570, series: '1.7', minPatch: 8 },
}

/** What `GET /api/` says a server runs. */
export interface InventreeVersion {
  apiVersion: number
  /** The release, such as `1.7.8`; a development build's has more text. */
  version: string
}

function supportedBy(capability: string) {
  return Object.hasOwn(SUPPORTED, capability) ? SUPPORTED[capability] : undefined
}

/** Whether a capability may write to this server. Anything but a plain release is unsupported. */
export function inventreeSupported(capability: string, server: InventreeVersion) {
  const supported = supportedBy(capability)
  const release = /^(\d+\.\d+)\.(\d+)$/.exec(server.version)
  if (!supported || !release) {
    return false
  }
  const [, series, patch] = release
  return (
    server.apiVersion === supported.apiVersion &&
    series === supported.series &&
    Number(patch) >= supported.minPatch
  )
}

/** The supported releases in words, or null for a capability that writes to no server. */
export function supportedInventreeText(capability: string) {
  const supported = supportedBy(capability)
  if (!supported) {
    return null
  }
  const { series, minPatch } = supported
  return `InvenTree ${series}.${minPatch} or later in ${series}`
}
