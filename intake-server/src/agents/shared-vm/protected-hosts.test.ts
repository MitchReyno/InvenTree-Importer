import { assert, describe, test } from 'vitest'
import { bridgeProtectedHosts, MAX_PROTECTED_HOSTS, protectedHosts } from './protected-hosts.ts'

describe('protected-hosts', () => {
  test('protected hosts come from every configured origin in a standard form, without non-public literals', () => {
    assert.deepEqual(
      protectedHosts(
        [
          'http://127.0.0.1:4330',
          'https://Bench.Tailnet.TS.net',
          'https://inventory.example.com.',
          'https://inventory.internal:8443',
          'https://[2606:4700::1]',
          'https://203.0.113.10',
          'https://bücher.example',
          'https://[::ffff:1.1.1.1]',
        ].join(','),
      ),
      [
        '2606:4700::1',
        '::ffff:101:101',
        'bench.tailnet.ts.net',
        'inventory.example.com',
        'inventory.internal',
        'xn--bcher-kva.example',
      ],
    )
  })

  test('bare localhost is dropped; dotted localhost names are kept for the guest to classify', () => {
    assert.deepEqual(protectedHosts('http://localhost:8000,http://inventree.localhost'), [
      'inventree.localhost',
    ])
  })

  test('an origin that cannot be represented is refused, never dropped', () => {
    for (const origins of [
      '',
      ' , ',
      'not a url',
      'ftp://inventory.example.com',
      'https://inventree',
      'https://inventory_example.com',
      'https:inventory.example.com',
      'https://user:secret@inventory.example.com',
      'https://inventory.example.com/api',
      'https://inventory.example.com/?q=1',
      'https://inventory.example.com?',
      'https://inventory.example.com#top',
      'https://\\inventory.example.com',
      'https://inventory.\texample.com',
      'https://inventory.example.com,,',
      ',https://inventory.example.com',
      'https://',
      `https://${['a'.repeat(63), 'a'.repeat(63), 'a'.repeat(63), 'a'.repeat(63)].join('.')}`,
    ]) {
      assert.throws(
        () => protectedHosts(origins),
        /session_agent_configuration_required/,
        String(origins),
      )
    }
  })

  test('more than 32 distinct protected hosts are refused', () => {
    const origins = Array.from({ length: 33 }, (_value, index) => `https://h${index}.example.com`)
    assert.throws(() => protectedHosts(origins.join(',')), /session_agent_configuration_required/)
  })

  test('non-public literals do not use the protected-host budget', () => {
    const publicNames = Array.from(
      { length: MAX_PROTECTED_HOSTS },
      (_value, index) => `https://h${index}.example.com`,
    )
    const origins = [
      ...publicNames,
      'http://127.0.0.1:4330',
      'http://10.0.0.5',
      'https://[fd00::1]',
      'https://[::ffff:7f00:1]',
    ]
    assert.strictEqual(protectedHosts(origins.join(',')).length, MAX_PROTECTED_HOSTS)
  })

  test('the VM tool worker requires its protected origins; other profiles ignore them', () => {
    assert.throws(
      () => bridgeProtectedHosts({}, 'shared-vm-agent/4'),
      /session_agent_configuration_required/,
    )
    assert.throws(
      () =>
        bridgeProtectedHosts(
          { INTAKE_AGENT_PROTECTED_ORIGINS: 'https://inventree' },
          'shared-vm-agent/4',
        ),
      /session_agent_configuration_required/,
    )
    assert.deepEqual(
      bridgeProtectedHosts(
        { INTAKE_AGENT_PROTECTED_ORIGINS: 'http://127.0.0.1:4330,https://inventory.example.com' },
        'shared-vm-agent/4',
      ),
      ['inventory.example.com'],
    )
    assert.deepEqual(bridgeProtectedHosts({}, 'shared-vm-agent/1'), [])
    assert.deepEqual(bridgeProtectedHosts({}, 'synthetic-session/1'), [])
  })
})
