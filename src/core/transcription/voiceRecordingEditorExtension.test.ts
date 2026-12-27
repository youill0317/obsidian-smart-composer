import {
  VoiceNoteActions,
  createVoiceNoteElement,
} from './voiceRecordingEditorExtension'

type Listener = (event: {
  preventDefault: () => void
  stopPropagation: () => void
}) => void

type FakeElement = {
  tagName: string
  className: string
  textContent: string
  title: string
  type?: string
  isConnected: boolean
  children: FakeElement[]
  listeners: Record<string, Listener[]>
  classList: {
    add: (cls: string) => void
    contains: (cls: string) => boolean
  }
  createSpan: (opts?: { cls?: string; text?: string }) => FakeElement
  createEl: (
    tag: string,
    opts?: { cls?: string; text?: string; type?: string },
  ) => FakeElement
  addEventListener: (event: string, listener: Listener) => void
  dispatch: (event: string) => {
    defaultPrevented: boolean
    propagationStopped: boolean
  }
}

function createFakeElement(
  tagName: string,
  opts?: { cls?: string; text?: string; type?: string },
): FakeElement {
  const el: FakeElement = {
    tagName,
    className: opts?.cls ?? '',
    textContent: opts?.text ?? '',
    title: '',
    type: opts?.type,
    isConnected: true,
    children: [],
    listeners: {},
    classList: {
      add(cls: string) {
        const classes = el.className.split(/\s+/).filter(Boolean)
        if (!classes.includes(cls)) {
          classes.push(cls)
          el.className = classes.join(' ')
        }
      },
      contains(cls: string) {
        return el.className.split(/\s+/).includes(cls)
      },
    },
    createSpan(spanOpts) {
      const child = createFakeElement('span', spanOpts)
      el.children.push(child)
      return child
    },
    createEl(tag, childOpts) {
      const child = createFakeElement(tag, childOpts)
      el.children.push(child)
      return child
    },
    addEventListener(event, listener) {
      el.listeners[event] ??= []
      el.listeners[event].push(listener)
    },
    dispatch(event) {
      let defaultPrevented = false
      let propagationStopped = false
      for (const listener of el.listeners[event] ?? []) {
        listener({
          preventDefault: () => {
            defaultPrevented = true
          },
          stopPropagation: () => {
            propagationStopped = true
          },
        })
      }
      return { defaultPrevented, propagationStopped }
    },
  }
  return el
}

function createFakeDocument(): Document {
  return {
    createElement: (tag: string) => createFakeElement(tag),
  } as unknown as Document
}

function findAll(
  root: FakeElement,
  predicate: (el: FakeElement) => boolean,
): FakeElement[] {
  const result: FakeElement[] = []
  if (predicate(root)) result.push(root)
  for (const child of root.children) {
    result.push(...findAll(child, predicate))
  }
  return result
}

