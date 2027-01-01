import type { GroupBase } from 'react-select'
import Select from 'react-select/base'

type Base<O> = Select<O, false, GroupBase<O>>
type Derived = typeof Select.getDerivedStateFromProps

/** The keys that move the highlight, open the list, or with Space pick from it. */
const MOVES = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

/** `place` is the value of the option the operator put the highlight on; null when they haven't. */
type Placed = { place: string | null }

/**
 * react-select with a highlight that survives its list being built again. react-select keeps the
 * highlight only on the same option object, so an answer from InvenTree moved it to the first
 * option just as Enter was pressed.
 *
 * - An option reached by the keys or the pointer, or the chosen one the menu opened on, stays
 *   highlighted by its value. While it isn't listed nothing is, so Enter picks nothing unseen.
 * - Otherwise the first option is highlighted, so a better match that arrives above takes over.
 * - Typing, or closing the menu, starts over.
 */
export class PickerSelect<O> extends Select<O, false, GroupBase<O>> {
  declare state: Base<O>['state'] & Placed

  constructor(props: Base<O>['props']) {
    super(props)
    this.state = { ...this.state, place: null }
    const hover = this.onOptionHover
    this.onOptionHover = (option) => {
      hover(option)
      if (!this.blockOptionHover) {
        this.placeOnHighlight()
      }
    }
    const press = this.onKeyDown
    this.onKeyDown = (event) => {
      // While text is composed these choose among the input method's suggestions.
      if (!this.isComposing || !MOVES.has(event.key)) {
        press(event)
      }
    }
  }

  /**
   * The pointer moved or scrolled, so the row under it may take the highlight. A browser reports a
   * hover too when a key scrolls the list, or a new list puts another row under a pointer at rest.
   * To be called before the row handles the event.
   */
  pointerMoved() {
    this.blockOptionHover = false
  }

  static getDerivedStateFromProps(
    props: Parameters<Derived>[0],
    state: Parameters<Derived>[1] & Placed,
  ) {
    // Given only when the list may have changed, which react-select's types leave out.
    const next: ReturnType<Derived> &
      Partial<Pick<Parameters<Derived>[1], 'focusableOptionsWithIds'>> =
      Select.getDerivedStateFromProps(props, state)
    const before = state.prevProps
    if (!before || !next.focusableOptionsWithIds) {
      return next
    }
    const startsOver =
      props.inputValue !== before.inputValue || (before.menuIsOpen && !props.menuIsOpen)
    const place = startsOver ? null : state.place
    const listed = next.focusableOptionsWithIds
    const highlighted =
      place === null ? listed[0] : listed.find(({ data }) => props.getOptionValue(data) === place)
    return {
      ...next,
      place,
      focusedOption: highlighted?.data ?? null,
      focusedOptionId: highlighted?.id ?? null,
    }
  }

  componentDidUpdate(prevProps: Base<O>['props']) {
    if (prevProps.options !== this.props.options) {
      // As a key does, until `pointerMoved`.
      this.blockOptionHover = true
      // Rows added above push the option down; react-select scrolls only when it is out of view.
      this.scrollToFocusedOptionOnUpdate ||= this.state.place !== null
    }
    if (prevProps.inputValue !== this.props.inputValue && this.menuListRef) {
      this.menuListRef.scrollTop = 0
    }
    super.componentDidUpdate(prevProps)
  }

  focusOption(direction?: Parameters<Base<O>['focusOption']>[0]) {
    super.focusOption(direction)
    this.placeOnHighlight()
  }

  openMenu(from: 'first' | 'last') {
    super.openMenu(from)
    this.placeOnHighlight(
      (option) => from === 'last' || this.isOptionSelected(option, this.state.selectValue),
    )
  }

  /** Queued after react-select's own update, so it reads the highlight that update leaves. */
  private placeOnHighlight(when: (option: O) => boolean = () => true) {
    this.setState((state) => {
      const option = state.focusedOption
      if (!option || !when(option)) {
        return null
      }
      const place = this.props.getOptionValue(option)
      return place === (state as typeof state & Placed).place ? null : { ...state, place }
    })
  }
}
