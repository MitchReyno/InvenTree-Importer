import { describe, expect, it } from 'vitest'
import type { ApprovalTarget } from '#/header/approval-target'
import { waitingFor, waitReason } from './runner-waits'

const writesTo: ApprovalTarget = {
  writes: 'designated_server',
  label: 'Bench',
  writer: 'importer',
  stockDetails: true,
  purchaseOrders: false,
}
const capability = 'inventree-effects/2'

describe('why nothing is sent while the runner’s check doesn’t pass', () => {
  it('names what waits, and what ends the wait', () => {
    const why = (waits: 'round' | 'request' | 'files') =>
      waitReason('writer_identity_changed', { waits, writesTo, capability })

    expect(why('round')).toBe(
      'The runner’s InvenTree token didn’t identify as importer, so nothing is sent. The round starts once the runner is restarted with importer’s token.',
    )
    expect(why('request')).toMatch(/The request starts once the runner is restarted/)
    expect(why('files')).toMatch(/They are sent once the runner is restarted/)
  })

  it('says which versions a plan needs, where the plan is known', () => {
    const why = (of?: typeof capability) =>
      waitReason('server_version_unsupported', { waits: 'files', writesTo, capability: of })

    expect(why(capability)).toMatch(
      /runs a version these files can’t be sent to, so nothing is sent\. It needs InvenTree 1\.7\.8 .*\. The runner keeps checking and sends them once .* runs a supported version\.$/,
    )
    expect(why()).not.toMatch(/It needs/)
  })

  it.each([
    [
      'server_version_unreadable',
      'server version check',
      /which version .* once the check passes\.$/,
    ],
    ['writer_identity_unreadable', 'writer check', /whose token it holds.*the runner restarts\.$/],
  ] as const)('of %s gives the causes', (reason, check, why) => {
    expect(waitReason(reason, { waits: 'round', writesTo, capability })).toMatch(why)
    expect(waitingFor(reason)).toBe(check)
  })

  it('names the writer by what they are where the connection isn’t read', () => {
    const why = waitReason('writer_identity_changed', { waits: 'round', capability })
    expect(why).toMatch(/didn’t identify as the designated writer/)
  })
})
