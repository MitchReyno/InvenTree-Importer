import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentsClient, captureClient, IntakeRequestError } from '@invimport/contracts/client'
import { captureSnapshot, TEST_IDS } from '@invimport/contracts/testing'
import { PAGE_PROBLEM, pageClient, pageData } from './page-client'

const batch = captureSnapshot()

let logged: string[] = []

beforeEach(() => {
  logged = []
  vi.spyOn(console, 'error').mockImplementation((line) => void logged.push(String(line)))
})

afterEach(() => vi.restoreAllMocks())

it('answers a read with what the page gives', async () => {
  const client = pageClient(captureClient, { read: async () => batch })

  await expect(client.read(batch.id)).resolves.toEqual(batch)
  expect(logged).toEqual([])
})

it('has only the methods the page answers', () => {
  expect(Object.keys(pageClient(captureClient, { read: async () => batch }))).toEqual(['read'])
})

it('refuses a reply its contract does not take, and names the field', async () => {
  const client = pageClient(captureClient, { read: async () => ({ ...batch, revision: 'seven' }) })

  await expect(client.read(batch.id)).rejects.toThrow()
  expect(logged).toEqual([
    expect.stringMatching(`^${PAGE_PROBLEM}: read: CaptureSnapshot /revision`),
  ])
})

it('refuses a bad reply to a command by the command’s own contract', async () => {
  const pause = async (_batchId: string, paused: boolean) => ({ batch_id: 'the batch', paused })

  const client = pageClient(agentsClient, { pause })

  await expect(client.pause(TEST_IDS.batch, true)).rejects.toThrow()
  expect(logged).toEqual([expect.stringMatching(`^${PAGE_PROBLEM}: pause: AgentPause /batch_id`)])
})

it('refuses a request its contract does not take, before the page answers', async () => {
  const pause = vi.fn(async (batch_id: string, paused: boolean) => ({ batch_id, paused }))
  const client = pageClient(agentsClient, { pause })

  await expect(client.pause(TEST_IDS.batch, 'yes' as never)).rejects.toThrow()
  expect(pause).not.toHaveBeenCalled()
  expect(logged).toEqual([expect.stringMatching(`^${PAGE_PROBLEM}: pause: `)])
})

it('passes on what the page throws, as the server’s own refusal', async () => {
  const refusal = new IntakeRequestError(412, 'revision_conflict')
  const client = pageClient(captureClient, {
    read: async () => {
      throw refusal
    },
  })

  await expect(client.read(batch.id)).rejects.toBe(refusal)
  expect(logged).toEqual([])
})

it('checks data a page hands straight to a component', () => {
  expect(pageData('CaptureSnapshot', batch)).toBe(batch)
  expect(() => pageData('CaptureSnapshot', { ...batch, lots: undefined })).toThrow(
    `${PAGE_PROBLEM}: CaptureSnapshot /lots`,
  )
})
