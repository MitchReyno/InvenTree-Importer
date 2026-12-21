import { useState, type CSSProperties, type ReactNode } from 'react'
import styled from 'styled-components'
import { color, radius, space, type } from '#/theme/generated/tokens'
import { GlobalStyle } from '#/components/GlobalStyle'
import { CaptureActions } from '#/components/capture/CaptureActions'
import { Masthead } from '#/components/masthead/Masthead'
import { AiMark } from '#/components/ui/chips/AiMark'
import { AutosaveStatus, type AutosaveState } from '#/components/ui/status/AutosaveStatus'
import { AutoValueField, type AutoValue } from '#/forms/AutoValueField'
import { Banner } from '#/components/ui/status/Banner'
import { BulkBar } from '#/components/ui/display/BulkBar'
import { Button } from '#/components/ui/inputs/Button'
import { ChangeSummary } from '#/components/ui/display/ChangeSummary'
import { CompareTable } from '#/components/ui/display/CompareTable'
import { DataTable } from '#/components/ui/display/DataTable'
import { DESCRIPTION_LIMIT, DescriptionField } from '#/components/ui/inputs/DescriptionField'
import { Dialog } from '#/components/ui/overlays/Dialog'
import { DisabledFeature } from '#/components/ui/status/DisabledFeature'
import { EvidenceGroup } from '#/components/ui/evidence/EvidenceGroup'
import { EvidenceGrid, EvidenceTile } from '#/components/ui/evidence/EvidenceTile'
import { PhotoStage } from '#/components/ui/evidence/PhotoStage'
import { RegionChip } from '#/components/ui/evidence/RegionChip'
import { tileFit } from '#/media/photo-frame'
import { ITEM_ROW_THUMB } from '#/components/ui/display/ItemRow'
import { FilterChips } from '#/components/ui/inputs/FilterChips'
import { HelpButton } from '#/components/ui/overlays/HelpButton'
import { ShortcutsButton } from '#/components/ui/overlays/ShortcutsButton'
import { IconButton } from '#/components/ui/inputs/IconButton'
import { MenuIcon, SettingsIcon } from '#/components/ui/foundations/icons'
import { KeyValue } from '#/components/ui/display/KeyValue'
import { Kbd } from '#/components/ui/foundations/Kbd'
import { NeedsYou } from '#/components/ui/status/NeedsYou'
import { NumberStepper } from '#/components/ui/inputs/NumberStepper'
import { OptionRow } from '#/forms/OptionRow'
import { Popover } from '#/components/ui/overlays/Popover'
import { Count, Pill, type PillStatus, type PillTone } from '#/components/ui/status/Pill'
import { ProblemList } from '#/components/ui/status/ProblemCard'
import { ProgressSegments } from '#/components/ui/status/ProgressSegments'
import { Skeleton, Spinner } from '#/components/ui/status/Loading'
import { QuestionCard } from '#/components/ui/panels/QuestionCard'
import { RecordChain } from '#/components/ui/display/RecordChain'
import { SegmentedControl } from '#/components/ui/inputs/SegmentedControl'
import { SessionChat } from '#/components/ui/panels/SessionChat'
import { SettingRow } from '#/components/ui/inputs/SettingRow'
import { SettingsNav } from '#/components/ui/display/SettingsNav'
import { SharedTagsInput, type SharedTags } from '#/forms/SharedTagsInput'
import { SourceChip } from '#/components/ui/chips/SourceChip'
import { ValueChip } from '#/components/ui/chips/ValueChip'
import { UndeterminedValue } from '#/components/ui/chips/UndeterminedValue'
import { ConfidenceMark } from '#/components/ui/chips/ConfidenceMark'
import { StatusTimeline } from '#/components/ui/status/StatusTimeline'
import { StatePill, WORK_STATE, type WorkState } from '#/components/ui/status/StatePill'
import { EventTime } from '#/components/ui/display/EventTime'
import { StickyFooter } from '#/components/ui/display/StickyFooter'
import { Switch } from '#/components/ui/inputs/Switch'
import { SubTabs, Tabs } from '#/components/ui/display/Tabs'
import { TextField } from '#/forms/TextField'
import { Toast } from '#/components/ui/overlays/Toast'
import { TreeView } from '#/components/ui/display/TreeView'
import { Panel, Small } from '#/components/ui/foundations/primitives'
import { ChoicePicker } from '#/forms/ChoicePicker'
import { Input, Label, Select } from '#/forms/inputs'