describe('createVoiceNoteElement', () => {
  const baseActions = (): VoiceNoteActions => ({
    onStop: jest.fn(),
    onCancel: jest.fn(),
    onRetry: jest.fn(),
    onInsertTranscript: jest.fn(),
  })

  it('adds destructive modifier class to Discard and sets tooltip on failed state', () => {
    const actions = baseActions()
    const el = createVoiceNoteElement(
      createFakeDocument(),
      'smtcmp-voice-note--inline',
      {
        phase: 'failed',
        label: 'Formatting failed',
        startedAt: 1000,
        error: 'Obsidian closed or reloaded before processing finished.',
      },
      actions,
    ) as unknown as FakeElement

    expect(el.title).toBe(
      'Obsidian closed or reloaded before processing finished.',
    )
    expect(
      findAll(el, (node) =>
        node.classList.contains('smtcmp-voice-note__error'),
      ),
    ).toHaveLength(0)

    const buttons = findAll(el, (node) => node.tagName === 'button')
    expect(buttons.map((b) => b.textContent)).toEqual([
      'Retry',
      'Insert transcript',
      'Discard',
    ])
    const discardButton = buttons[2]
    expect(
      discardButton.classList.contains('smtcmp-voice-note__btn--discard'),
    ).toBe(true)

    const mouseDown = discardButton.dispatch('mousedown')
    expect(mouseDown.defaultPrevented).toBe(true)

    const click = discardButton.dispatch('click')
    expect(click.propagationStopped).toBe(true)
    expect(actions.onCancel).toHaveBeenCalledTimes(1)
  })

  it('renders error text visibly when showError is enabled for mobile notices', () => {
    const actions = baseActions()
    const el = createVoiceNoteElement(
      createFakeDocument(),
      'smtcmp-voice-note--notice',
      {
        phase: 'failed',
        label: 'Transcription failed (Note)',
        startedAt: 1000,
        error: 'Network timeout',
      },
      actions,
      { showError: true },
    ) as unknown as FakeElement

    const errorNodes = findAll(el, (node) =>
      node.classList.contains('smtcmp-voice-note__error'),
    )
    expect(errorNodes).toHaveLength(1)
    expect(errorNodes[0].textContent).toBe('Network timeout')
  })

  it('updates recording timer in place while connected and stops when disconnected', () => {
    jest.useFakeTimers()
    try {
      jest.setSystemTime(new Date(10_000))
      const actions = baseActions()
      const el = createVoiceNoteElement(
        createFakeDocument(),
        'smtcmp-voice-note--notice',
        {
          phase: 'recording',
          label: 'Voice note (Note)',
          startedAt: 10_000,
        },
        actions,
      ) as unknown as FakeElement

      const timer = findAll(el, (node) =>
        node.classList.contains('smtcmp-voice-note__timer'),
      )[0]
      expect(timer.textContent).toBe('00:00')

      jest.advanceTimersByTime(1000)
      expect(timer.textContent).toBe('00:01')

      el.isConnected = false
      jest.advanceTimersByTime(2000)
      expect(timer.textContent).toBe('00:01')
    } finally {
      jest.useRealTimers()
    }
  })

  it('stops click propagation on .smtcmp-voice-note--notice containers in active and failed phases only', () => {
    const actions = baseActions()

    const activeNotice = createVoiceNoteElement(
      createFakeDocument(),
      'smtcmp-voice-note--notice',
      {
        phase: 'processing',
        label: 'Transcribing... (Note)',
        startedAt: 1000,
      },
      actions,
    ) as unknown as FakeElement
    expect(activeNotice.dispatch('click').propagationStopped).toBe(true)

    const failedNotice = createVoiceNoteElement(
      createFakeDocument(),
      'smtcmp-voice-note--notice',
      {
        phase: 'failed',
        label: 'Transcription failed (Note)',
        startedAt: 1000,
        error: 'Network timeout',
      },
      actions,
      { showError: true },
    ) as unknown as FakeElement
    expect(failedNotice.dispatch('click').propagationStopped).toBe(true)

    const inlineEl = createVoiceNoteElement(
      createFakeDocument(),
      'smtcmp-voice-note--inline',
      {
        phase: 'processing',
        label: 'Transcribing...',
        startedAt: 1000,
      },
      actions,
    ) as unknown as FakeElement
    expect(inlineEl.dispatch('click').propagationStopped).toBe(false)

    const statusBarEl = createVoiceNoteElement(
      createFakeDocument(),
      'smtcmp-voice-note--statusbar',
      {
        phase: 'processing',
        label: 'Transcribing... (Note)',
        startedAt: 1000,
      },
      actions,
    ) as unknown as FakeElement
    expect(statusBarEl.dispatch('click').propagationStopped).toBe(false)
  })

  it('renders Review and Discard actions in ready phase and stops click propagation on mobile notices', () => {
    const actions: VoiceNoteActions = {
      ...baseActions(),
      onReview: jest.fn(),
    }

    const inlineEl = createVoiceNoteElement(
      createFakeDocument(),
      'smtcmp-voice-note--inline',
      {
        phase: 'ready',
        label: 'Ready to review',
        startedAt: 1000,
      },
      actions,
    ) as unknown as FakeElement

    expect(
      findAll(inlineEl, (node) =>
        node.classList.contains('smtcmp-voice-note__spinner'),
      ),
    ).toHaveLength(0)

    const buttons = findAll(inlineEl, (node) => node.tagName === 'button')
    expect(buttons.map((b) => b.textContent)).toEqual(['Review', 'Discard'])
    expect(
      buttons[1].classList.contains('smtcmp-voice-note__btn--discard'),
    ).toBe(true)

    const reviewClick = buttons[0].dispatch('click')
    expect(reviewClick.propagationStopped).toBe(true)
    expect(actions.onReview).toHaveBeenCalledTimes(1)

    const discardClick = buttons[1].dispatch('click')
    expect(discardClick.propagationStopped).toBe(true)
    expect(actions.onCancel).toHaveBeenCalledTimes(1)

    const noticeEl = createVoiceNoteElement(
      createFakeDocument(),
      'smtcmp-voice-note--notice',
      {
        phase: 'ready',
        label: 'Ready to review (Note)',
        startedAt: 1000,
      },
      actions,
      { showError: true },
    ) as unknown as FakeElement
    expect(noticeEl.dispatch('click').propagationStopped).toBe(true)
  })
})
