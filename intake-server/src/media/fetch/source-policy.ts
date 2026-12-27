import ipaddr from 'ipaddr.js'
import { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'
import { FetchRefusal, refuseFetch } from './fetch-refusal.ts'

const MAX_URL_BYTES = 2048
const MAX_DNS_ANSWERS = 16

export interface SourceAddress {
  address: string
  family: 4 | 6
}

export type SourceResolver = (hostname: string) => Promise<readonly SourceAddress[]>

/** An address to fetch and the one public IP address it was checked at. */
export interface PinnedSource {
  url: URL
  address: SourceAddress
}

/** The servers no fetch may reach, even at a public address: this app and its InvenTree. */
export function protectedOrigins(env: NodeJS.ProcessEnv, appOrigin: string) {
  const published = env.INTAKE_PUBLIC_ORIGINS?.split(',').map((origin) => origin.trim()) ?? []
  return [appOrigin, env.INTAKE_READ_ORIGIN, ...published].filter(
    (origin): origin is string => origin !== undefined && URL.canParse(origin),
  )
}

/**
 * The address as it is requested: `http` or `https` on its default port, with no credentials. A
 * fragment names a place inside the document, so it is dropped.
 */
export function canonicalSourceUrl(value: string): URL {
  if (
    Buffer.byteLength(value) > MAX_URL_BYTES ||
    /[\u0000-\u0020\u007f]/.test(value) ||
    !URL.canParse(value)
  ) {
    return refuseFetch('datasheet_address_refused')
  }
  const url = new URL(value)
  const web = url.protocol === 'https:' || url.protocol === 'http:'
  if (!web || url.username || url.password || url.port) {
    refuseFetch('datasheet_address_refused')
  }
  url.hash = ''
  return url
}

/** A host as it is compared: without an IPv6 literal's brackets or a trailing dot. */
function hostnameOf(url: URL) {
  return url.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase()
}

/** All of IPv6 given out for public use; `ipaddr.js` also calls some addresses outside it unicast. */
const PUBLIC_IPV6 = ipaddr.IPv6.parseCIDR('2000::/3')

/** Refuses every address that isn't on the public internet, in any form it can be written. */
export function publicSourceAddress(value: string): SourceAddress {
  if (!isIP(value) || value.includes('%')) {
    return refuseFetch('datasheet_address_refused')
  }
  const address = ipaddr.process(value)
  const allocated = address.kind() === 'ipv4' || address.match(PUBLIC_IPV6)
  if (address.range() !== 'unicast' || !allocated) {
    refuseFetch('datasheet_address_refused')
  }
  return { address: address.toString(), family: address.kind() === 'ipv4' ? 4 : 6 }
}

export const systemResolver: SourceResolver = async (hostname) => {
  const addresses = await lookup(hostname, { all: true, verbatim: true })
  return addresses.map(({ address, family }) => ({ address, family: family === 4 ? 4 : 6 }))
}

async function addressesOf(hostname: string, resolve: SourceResolver) {
  const literal = isIP(hostname)
  if (literal) {
    return [{ address: hostname, family: literal as 4 | 6 }]
  }
  const addresses = await resolve(hostname).catch((cause: unknown) => {
    throw new FetchRefusal('datasheet_unreachable', { cause })
  })
  if (!addresses.length) {
    refuseFetch('datasheet_unreachable')
  }
  if (addresses.length > MAX_DNS_ANSWERS) {
    refuseFetch('datasheet_address_refused')
  }
  return addresses
}

/**
 * The address checked and pinned: every IP address its host has must be public, and neither the
 * host nor any of those may belong to a protected server. The request then goes to the pinned IP
 * address, so a later DNS answer can't send it elsewhere.
 */
export async function pinSource(
  value: string,
  protectedOrigins: readonly string[],
  resolve: SourceResolver = systemResolver,
): Promise<PinnedSource> {
  const url = canonicalSourceUrl(value)
  const hostname = hostnameOf(url)
  const protectedHosts = new Set(protectedOrigins.map((origin) => hostnameOf(new URL(origin))))
  if (protectedHosts.has(hostname)) {
    refuseFetch('datasheet_address_refused')
  }
  const addresses = (await addressesOf(hostname, resolve)).map(({ address }) =>
    publicSourceAddress(address),
  )
  for (const host of protectedHosts) {
    for (const { address } of await addressesOf(host, resolve)) {
      const own = ipaddr.process(address).toString()
      if (addresses.some((item) => item.address === own)) {
        refuseFetch('datasheet_address_refused')
      }
    }
  }
  return { url, address: addresses[0] }
}
