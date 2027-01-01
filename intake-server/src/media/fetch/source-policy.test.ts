import { assert, describe, expect, test, vi } from 'vitest'
import { log } from '#/events/log.ts'
import {
  canonicalSourceUrl,
  pinSource,
  protectedOrigins,
  publicSourceAddress,
  type SourceAddress,
} from './source-policy.ts'

const URL_ = 'https://maker.example/datasheet.pdf'
const PROTECTED = ['https://inventory.example']
const PUBLIC: SourceAddress = { address: '8.8.8.8', family: 4 }
const resolver =
  (hosts: Record<string, SourceAddress[]> = {}) =>
  async (hostname: string) =>
    hosts[hostname] ?? [
      hostname === 'inventory.example' ? { address: '8.8.4.4', family: 4 as const } : PUBLIC,
    ]

describe('source-policy', () => {
  test('an address off the public internet is refused however it is written', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '169.254.169.254',
      '172.16.2.3',
      '192.168.1.10',
      '100.100.100.100',
      '192.0.2.1',
      '198.18.0.1',
      '224.1.2.3',
      '0.0.0.0',
      '::',
      '::1',
      'fc00::1',
      'fe80::1',
      '2001:db8::1',
      '::ffff:127.0.0.1',
      '::ffff:192.168.1.1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
      '::127.0.0.1',
      '::a00:1',
      '4000::1',
      '127.1',
      '2130706433',
      'fe80::1%lo0',
    ]) {
      assert.throws(() => publicSourceAddress(address), 'datasheet_address_refused', address)
    }
    assert.deepEqual(publicSourceAddress('::ffff:8.8.8.8'), PUBLIC)
    assert.strictEqual(publicSourceAddress('2606:4700:4700::1111').family, 6)
  })

  test('credentials, other ports and other schemes are refused, and a fragment dropped', () => {
    for (const url of [
      'https://user:secret@maker.example/a.pdf',
      'https://maker.example:444/a.pdf',
      'file:///etc/passwd',
      'https://maker.example/a b.pdf',
      'not an address',
      `https://maker.example/${'a'.repeat(2048)}`,
    ]) {
      assert.throws(() => canonicalSourceUrl(url), 'datasheet_address_refused', url)
    }
    assert.strictEqual(canonicalSourceUrl(`${URL_}?rev=2#page=3`).href, `${URL_}?rev=2`)
    assert.strictEqual(
      canonicalSourceUrl('http://maker.example:80/a').href,
      'http://maker.example/a',
    )
  })

  test('a public host is pinned to one address it resolved to', async () => {
    const { url, address } = await pinSource(URL_, PROTECTED, resolver())

    assert.deepEqual([url.href, address], [URL_, PUBLIC])
  })

  test('one private answer among public ones refuses the host', async () => {
    const hosts = { 'maker.example': [PUBLIC, { address: '127.0.0.1', family: 4 as const }] }

    await expect(pinSource(URL_, PROTECTED, resolver(hosts))).rejects.toMatchObject({
      code: 'datasheet_address_refused',
    })
  })

  test('a private address written into the URL is refused without a lookup', async () => {
    for (const host of ['127.0.0.1', '2130706433', '0x7f.1', '[::1]', '[::ffff:10.0.0.1]']) {
      await expect(pinSource(`http://${host}/a.pdf`, [], resolver())).rejects.toMatchObject({
        code: 'datasheet_address_refused',
      })
    }
  })

  test('a protected server is refused by its name, a trailing dot, or its address', async () => {
    const alias = { 'maker.example': [{ address: '8.8.4.4', family: 4 as const }] }

    for (const url of [
      'https://inventory.example/a.pdf',
      'https://INVENTORY.example./a.pdf',
      URL_,
    ]) {
      await expect(pinSource(url, PROTECTED, resolver(alias))).rejects.toMatchObject({
        code: 'datasheet_address_refused',
      })
    }
  })

  test('a protected server is refused by name before its name is looked up', async () => {
    const looked: string[] = []
    const resolve = async (hostname: string) => {
      looked.push(hostname)
      return [PUBLIC]
    }
    await expect(
      pinSource('https://inventory.example/a.pdf', PROTECTED, resolve),
    ).rejects.toMatchObject({ code: 'datasheet_address_refused' })
    assert.deepEqual(looked, [])
  })

  test('a host with no answer is unreachable, and a protected one that can’t be compared is named in the log', async () => {
    const failing = (failed: string) => async (hostname: string) => {
      if (hostname === failed) {
        throw new Error('ENOTFOUND')
      }
      return [PUBLIC]
    }

    const warned = vi.spyOn(log, 'warn').mockImplementation(() => {})

    for (const [resolve, code] of [
      [resolver({ 'maker.example': [] }), 'datasheet_unreachable'],
      [failing('maker.example'), 'datasheet_unreachable'],
      [resolver({ 'inventory.example': [] }), 'datasheet_check_failed'],
      [failing('inventory.example'), 'datasheet_check_failed'],
    ] as const) {
      await expect(pinSource(URL_, PROTECTED, resolve)).rejects.toMatchObject({ code })
    }
    expect(warned.mock.calls.map(([record]) => record)).toEqual(
      Array.from({ length: 2 }, () =>
        expect.objectContaining({
          event: 'datasheet_protected_host_unresolved',
          host: 'inventory.example',
        }),
      ),
    )
  })

  test('the app and its InvenTree are always protected', () => {
    const env = {
      INTAKE_READ_ORIGIN: 'https://inventory.example',
      INTAKE_PUBLIC_ORIGINS: 'https://a.example, https://b.example',
    }

    assert.deepEqual(protectedOrigins(env, 'http://127.0.0.1:4310'), [
      'http://127.0.0.1:4310',
      'https://inventory.example',
      'https://a.example',
      'https://b.example',
    ])
    assert.deepEqual(protectedOrigins({}, 'http://127.0.0.1:4310'), ['http://127.0.0.1:4310'])
  })
})
