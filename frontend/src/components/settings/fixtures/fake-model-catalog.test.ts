import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { fakeModelCatalog } from './fake-model-catalog'

describe('the fixture’s model catalogue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A read of the lists, which the fixture answers after a moment. */
  async function lists(catalog: ReturnType<typeof fakeModelCatalog>) {
    const read = catalog.modelCatalog()
    await vi.advanceTimersByTimeAsync(120)
    return read
  }

  test('a refresh shows the provider’s list as reading and answers with no mark', async () => {
    const catalog = fakeModelCatalog('current')
    const before = (await lists(catalog)).codex

    const receipt = await catalog.refreshModelCatalog({ provider: 'codex' })

    expect(receipt).toEqual({
      provider: 'codex',
      authentication: before.authentication,
      stale_sign_in: false,
    })
    const after = await lists(catalog)
    expect(after.codex).toMatchObject({ state: 'reading', read_underway: true })
    expect(after.claude.read_underway).toBe(false)
  })

  test.each(['current', 'setup_token'] as const)(
    'a published key list in the %s fixture is current, then the read lands the key’s list',
    async (fixtureState) => {
      const catalog = fakeModelCatalog(fixtureState)
      const checked = (await lists(catalog)).claude.models.slice(0, 2)

      catalog.published('claude', 'api_key', checked, '2026-12-21T01:00:00.000Z')
      const shown = (await lists(catalog)).claude
      expect(shown).toMatchObject({ state: 'current', source: 'api', authentication: 'api_key' })
      expect(shown.models).toEqual(checked)
      expect(shown.read_at).toBe('2026-12-21T01:00:00.000Z')

      // The save's read lands a list for the same key, from the API.
      await vi.advanceTimersByTimeAsync(60_000)
      expect((await lists(catalog)).claude).toMatchObject({
        state: 'current',
        authentication: 'api_key',
        source: 'api',
        read_underway: false,
        builtin: false,
      })
    },
  )

  test('a list from an earlier sign-in keeps its mark while it is read again', async () => {
    const catalog = fakeModelCatalog('stale')

    const receipt = await catalog.refreshModelCatalog({ provider: 'claude' })

    expect(receipt.stale_sign_in).toBe(true)
    expect((await lists(catalog)).claude).toMatchObject({
      state: 'stale_sign_in',
      read_underway: true,
    })
  })
})
