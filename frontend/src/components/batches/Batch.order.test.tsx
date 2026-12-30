import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { a } from '#/test/operator-review'
import { LEAD, liveBatchServer, openLiveBatch, ROUND, settle } from '#/test/live-batch'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const reviewChanged = () => screen.queryAllByText(/operator review is unavailable or changed/)

const elsewhere = () => screen.queryAllByText(/changed in another client/)

const instructions = () => screen.getByLabelText(/Instructions for the whole batch/)

/** The batch page at rest on its address, its live updates connected. */
async function open(path: string) {
  const server = liveBatchServer()
  const page = openLiveBatch(server, path)
  await settle()
  page.connect()
  await settle(200)
  return { server, page }
}

test('Processing takes the lots Examine forms while it is open', async () => {
  const { server } = await open('processing/overview')
  expect(screen.getAllByText(/3 lots/)[0]).toBeInTheDocument()

  await act(async () => server.agentAddsLot())
  await settle(200)
  expect(reviewChanged()).toEqual([])
  expect(screen.getAllByText(/4 lots/)[0]).toBeInTheDocument()
})

test('Processing shows new lots over an unsaved draft, then follows once it is discarded', async () => {
  const { server } = await open('processing/overview')
  fireEvent.change(instructions(), { target: { value: 'Count the reels' } })
  await act(async () => server.agentAddsLot())
  await settle(200)
  expect(instructions()).toHaveValue('Count the reels')
  expect(reviewChanged()).toEqual([])
  expect(screen.getAllByText(/4 lots/)[0]).toBeInTheDocument()

  // The draft still names the revision it was made on, so the server refuses it.
  fireEvent.click(screen.getByRole('button', { name: 'Save instructions' }))
  await settle(200)
  expect(screen.getByText(/The batch changed since these instructions were loaded/)).toBeVisible()
  expect(instructions()).toHaveValue('Count the reels')

  fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
  await settle(200)
  fireEvent.change(instructions(), { target: { value: 'Count the bags' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save instructions' }))
  await settle(200)
  expect(server.text()).toBe('Count the bags')
  expect(screen.getAllByText(/4 lots/)[0]).toBeInTheDocument()
})

test('Capture is read again when another read is first to see a change', async () => {
  const { server, page } = await open('processing/overview')
  act(() => server.disconnect())
  // Losing the channel reads everything once; only the polls go on after that.
  await settle(5000)
  server.agentAddsLot()
  // The review is polled while live updates are down; Capture isn't.
  await settle(2500)
  expect(screen.getAllByText(/4 lots/)[0]).toBeInTheDocument()
  expect(reviewChanged()).toEqual([])
  page.unmount()
})

test('a save whose reply lands after the reads it caused is not called another client’s', async () => {
  const { server } = await open(`review/lots/${a}`)
  fireEvent.click(screen.getByRole('button', { name: 'Edit lot values' }))
  fireEvent.change(screen.getByLabelText('Exact pieces'), { target: { value: '40' } })
  server.hold(true)
  fireEvent.click(screen.getByRole('button', { name: 'Save lot values' }))
  await settle(200)
  for (const read of ['manual', 'review', 'capture'] as const) {
    server.land(read)
    await settle()
    expect(elsewhere(), read).toEqual([])
    expect(reviewChanged(), read).toEqual([])
  }
  server.land('save')
  await settle()
  server.hold(false)
  server.landAll()
  await settle(200)
  expect(elsewhere()).toEqual([])
  expect(reviewChanged()).toEqual([])
})

test('a setting saved in Capture whose reply is late is not called an unavailable review', async () => {
  const { server } = await open('capture')
  const field = screen.getByRole('textbox', { name: 'Custom instructions' })
  server.hold('save')
  fireEvent.change(field, { target: { value: 'Count the reels' } })
  fireEvent.blur(field)
  await settle(3000)
  expect(server.held().map((item) => item.name)).toEqual(['save'])
  expect(reviewChanged()).toEqual([])

  // Instructions are answered without the batch, which Capture then reads back.
  server.hold('capture')
  server.land('save')
  await settle(200)
  expect(server.held('capture')).not.toEqual([])
  expect(reviewChanged()).toEqual([])

  server.hold(false)
  server.landAll()
  await settle(3000)
  expect(server.text()).toBe('Count the reels')
  expect(reviewChanged()).toEqual([])
})

test('nothing can be typed into a lot while its save is unanswered', async () => {
  const { server } = await open(`review/lots/${a}`)
  fireEvent.click(screen.getByRole('button', { name: 'Edit lot values' }))
  fireEvent.change(screen.getByLabelText('Exact pieces'), { target: { value: '40' } })
  server.hold('save')
  fireEvent.click(screen.getByRole('button', { name: 'Save lot values' }))
  await settle(200)
  expect(screen.getByLabelText('Exact pieces')).toHaveValue('40')
  expect(screen.getByLabelText('Exact pieces')).toBeDisabled()
})

test('a save answered after a later change was read leaves the later one on screen', async () => {
  const { server } = await open(`review/lots/${a}`)
  fireEvent.click(screen.getByRole('button', { name: 'Edit lot values' }))
  fireEvent.change(screen.getByLabelText('Exact pieces'), { target: { value: '40' } })
  server.hold('save')
  fireEvent.click(screen.getByRole('button', { name: 'Save lot values' }))
  await settle()
  await act(async () => server.agentAddsLot())
  await settle(200)
  expect(server.held().map((item) => item.name)).toEqual(['save'])

  const reads = vi.mocked(server.clients.capture.read).mock.calls.length
  server.land('save')
  await settle()
  expect(server.clients.capture.read).toHaveBeenCalledTimes(reads)
  expect(screen.getAllByText('4 lots')[0]).toBeInTheDocument()
  expect(server.quantityOf(a)).toBe('40')
})

test('Review keeps its selection while a command for it is unanswered', async () => {
  const { server } = await open('review/lots')
  const answer = deferred<never>()
  server.clients.manual.review = vi.fn(() => answer.promise)

  const select = () => screen.getByRole('checkbox', { name: 'Select Packet A' })

  fireEvent.click(select())
  fireEvent.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
  await act(async () => server.agentAddsLot())
  await settle(200)
  expect(select()).toBeChecked()

  await act(async () => answer.reject(new Error('server_unreachable')))
  await settle(200)
  expect(screen.getAllByText('4 lots')[0]).toBeInTheDocument()
})

test('a change made elsewhere under a Review draft is announced, and the draft kept', async () => {
  const { server } = await open(`review/lots/${a}`)
  fireEvent.click(screen.getByRole('button', { name: 'Edit lot values' }))
  fireEvent.change(screen.getByLabelText('Exact pieces'), { target: { value: '40' } })
  await act(async () => server.agentAddsLot())
  await settle(200)
  expect(elsewhere()).not.toEqual([])
  expect(screen.getByLabelText('Exact pieces')).toHaveValue('40')
})

test('a round being approved is not called unavailable when Capture recovers meanwhile', async () => {
  const server = liveBatchServer()
  server.prepare()
  const page = openLiveBatch(server, 'changes/ready')
  await settle()
  page.connect()
  await settle(200)
  server.hold(true)
  fireEvent.click(screen.getByRole('button', { name: /^Approve 1 lot/ }))
  await settle()
  // Capture's read of a change made elsewhere fails, so it is retried every few seconds.
  await act(async () => server.agentAddsLot())
  await settle(200)
  server.land('capture', 'fail')
  await settle()
  expect(screen.getByText(/Couldn’t load the latest values/)).toBeInTheDocument()
  await settle(6000)
  server.land('capture')
  await settle()
  // Everything read so far is from before the approval.
  while (server.held('manual').length) {
    server.land('manual')
    await settle()
  }
  server.land('approve')
  await settle()
  expect(location.hash).toContain(ROUND)
  expect(screen.queryByText(/That approval round is unavailable/)).not.toBeInTheDocument()

  server.hold(false)
  server.landAll()
  await settle(6000)
  expect(screen.queryByText(/That approval round is unavailable/)).not.toBeInTheDocument()
})

test('Capture counts no lots for a photo of a split lot until the review says which', async () => {
  const server = liveBatchServer()
  server.hold(true)
  openLiveBatch(server, 'capture')
  await settle()
  server.land('capture')
  await settle()
  expect(screen.getAllByText(/split-bag/)[0]).toBeInTheDocument()
  expect(screen.queryByText(/0 lots/)).not.toBeInTheDocument()
  server.land('review')
  await settle()
  expect(screen.getAllByText(/1 lot/)[0]).toBeInTheDocument()
})

test('Examine lists a new lot while a reading is unsaved, and keeps the correction', async () => {
  const { server } = await open('processing/examine')

  const formed = () => within(screen.getByLabelText('Lots formed'))

  fireEvent.click(screen.getByRole('button', { name: 'Edit readings' }))

  const marking = () => screen.getByLabelText('Marking 1 for Label of Packet A')

  fireEvent.change(marking(), { target: { value: '100R' } })
  await act(async () => server.agentAddsLot())
  await settle(200)
  expect(formed().getByLabelText('Lot Agent lot 4')).toBeInTheDocument()
  expect(marking()).toHaveValue('100R')
})

test('a correction left unsaved outlives the batch being archived elsewhere', async () => {
  const { server } = await open('processing/examine')
  fireEvent.click(screen.getByRole('button', { name: 'Edit readings' }))

  const marking = () => screen.getByLabelText('Marking 1 for Label of Packet A')

  fireEvent.change(marking(), { target: { value: '100R' } })
  await act(async () => server.archivedElsewhere(true))
  await settle(200)
  expect(screen.getByText(/read-only while this batch is archived/)).toBeInTheDocument()
  expect(marking()).toHaveValue('100R')
  expect(marking()).toBeDisabled()

  await act(async () => server.archivedElsewhere(false))
  await settle(200)
  expect(marking()).toHaveValue('100R')
  expect(marking()).toBeEnabled()
})

test('instructions left unsaved can be discarded once the batch is archived elsewhere', async () => {
  const { server } = await open('processing/overview')
  fireEvent.change(instructions(), { target: { value: 'Count the reels' } })
  await act(async () => server.archivedElsewhere(true))
  await settle(200)
  expect(instructions()).toHaveValue('Count the reels')

  // What is unsaved keeps the batch from being resumed here.
  const resume = () => screen.getByRole('button', { name: 'Resume archived batch' })

  expect(resume()).toBeDisabled()

  fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
  await settle(200)
  expect(instructions()).toHaveValue('')
  expect(resume()).toBeEnabled()
})

test.each([
  ['capture', /Batch unavailable|Couldn’t load the latest values/],
  ['review', /operator review is unavailable/],
] as const)(
  'a first %s read that fails says so, and is read again until it works',
  async (name, notice) => {
    const server = liveBatchServer()
    server.hold(true)
    const page = openLiveBatch(server, 'capture')
    await settle()
    page.connect()
    await settle(200)
    while (server.held(name).length) {
      server.land(name, 'fail')
      await settle()
    }
    server.landAll()
    await settle(200)
    expect(screen.getAllByText(notice)[0]).toBeInTheDocument()

    server.hold(false)
    await settle(6000)
    expect(screen.queryAllByText(notice)).toEqual([])
    expect(screen.getByRole('textbox', { name: 'Custom instructions' })).toBeInTheDocument()

    // Once it works nothing is read again without a hint.
    const { capture, operator } = server.clients
    const reads = [vi.mocked(capture.read), vi.mocked(operator.read)]
    const before = reads.map((read) => read.mock.calls.length)
    await settle(12_000)
    expect(reads.map((read) => read.mock.calls.length)).toEqual(before)
  },
)

test('Changes keeps the round shown when Capture recovers at a newer batch', async () => {
  const server = liveBatchServer()
  server.prepare()
  const page = openLiveBatch(server, 'changes/ready')
  await settle()
  page.connect()
  await settle(200)
  server.hold('capture')
  await act(async () => server.agentAddsLot())
  await settle(200)
  server.land('capture', 'fail')
  server.hold(false)
  await settle(6000)
  expect(screen.queryByText(/Couldn’t load the latest values/)).not.toBeInTheDocument()
  expect(elsewhere()).not.toEqual([])
})

/** Types over Packet A's reading on Examine, without saving it. */
function correctReading(value: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Edit readings' }))
  fireEvent.change(screen.getByLabelText(/^Marking 1 for .*Packet A$/), { target: { value } })
}

test('a late read of an older batch never drops a correction begun since', async () => {
  const { server, page } = await open('capture')
  const field = screen.getByRole('textbox', { name: 'Custom instructions' })
  server.hold('capture')
  fireEvent.change(field, { target: { value: 'Count the reels' } })
  fireEvent.blur(field)
  await settle(3000)
  const late = server.held('capture').length
  expect(late).toBeGreaterThan(0)

  server.hold(false)
  await act(async () => server.agentAddsLot())
  await settle(200)
  await page.go('processing/examine')
  await settle(200)
  correctReading('99 Packet A')
  server.landAll()
  await settle(200)
  expect(screen.getByLabelText(/^Marking 1 for .*Packet A$/)).toHaveValue('99 Packet A')
  expect(screen.getAllByText(/4 lots/)[0]).toBeInTheDocument()
})

test('an instruction save holds the guard until it is answered, and drops no draft begun meanwhile', async () => {
  const { server, page } = await open('processing/overview')
  server.hold('save')
  fireEvent.change(instructions(), { target: { value: 'Count the reels' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save instructions' }))
  await settle(1000)
  expect(instructions()).toHaveValue('Count the reels')
  expect(page.onDirtyChange).toHaveBeenLastCalledWith(true)

  // Past the guard, as a link opened from outside the app gets.
  await page.go('processing/examine')
  await settle(200)
  correctReading('99 Packet A')
  server.landAll()
  await settle(1000)
  expect(server.text()).toBe('Count the reels')
  expect(screen.getByLabelText(/^Marking 1 for .*Packet A$/)).toHaveValue('99 Packet A')
})

test('Processing never goes back to an older batch while the next review is read', async () => {
  const { server } = await open('processing/overview')
  fireEvent.change(instructions(), { target: { value: 'Count the reels' } })
  await act(async () => server.agentAddsLot())
  await settle(200)
  expect(screen.getAllByText(/4 lots/)[0]).toBeInTheDocument()

  server.hold('review')
  await act(async () => server.agentAddsLot())
  await settle(200)
  expect(server.held('review')).not.toEqual([])
  expect(screen.queryAllByText(/3 lots/)).toEqual([])
  expect(screen.getAllByText(/4 lots/)[0]).toBeInTheDocument()

  server.hold(false)
  server.landAll()
  await settle(200)
  expect(screen.getAllByText(/5 lots/)[0]).toBeInTheDocument()
  expect(instructions()).toHaveValue('Count the reels')
})

test('a failed first read of Review’s lots is tried again by itself', async () => {
  const server = liveBatchServer()
  server.hold('manual')
  const page = openLiveBatch(server, `review/lots/${a}`)
  await settle()
  page.connect()
  await settle(200)
  while (server.held('manual').length) {
    server.land('manual', 'fail')
    await settle()
  }
  expect(screen.queryByRole('button', { name: 'Edit lot values' })).toBeNull()
  server.hold(false)
  await settle(6000)
  expect(screen.getByRole('button', { name: 'Edit lot values' })).toBeEnabled()
})

test('a change held back in Capture is announced even before any review was read', async () => {
  const server = liveBatchServer()
  server.hold('review')
  const page = openLiveBatch(server, 'capture')
  await settle()
  page.connect()
  await settle(200)
  fireEvent.change(screen.getByLabelText('Batch title'), { target: { value: '' } })
  await settle(200)
  await act(async () => server.agentAddsLot())
  await settle(200)
  server.hold(false)
  server.landAll()
  await settle(200)
  expect(screen.getByLabelText('Batch title')).toHaveValue('')
  expect(reviewChanged()).toHaveLength(1)
})

const question = (number: number) =>
  screen.queryByRole('form', { name: `Session question: What is on shelf ${number}?` })

function answerQuestion(number: number, text: string) {
  const form = within(question(number)!)
  fireEvent.change(form.getByRole('textbox', { name: 'Your answer' }), { target: { value: text } })
  fireEvent.click(form.getByRole('button', { name: 'Send answer' }))
}

test('answering in a session drawer keeps it open and moves to the next question', async () => {
  const { server, page } = await open(`processing/examine?session=${LEAD}`)
  answerQuestion(1, 'Reels')
  await settle(200)
  expect(server.answers()).toEqual(['Reels'])
  expect(question(1)).toBeNull()
  expect(question(2)).toContainElement(document.activeElement as HTMLElement)
  expect(page.onDirtyChange).toHaveBeenLastCalledWith(false)

  answerQuestion(2, 'Bags')
  await settle(200)
  expect(server.answers()).toEqual(['Reels', 'Bags'])
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(within(screen.getByRole('dialog')).queryAllByText(/superseded/)).toEqual([])
})

test('a late answer never drops a correction begun since', async () => {
  const { server, page } = await open(`processing/examine?session=${LEAD}`)
  server.hold('save')
  answerQuestion(1, 'Reels')
  await settle(200)
  await page.go('processing/examine')
  await settle(200)
  correctReading('99 Packet A')
  server.landAll()
  await settle(1000)
  expect(screen.getByLabelText(/^Marking 1 for .*Packet A$/)).toHaveValue('99 Packet A')
})

test('a saved correction holds the guard until it is answered', async () => {
  const { server, page } = await open('processing/examine')
  correctReading('99 Packet A')
  server.hold('save')
  fireEvent.click(screen.getByRole('button', { name: /^Save readings for .*Packet A$/ }))
  await settle(1000)
  expect(server.markingOf(a)).toBe('99 Packet A')
  expect(page.onDirtyChange).toHaveBeenLastCalledWith(true)
  server.landAll()
  await settle(200)
  expect(page.onDirtyChange).toHaveBeenLastCalledWith(false)
})

test('a discard asked for in Review leaves a correction begun in Examine since, and its revision', async () => {
  const { server, page } = await open(`review/lots/${a}`)
  fireEvent.click(screen.getByRole('button', { name: 'Edit lot values' }))
  fireEvent.change(screen.getByLabelText('Exact pieces'), { target: { value: '40' } })
  await act(async () => server.agentAddsLot())
  await settle(200)
  const made = server.revision()
  server.hold('capture')
  fireEvent.click(screen.getByRole('button', { name: 'Discard local edits and load saved values' }))
  await act(async () => server.agentAddsLot())
  await settle(200)
  expect(server.held('capture')).not.toEqual([])

  await page.go('processing/examine')
  await settle(200)
  correctReading('99 Packet A')
  server.hold(false)
  server.landAll()
  await settle(200)
  expect(screen.getByLabelText(/^Marking 1 for .*Packet A$/)).toHaveValue('99 Packet A')
  fireEvent.click(screen.getByRole('button', { name: /^Save readings for .*Packet A$/ }))
  expect(server.clients.capture.edit).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ expected_revision: made }),
    expect.anything(),
  )
})

test('a discard asked for with nothing unsaved never drops a draft begun while it is read', async () => {
  const { server, page } = await open('processing/overview')
  server.hold('review')
  await act(async () => server.agentAddsLot())
  await settle(200)
  while (server.held('review').length) {
    server.land('review', 'fail')
    await settle()
  }
  server.hold('capture')
  fireEvent.click(screen.getByRole('button', { name: 'Discard local edits and load saved values' }))
  await settle(200)
  await page.go('processing/examine')
  await settle(200)
  correctReading('99 Packet A')
  server.hold(false)
  server.landAll()
  await settle(200)
  expect(screen.getByLabelText(/^Marking 1 for .*Packet A$/)).toHaveValue('99 Packet A')
})