// A blank white page, the hardest ground for a focus ring on a preview.
const WHITE_PREVIEW =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='300'%3E%3Crect width='400' height='300' fill='white'/%3E%3C/svg%3E"

/** A synthetic photo of the given shape: a lit bench with a part in the middle. */
function standIn(width: number, height: number, hue: number) {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='${height}'><defs><linearGradient id='g' x2='1' y2='1'><stop offset='0' stop-color='hsl(${hue} 45% 70%)'/><stop offset='1' stop-color='hsl(${hue + 40} 35% 30%)'/></linearGradient></defs><rect width='100%' height='100%' fill='url(%23g)'/><rect x='30%' y='30%' width='40%' height='40%' rx='6' fill='hsl(${hue + 180} 30% 85%)'/></svg>`
  return {
    src: `data:image/svg+xml,${svg.replaceAll('<', '%3C').replaceAll('>', '%3E')}`,
    width,
    height,
  }
}

const PORTRAIT_PHOTO = standIn(300, 400, 30)
const LANDSCAPE_PHOTO = standIn(400, 300, 200)
const TUBE_REGION = standIn(60, 420, 120)
const LABEL_REGION = standIn(300, 200, 260)
const SLIP_REGION = standIn(544, 60, 0)

// Capture's justified rows: portrait and landscape photos, a tall receipt and a wide strip.
const ROW_FILES = [
  { name: 'IMG_4410.jpg', photo: standIn(300, 400, 30), ratio: 0.75 },
  { name: 'IMG_4411.jpg', photo: standIn(400, 300, 200), ratio: 4 / 3 },
  { name: 'receipt.pdf', photo: standIn(310, 800, 60), ratio: 0.75, kind: 'document', clamped: 'tall' },
  { name: 'IMG_4412.jpg', photo: standIn(300, 400, 330), ratio: 0.75 },
  { name: 'reel-label.jpg', photo: standIn(900, 250, 160), ratio: 2.4, clamped: 'wide' },
  { name: 'IMG_4413.jpg', photo: standIn(400, 300, 260), ratio: 4 / 3 },
  { name: 'IMG_4414.jpg', photo: standIn(300, 400, 100), ratio: 0.75 },
] as const

/** Owned browser fixture: every design-system component with synthetic data, no API. */
const GALLERY_LOCATIONS = [
  { value: 'default', label: 'Use batch default' },
  { value: 'drawer-4', label: 'Drawer 4 (#43)' },
  { value: 'bench-bin', label: 'Bench bin B2 (#51)' },
  { value: 'inspection', label: 'Incoming inspection drawer (#41)' },
  { value: 'reel-rack', label: 'Reel rack 3 (#58)' },
]

const statuses: [PillStatus, string][] = [
  ['ready', 'Ready'],
  ['exists', 'Exists'],
  ['needs-answer', 'Needs answer'],
  ['warning', '1 warning'],
  ['duplicate', 'Possible duplicate'],
  ['blocking', '2 blocking'],
  ['failed', 'Failed'],
  ['new', 'New'],
  ['processing', 'Processing'],
  ['update', 'Update'],
  ['running', 'Running'],
  ['excluded', 'Excluded'],
  ['queued', 'Queued'],
  ['deferred', 'Deferred'],
  ['draft', 'Draft'],
  ['edited', 'Edited'],
]

export function ComponentGallery() {
  const [view, setView] = useState('workspace')
  const [filter, setFilter] = useState('all')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [answer, setAnswer] = useState<string | undefined>()
  const [auto, setAuto] = useState<AutoValue>({ mode: 'auto' })
  const [galleryLocation, setGalleryLocation] = useState('drawer-4')
  const [counting, setCounting] = useState('counted')
  const [tags, setTags] = useState<SharedTags>({ manual: ['bench bag', 'SMD'], auto: true })
  const [sessions, setSessions] = useState(3)
  const [webPages, setWebPages] = useState(true)
  const [description, setDescription] = useState(
    'Interconnect manufacturer: USB, board-to-board and card-edge connectors',
  )
  const tones: PillTone[] = ['ok', 'warn', 'bad', 'info', 'acc', 'neutral', 'outline']
  const saveStates: AutosaveState[] = ['saved', 'saving', 'invalid', 'conflict', 'unconfirmed']

  return (
    <>
      <GlobalStyle />
      <Masthead
        breadcrumb={[{ label: 'Batches', href: '#' }, { label: 'Component gallery' }]}
        status={<Pill tone="acc">Fixture only</Pill>}
      />
      <Page>
        <Banner tone="info" action={<Button size="sm">Open</Button>}>
          Synthetic content for the component gallery. Nothing here reads or writes data.
        </Banner>

        <Section title="Actions">
          <CaptureActions
            mediaDisabled={false}
            noteDisabled={false}
            takePhotos={() => {}}
            addDocument={() => {}}
            writeNote={() => {}}
          />
          <Row>
            <Button variant="primary" icon="+">
              Add evidence
            </Button>
            <Button>Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="warn">Warn</Button>
            <Button variant="link">Link</Button>
            <Button size="sm">Small</Button>
            <Button size="lg" variant="primary">
              Approve 6 items and add to InvenTree
            </Button>
            <Button busy>Saving</Button>
            <Button disabledReason="Answer the open question first">Approve 3</Button>
            <span>
              Press <Kbd>J</Kbd> for next
            </span>
          </Row>
          <Row>
            <IconButton label="Settings" icon={<SettingsIcon />} href="#settings" />
            <IconButton label="Menu" icon={<MenuIcon />} />
            <span>Evidence</span>
            <HelpButton
              label="About groups"
              explanation="Group photos that belong together, such as the front and back of one packet. Groups are hints: one photo can still feed several lots."
            />
            <ShortcutsButton summary="J / K move · R mark reviewed · V view evidence">
              <li>
                <Kbd>J</Kbd>/<Kbd>K</Kbd> move
              </li>
              <li>
                <Kbd>R</Kbd> mark reviewed
              </li>
              <li>
                <Kbd>V</Kbd> view evidence
              </li>
            </ShortcutsButton>
          </Row>
          <Row>
            <Popover label="Needs you" align="start" trigger={<Button>2 need you</Button>}>
              <p>Is the loose bag 1N4148 diodes?</p>
            </Popover>
            <Button onClick={() => setDialogOpen(true)}>Merge lots…</Button>
            {dialogOpen && (
              <Dialog title="Merge 2 lots" onClose={() => setDialogOpen(false)}>
                <p>
                  10 kΩ resistor packets A and B become one lot of 880. Their evidence stays linked.
                </p>
              </Dialog>
            )}
          </Row>
        </Section>

        <Section title="Status">
          <Row>
            {tones.map((tone) => (
              <Pill key={tone} tone={tone}>
                {tone}
              </Pill>
            ))}
            <Count value={0} />
            <Count value={8} tone="warn" />
            <Count value={12} tone="ok" />
            <Count value={1200} tone="bad" />
          </Row>
          <Row>
            {statuses.map(([status, word]) => (
              <Pill key={status} status={status}>
                {word}
              </Pill>
            ))}
          </Row>
          <Row aria-label="Work states">
            {(Object.keys(WORK_STATE) as WorkState[]).map((state) => (
              <StatePill key={state} state={state} />
            ))}
          </Row>
          <Row aria-label="Event times">
            {/* Fixed instants, so the gallery draws the same on every run. */}
            <EventTime at="2026-11-20T21:09:15Z" now={Date.parse('2026-11-23T09:00:00Z')} />
            <EventTime at="2026-11-22T23:56:00Z" now={Date.parse('2026-11-23T09:00:00Z')} />
            <EventTime at="2025-11-20T21:09:00Z" now={Date.parse('2026-11-23T09:00:00Z')} />
          </Row>
          <Row>
            <SourceChip
              source="Packet label"
              certainty="Label and slip agree"
              field="Resistance"
              value="10 kΩ"
              why="Read “RES 10K 1%” from packet A’s label; packing slip line 1 says 10K too."
              evidence="Packet A · front, label crop. Also on: Packing slip 3381-22, line 1"
              onOpen={() => {}}
              onEdit={() => {}}
            />
            <SourceChip source="Datasheet" certainty="Matches datasheet" onOpen={() => {}} />
            <SourceChip
              source="Handwriting"
              certainty="Estimate"
              tone="likely"
              field="Quantity"
              value="200"
              why="Counted from the handwritten note on the bag."
              onOpen={() => {}}
            />
            <SourceChip
              source="Photo"
              certainty="Sources disagree"
              tone="conflict"
              onOpen={() => {}}
            />
            <SourceChip source="You" certainty="Your edit" tone="user" />
          </Row>
          <Row aria-label="Value chips">
            <ValueChip
              field="Resistance"
              value="10 kΩ"
              confidence="high"
              sources={{ count: 2, conflicting: 0 }}
              why="Read from packet A’s label; the packing slip says the same."
            />
            <ValueChip
              field="Packaging"
              value="Cut tape"
              confidence="low"
              sources={{ count: 0, conflicting: 0 }}
            />
            <ValueChip
              field="Category"
              value="Resistors"
              confidence="medium"
              sources={{ count: 3, conflicting: 2 }}
            />
            <ValueChip
              compact
              field="Quantity"
              value="500"
              confidence="medium"
              sources={{ count: 1, conflicting: 0 }}
            />
            <UndeterminedValue field="Date code" why="The code is scratched off." />
            <UndeterminedValue compact field="Date code" why="The code is scratched off." />
            <ConfidenceMark level="high" />
            <ConfidenceMark level="medium" />
            <ConfidenceMark level="low" />
          </Row>
          <Row>
            <AiMark size="sm" />
            <AiMark />
            <AiMark size="lg" />
            <AiMark size="sm">Ask Inventory about this match</AiMark>
            <b>
              <AiMark>Agent sessions</AiMark>
            </b>
          </Row>
          <Stack>
            <Banner tone="warn">2 questions need an answer before approval.</Banner>
            <Banner tone="bad">The last run failed. Retry from Added.</Banner>
            <Banner tone="ok">All 6 items were added.</Banner>
            <Banner tone="plain">Processing runs in the background.</Banner>
          </Stack>
          <ProblemList
            problems={[
              {
                id: 'w',
                severity: 'warning',
                title: 'Low certainty',
                summary: '1 lot',
                issues: [{ title: 'Caps', text: 'The value is read from a blurred label.' }],
              },
              {
                id: 'b',
                severity: 'blocking',
                title: 'Part not chosen',
                summary: '2 lots',
                issues: [
                  {
                    title: 'Resistor bag',
                    text: 'Two Parts match the label.',
                    actions: <Button size="sm">Choose Part</Button>,
                  },
                ],
              },
            ]}
          />
          <Row>
            <Spinner />
            <ProgressSegments
              steps={[
                { label: 'Examine', state: 'done' },
                { label: 'Research', state: 'working', fraction: 0.4 },
                { label: 'Images', state: 'waiting_for_you' },
              ]}
            />
            <Skeleton width="120px" height="16px" />
          </Row>
          {/* Every stage state, counted where a share is shown and uncounted otherwise. */}
          <ProgressSegments
            size="lg"
            steps={[
              { label: 'Examine', state: 'done' },
              { label: 'Research', state: 'working', fraction: 0.58 },
              { label: 'Images', state: 'paused', fraction: 0.75 },
              { label: 'Inventory', state: 'queued', fraction: 0 },
            ]}
          />
          <ProgressSegments
            size="lg"
            steps={[
              { label: 'Examine', state: 'waiting_for_you' },
              { label: 'Research', state: 'working' },
              { label: 'Images', state: 'failed' },
              { label: 'Inventory', state: 'not_started' },
            ]}
          />
        </Section>

        <Section title="Navigation">
          <Tabs
            label="Batch"
            current="review"
            items={[
              { id: 'capture', label: 'Capture', href: '#capture' },
              {
                id: 'processing',
                label: 'Processing',
                href: '#processing',
                status: 'running',
                count: { value: '3', label: '3 questions', tone: 'warn' },
              },
              {
                id: 'review',
                label: 'Review',
                href: '#review',
                count: { value: '8', label: '8 to check', tone: 'default' },
              },
              { id: 'changes', label: 'Changes', href: '#changes', disabled: true },
            ]}
          />
          <SubTabs
            label="Review views"
            current="lots"
            items={[
              {
                id: 'lots',
                label: 'Lots',
                href: '#lots',
                count: { value: '12', label: '12 lots', tone: 'default' },
              },
              { id: 'map', label: 'Map', href: '#map' },
              {
                id: 'records',
                label: 'Records',
                href: '#records',
                count: { value: '3', label: '3 to decide', tone: 'warn' },
              },
            ]}
          />
          <Row>
            <SegmentedControl
              label="View"
              value={view}
              onChange={setView}
              options={[
                { id: 'workspace', label: 'Workspace' },
                { id: 'table', label: 'Table' },
              ]}
            />
            <FilterChips
              label="Filter lots"
              value={filter}
              onChange={setFilter}
              options={[
                { id: 'all', label: 'All', count: 12 },
                { id: 'blocked', label: 'Blocked', count: 2 },
                { id: 'done', label: 'Done', count: 0 },
              ]}
            />
          </Row>
        </Section>

        <Section title="Settings">
          <Grid>
            <SettingsNav
              back={{ label: 'Mouser 3381-22 › Processing', href: '#' }}
              current="agents"
              sections={[
                { id: 'agents', label: 'Agents', href: '#agents', agent: true },
                { id: 'inventree', label: 'InvenTree', href: '#inventree' },
                { id: 'defaults', label: 'Batch defaults', href: '#defaults' },
                { id: 'descriptions', label: 'Descriptions and naming', href: '#descriptions' },
                { id: 'appearance', label: 'Appearance', href: '#appearance' },
              ]}
            />
            <Card>
              <SettingRow
                label="Sessions at once"
                help="How many sessions may run turns together. Sessions waiting for you hold no slot."
              >
                <NumberStepper
                  label="Sessions at once"
                  value={sessions}
                  min={1}
                  max={8}
                  onChange={setSessions}
                />
              </SettingRow>
              <SettingRow label="Web research">
                <Switch label="Allow public web pages" checked={webPages} onChange={setWebPages} />
              </SettingRow>
              <SettingRow
                label="Model per step"
                disabledReason="Choosing a model for each step is not stored yet."
              >
                {({ named, disabled }) => (
                  <select defaultValue="default" {...named} {...disabled}>
                    <option value="default">Same as the default</option>
                  </select>
                )}
              </SettingRow>
            </Card>
          </Grid>
        </Section>

        <Section title="Evidence">
          <EvidenceGroup name="Packet front and back" count={3} onRename={() => {}}>
            <EvidenceGrid>
              <EvidenceTile
                name="IMG_2041.jpg"
                preview={WHITE_PREVIEW}
                support="1 lot"
                kind="photo"
                state="ready"
                selectable
                selected
                onOpen={() => {}}
              />
              <EvidenceTile name="IMG_2042.jpg" kind="photo" state="preparing" onOpen={() => {}} />
              <EvidenceTile
                name="slip.pdf"
                support="2 lots"
                kind="document"
                state="failed"
                onOpen={() => {}}
                onRetry={() => {}}
              />
            </EvidenceGrid>
          </EvidenceGroup>
          <EvidenceGroup name="Not grouped yet" count={0} ungrouped dropState="over" />
          <section aria-label="Justified rows">
            <EvidenceGrid>
              {ROW_FILES.map((file) => (
                <div
                  key={file.name}
                  // React's style type has no custom properties.
                  style={{ '--tile-ratio': file.ratio } as CSSProperties}
                >
                  <EvidenceTile
                    name={file.name}
                    preview={file.photo}
                    support="1 lot"
                    kind={'kind' in file ? file.kind : 'photo'}
                    clamped={'clamped' in file ? file.clamped : null}
                    state="ready"
                    selectable
                    onOpen={() => {}}
                  />
                </div>
              ))}
            </EvidenceGrid>
          </section>
          <Row aria-label="Photo frames">
            <FrameBox>
              <PhotoStage image={PORTRAIT_PHOTO} alt="Portrait photo, whole" fit="contain" />
            </FrameBox>
            <FrameBox>
              <PhotoStage image={LANDSCAPE_PHOTO} alt="Landscape photo, filled" fit="cover" />
            </FrameBox>
            <TileBox>
              <PhotoStage
                image={TUBE_REGION}
                alt="Thin region in a tile"
                fit={tileFit(TUBE_REGION, ITEM_ROW_THUMB)}
              />
            </TileBox>
            <RegionChip image={LABEL_REGION} alt="Label region chip" height={64} />
            <RegionChip image={SLIP_REGION} alt="Slip line chip" height={64} />
          </Row>
        </Section>

        <Section title="Records and tables">
          <KeyValue
            rows={[
              {
                label: 'MPN',
                value: 'RC0603FR-0710KL',
                state: 'edited',
                mono: true,
                onEdit: () => {},
              },
              { label: 'Location', value: 'Drawer 4', state: 'override' },
              {
                label: 'Supplier',
                value: 'Mouser',
                state: 'inherited',
                source: (
                  <SourceChip source="Packing slip" certainty="Read from slip" onOpen={() => {}} />
                ),
              },
            ]}
          />
          <Grid>
            <DescriptionField
              label="Part description"
              value="Resistor 10 kΩ ±1% 0603 thick film"
              limit={DESCRIPTION_LIMIT.default}
              source={<SourceChip source="Datasheet" certainty="Matches datasheet" />}
            />
            <DescriptionField
              label="Company description"
              value={description}
              limit={DESCRIPTION_LIMIT.company}
              source={<SourceChip source="InvenTree" certainty="Existing" />}
              onChange={setDescription}
            />
            <DescriptionField
              label="Location type description"
              value={'Anti-static drawers on the bench, labelled by row and column. '.repeat(5)}
              limit={DESCRIPTION_LIMIT.default}
            />
            <DescriptionField
              label="Supplier part description"
              value={null}
              limit={DESCRIPTION_LIMIT.default}
              disabledReason="Supplier part descriptions are not stored yet."
            />
          </Grid>
          <TreeView
            label="What will change in InvenTree"
            nodes={[
              {
                id: 'cat',
                kind: 'Category',
                label: 'Passives › Resistors › SMD',
                status: <Pill status="exists">Exists</Pill>,
                children: [
                  {
                    id: 'part',
                    kind: 'Part',
                    label: 'RES-0144',
                    detail: 'Resistor 10 kΩ ±1% 0603 thick film',
                    status: <Pill status="new">New</Pill>,
                    children: [
                      {
                        id: 's1',
                        kind: 'Stock item',
                        label: '500',
                        detail: 'pcs · D/C 2341',
                        status: <Pill status="new">New</Pill>,
                      },
                      {
                        id: 's2',
                        kind: 'Stock item',
                        label: '380',
                        detail: 'pcs · D/C 2407',
                        status: <Pill tone="outline">Not ticked</Pill>,
                        dimmed: true,
                      },
                    ],
                  },
                ],
              },
            ]}
          />
          <CompareTable
            caption="This lot against existing stock"
            records={['This batch', 'Stock #1712']}
            rows={[
              { field: 'Part', values: ['OPA-0004 LM358DR', 'OPA-0004 LM358DR'] },
              { field: 'Date code', values: ['2338', '2338'] },
              { field: 'Location', values: ['Bench bin B3', 'Bench bin B3'] },
              { field: 'Quantity', values: ['5', '7'], differs: true },
            ]}
          />
          <RecordChain
            links={[
              { kind: 'Manufacturer', label: 'Yageo', state: 'exists', href: '#m' },
              { kind: 'Part', label: 'RC0603FR-0710KL', state: 'new', href: '#p' },
              { kind: 'Supplier part', label: 'Mouser 603-RC0603FR', state: 'choose', href: '#s' },
              { kind: 'Stock', label: '100 pcs', state: 'update', href: '#t' },
            ]}
          />
          <BulkBar count={2} field="Location" onApply={() => {}} onClear={() => {}} />
          <DataTable
            caption="Lots"
            columns={[
              { id: 'name', header: 'Lot' },
              { id: 'mpn', header: 'MPN', mono: true, editable: true },
              { id: 'qty', header: 'Quantity', editable: true },
            ]}
            rows={[
              {
                id: 'l1',
                label: 'Resistor bag',
                cells: {
                  name: { value: 'Resistor bag' },
                  mpn: { value: 'RC0603FR-0710KL', edited: true },
                  qty: { value: '100', override: true },
                },
              },
              {
                id: 'l2',
                label: 'Caps',
                cells: {
                  name: { value: 'Caps' },
                  mpn: { value: 'GRM188R71H104KA93D' },
                  qty: { value: '50' },
                },
              },
            ]}
            selection={{ selected: new Set(['l1']), onToggle: () => {}, onToggleAll: () => {} }}
            onCellEdit={() => {}}
          />
          <Card>
            <ChangeSummary
              sections={[
                {
                  title: 'New Parts',
                  count: 2,
                  items: [
                    {
                      id: 'p1',
                      label: 'RC0603FR-0710KL',
                      href: '#p1',
                      pill: <Pill tone="info">New</Pill>,
                    },
                    { id: 'p2', label: 'GRM188R71H104KA93D' },
                  ],
                },
                {
                  title: 'Stock',
                  count: 1,
                  items: [
                    {
                      id: 's1',
                      label: '100 pcs into Drawer 4',
                      pill: <Pill tone="ok">Ready</Pill>,
                    },
                  ],
                },
              ]}
            />
          </Card>
        </Section>

        <Section title="Processing and agents">
          <Card>
            <StatusTimeline
              label="Research session"
              entries={[
                { text: 'Read the datasheet for RC0603', at: '2026-11-20T10:02:00Z' },
                { text: 'Checking the reel label', at: '2026-11-20T10:04:00Z', current: true },
              ]}
            />
          </Card>
          <QuestionCard
            question="Is this 10kΩ or 100kΩ?"
            why="The label and the reel disagree."
            assumption="Using 10kΩ from the label until you answer."
            answer={
              <OptionRow
                name="value"
                value={answer}
                onChange={setAnswer}
                options={[
                  { id: '10k', title: '10kΩ', detail: 'Matches the label' },
                  { id: '100k', title: '100kΩ', detail: 'Matches the reel' },
                ]}
                escape={{
                  id: 'unsure',
                  title: 'Not sure',
                  detail: 'Keep the assumption and flag the lot',
                }}
              />
            }
          />
          <Card>
            <NeedsYou
              items={[
                {
                  id: 'q1',
                  title: 'Resistor value',
                  assumption: 'Assuming 10kΩ',
                  step: 'Research',
                  href: '#q1',
                },
                {
                  id: 'q2',
                  title: 'Supplier for bench bag',
                  assumption: 'Assuming Mouser',
                  href: '#q2',
                },
              ]}
            />
          </Card>
          <SessionChat
            messages={[
              { id: 'm1', who: 'Examine', text: 'Is the blue reel part of lot 2?', mine: false },
              { id: 'm2', who: 'You', text: 'Yes, same packet.', mine: true },
            ]}
            onSend={() => {}}
          />
        </Section>

        <Section title="Choosing a dropdown">
          <Small>
            Records and lists that grow with the batch use the searchable picker. Two to four short
            options that fit one line at phone width suit a segmented control; longer fixed lists
            and tight spaces keep a styled native select. The screen decides.
          </Small>
          <Grid>
            <ChoicePicker
              label="Location"
              noun="locations"
              placeholder="Choose a location…"
              choices={GALLERY_LOCATIONS}
              value={galleryLocation}
              onChange={setGalleryLocation}
            />
            <Label as="div">
              Quantity
              <SegmentedControl
                label="Quantity"
                options={[
                  { id: 'counted', label: 'Counted' },
                  { id: 'estimated', label: 'Estimated' },
                ]}
                value={counting}
                onChange={setCounting}
              />
            </Label>
            <Label>
              Quantity mode
              <Select defaultValue="unset">
                <option value="unset">Not selected</option>
                <option value="unknown">Explicitly unknown</option>
                <option value="clear">Explicitly clear</option>
                <option value="set">Human exact quantity</option>
              </Select>
            </Label>
          </Grid>
        </Section>

        <Section title="Forms and existing controls">
          <Row>
            <TextField label="Supplier order or receipt number" defaultValue="3381-22" />
            <TextField
              label="Quantity"
              placeholder="e.g. 500"
              error="Enter a whole number of parts."
            />
            <TextField
              label="Purchase order"
              defaultValue="Created automatically"
              help="Purchase orders aren't supported yet."
              disabled
            />
          </Row>
          <Grid>
            <Label>
              Title
              <Input defaultValue="Mouser 3381-22 + bench bag" />
            </Label>
            <AutoValueField label="Purchase date" type="date" value={auto} onChange={setAuto} />
          </Grid>
          <SharedTagsInput value={tags} onChange={setTags} />
          <Row>
            <DisabledFeature explanation="Coming later. Upload a logo for now.">
              {(disabled) => (
                <label>
                  <input type="checkbox" {...disabled} />
                  Find logo automatically
                </label>
              )}
            </DisabledFeature>
            <DisabledFeature explanation="Checking the connection on demand is not available yet.">
              {(disabled) => <Button {...disabled}>Check connection now</Button>}
            </DisabledFeature>
          </Row>
          <Stack>
            {saveStates.map((state) => (
              <AutosaveStatus
                key={state}
                label="Batch settings"
                state={state}
                revision="12"
                onRetry={() => {}}
                onReload={() => {}}
              />
            ))}
          </Stack>
        </Section>

        <StickyFooter
          label="Ready to add"
          summary="6 items ready · test InvenTree"
          primary={
            <Button variant="primary" size="lg">
              Add 6 items
            </Button>
          }
        />
        <Toast
          message="Lot moved to Drawer 4"
          durationMs={600_000}
          action={{ label: 'Undo', onClick: () => {} }}
          onDismiss={() => {}}
        />
      </Page>
    </>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Panel>
      <Heading>{title}</Heading>
      <Stack>{children}</Stack>
    </Panel>
  )
}

const Page = styled.main`
  display: flex;
  flex-direction: column;
  gap: ${space[9]};
  max-width: 1240px;
  margin: 0 auto;
  padding: ${space[9]} ${space[8]} ${space[20]};
`

const Heading = styled.h2`
  margin: 0 0 ${space[6]};
  ${type.h2}
`

const Stack = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[6]};
`

const Row = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`

const FrameBox = styled.div`
  /* literal-allowed: a 4:3 sample stage for the gallery */
  width: 160px;
  height: 120px;
`

const TileBox = styled.div`
  width: ${ITEM_ROW_THUMB.width}px;
  height: ${ITEM_ROW_THUMB.height}px;
`

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: ${space[6]};
`

const Card = styled.div`
  overflow: hidden;
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
`
