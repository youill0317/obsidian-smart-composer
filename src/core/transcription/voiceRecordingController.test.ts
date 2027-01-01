import { App, MarkdownView, Notice, TFile } from 'obsidian'

import { confirmAsync } from '../../components/modals/ConfirmModal'

import { AudioRecorder } from './audioUtils'
import { TranscriptionService } from './transcriptionService'
import { VoiceNoteGenerator } from './voiceNoteGenerator'
import { VoiceNoteStore } from './voiceNoteStore'
import { VoiceRecordingController } from './voiceRecordingController'
import { createVoiceNoteElement } from './voiceRecordingEditorExtension'

jest.mock('lodash.debounce', () => ({
  __esModule: true,
  default: (fn: (...args: unknown[]) => unknown) => {
    const wrapped = (...args: unknown[]) => fn(...args)
    wrapped.flush = jest.fn()
    return wrapped
  },
}))

jest.mock('../../components/modals/ConfirmModal', () => ({
  confirmAsync: jest.fn(),
}))

jest.mock('../../components/modals/ErrorModal', () => ({
  ErrorModal: jest.fn(() => ({ open: jest.fn() })),
}))

jest.mock('./voiceRecordingEditorExtension', () => ({
  createVoiceNoteElement: jest.fn(),
  createVoiceNoteMarker: jest.fn(() => ({
    extension: [],
    refresh: jest.fn(),
  })),
}))

describe('VoiceRecordingController neutralization at insertion sink', () => {
  const maliciousContent = [
    'Summary with `$=dv.span("inert-inline-marker")`',
    '```dataviewjs',
    'dv.paragraph("inert-dv-marker")',
    '```',
    '```js-engine',
    'return "inert-js-engine-marker"',
    '```',
  ].join('\n')

  function createHarness(options: {
    storedNotes: {
      id: string
      path: string
      offset: number
      startedAt: number
      mimeType: string
      durationMs: number
      transcripts: string[]
      transcript: string | null
      note: string | null
    }[]
    initialFileContent?: string
    openInEditor?: boolean
  }) {
    let fileContent = options.initialFileContent ?? '# Note\n'
    const file = new TFile()
    Object.assign(file, { path: 'note.md', basename: 'note' })

    const replaceRange = jest.fn((text: string) => {
      fileContent += text
    })

    const openView = options.openInEditor
      ? Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
          file,
          getMode: () => 'source',
          editor: {
            getValue: () => fileContent,
            offsetToPos: (offset: number) => ({ line: 0, ch: offset }),
            replaceRange,
          },
        })
      : null

    const app = {
      loadLocalStorage: jest.fn(() => '11111111-1111-4111-8111-111111111111'),
      saveLocalStorage: jest.fn(),
      vault: {
        adapter: {
          exists: jest.fn().mockResolvedValue(false),
          list: jest.fn().mockResolvedValue({ folders: [], files: [] }),
          read: jest.fn(),
          write: jest.fn().mockResolvedValue(undefined),
          mkdir: jest.fn().mockResolvedValue(undefined),
          rmdir: jest.fn().mockResolvedValue(undefined),
        },
        getFileByPath: jest.fn((path: string) =>
          path === file.path ? file : null,
        ),
        getAbstractFileByPath: jest.fn((path: string) =>
          path === file.path ? file : null,
        ),
        process: jest.fn(
          async (_file: TFile, fn: (content: string) => string) => {
            fileContent = fn(fileContent)
            return fileContent
          },
        ),
      },
      workspace: {
        getLeavesOfType: jest.fn(() => (openView ? [{ view: openView }] : [])),
        getActiveFile: jest.fn(() => file),
        getActiveViewOfType: jest.fn(() => openView),
      },
    } as unknown as App

    const listSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'list')
      .mockResolvedValue(options.storedNotes)
    const saveSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'save')
      .mockResolvedValue(undefined)
    const deleteSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'delete')
      .mockResolvedValue(undefined)

    const controller = new VoiceRecordingController({
      app,
      statusBarEl: null,
      transcriptionService: {} as TranscriptionService,
      voiceNoteGenerator: {
        generate: jest.fn().mockRejectedValue(new Error('Formatting failed')),
      } as unknown as VoiceNoteGenerator,
    })

    return {
      controller,
      replaceRange,
      getFileContent: () => fileContent,
      restoreMocks: () => {
        listSpy.mockRestore()
        saveSpy.mockRestore()
        deleteSpy.mockRestore()
      },
    }
  }

  it('neutralizes restored StoredVoiceNote payloads before inserting via vault.process', async () => {
    const harness = createHarness({
      storedNotes: [
        {
          id: 'restored-note',
          path: 'note.md',
          offset: 7,
          startedAt: 1000,
          mimeType: 'audio/webm',
          durationMs: 2000,
          transcripts: [maliciousContent],
          transcript: maliciousContent,
          note: maliciousContent,
        },
      ],
      openInEditor: false,
    })

    try {
      await harness.controller.restore()
      const run = harness.controller.getRunToRetry()
      if (!run) throw new Error('Expected a run to retry')
      await harness.controller.retry(run)

      const finalNote = harness.getFileContent()
      expect(/^```dataviewjs\s*$/m.test(finalNote)).toBe(false)
      expect(/^```js-engine\s*$/m.test(finalNote)).toBe(false)
      expect(finalNote.includes('`$=dv.span("inert-inline-marker")`')).toBe(
        false,
      )
      expect(finalNote).toContain('```js\ndv.paragraph("inert-dv-marker")')
      expect(finalNote).toContain('`\\$=dv.span("inert-inline-marker")`')
    } finally {
      harness.restoreMocks()
    }
  })

  it('neutralizes raw transcripts inserted via insertTranscript into an open editor', async () => {
    const harness = createHarness({
      storedNotes: [
        {
          id: 'failed-formatting',
          path: 'note.md',
          offset: 7,
          startedAt: 1000,
          mimeType: 'audio/webm',
          durationMs: 2000,
          transcripts: [maliciousContent],
          transcript: maliciousContent,
          note: null,
        },
      ],
      openInEditor: true,
    })

    try {
      await harness.controller.restore()
      const run = harness.controller.getRunToRetry()
      expect(run).toBeDefined()

      // Trigger insertTranscript through the controller's action handler
      const actions = (
        harness.controller as unknown as {
          getActions: (r: typeof run) => { onInsertTranscript?: () => void }
        }
      ).getActions(run)
      if (!actions.onInsertTranscript) {
        throw new Error('Expected onInsertTranscript action')
      }
      actions.onInsertTranscript()

      // Allow async insertIntoFile promise chain to settle
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(harness.replaceRange).toHaveBeenCalledTimes(1)
      const insertedText = harness.replaceRange.mock.calls[0][0]
      expect(/^```dataviewjs\s*$/m.test(insertedText)).toBe(false)
      expect(/^```js-engine\s*$/m.test(insertedText)).toBe(false)
      expect(insertedText.includes('`$=dv.span("inert-inline-marker")`')).toBe(
        false,
      )
      expect(insertedText).toContain('```js\ndv.paragraph("inert-dv-marker")')
      expect(insertedText).toContain('`\\$=dv.span("inert-inline-marker")`')
    } finally {
      harness.restoreMocks()
    }
  })
})

describe('VoiceRecordingController discard confirmation, restore errors, insertTranscript, and mobile notices', () => {
  const mockedConfirmAsync = confirmAsync as jest.MockedFunction<
    typeof confirmAsync
  >
  const mockedCreateVoiceNoteElement =
    createVoiceNoteElement as jest.MockedFunction<typeof createVoiceNoteElement>
  const mockedNotice = Notice as unknown as jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    mockedConfirmAsync.mockResolvedValue(true)
    mockedCreateVoiceNoteElement.mockImplementation((_doc, className) => {
      return { className } as unknown as HTMLElement
    })
  })

  function createControllerHarness(options?: {
    storedNotes?: {
      id: string
      path: string
      offset: number
      startedAt: number
      mimeType: string
      durationMs: number
      transcripts: string[]
      transcript: string | null
      note: string | null
    }[]
    withDocumentNotice?: boolean
    openInEditor?: boolean
    statusBarEl?: HTMLElement | null
    transcribe?: jest.Mock
    generate?: jest.Mock
  }) {
    let fileContent = '# Note\n'
    const file = new TFile()
    Object.assign(file, { path: 'note.md', basename: 'note' })

    const otherFile = new TFile()
    Object.assign(otherFile, { path: 'other.md', basename: 'other' })

    const replaceRange = jest.fn((text: string) => {
      fileContent += text
    })

    const openView = options?.openInEditor
      ? Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
          file,
          getMode: () => 'source',
          editor: {
            getValue: () => fileContent,
            getCursor: () => ({ line: 0, ch: 0 }),
            posToOffset: () => 0,
            offsetToPos: (offset: number) => ({ line: 0, ch: offset }),
            replaceRange,
          },
        })
      : null

    const noticeInstances: {
      message: unknown
      duration?: number
      setMessage: jest.Mock
      hide: jest.Mock
      containerEl?: { isConnected: boolean }
      messageEl?: { ownerDocument: Document; isConnected: boolean }
    }[] = []

    const fakeFragment = {
      children: [] as unknown[],
      appendChild(node: unknown) {
        this.children.push(node)
        return node
      },
    }
    const fakeDoc = {
      createDocumentFragment: jest.fn(() => ({
        children: [] as unknown[],
        appendChild(node: unknown) {
          this.children.push(node)
          return node
        },
      })),
    } as unknown as Document

    mockedNotice.mockImplementation((message?: unknown, duration?: number) => {
      const instance = {
        message,
        duration,
        setMessage: jest.fn(),
        hide: jest.fn(),
        ...(options?.withDocumentNotice
          ? {
              containerEl: { isConnected: true },
              messageEl: { ownerDocument: fakeDoc, isConnected: true },
            }
          : {}),
      }
      noticeInstances.push(instance)
      return instance
    })

    const app = {
      loadLocalStorage: jest.fn(() => '11111111-1111-4111-8111-111111111111'),
      saveLocalStorage: jest.fn(),
      vault: {
        adapter: {
          exists: jest.fn().mockResolvedValue(false),
          list: jest.fn().mockResolvedValue({ folders: [], files: [] }),
          read: jest.fn(),
          write: jest.fn().mockResolvedValue(undefined),
          mkdir: jest.fn().mockResolvedValue(undefined),
          rmdir: jest.fn().mockResolvedValue(undefined),
        },
        getFileByPath: jest.fn((path: string) => {
          if (path === file.path) return file
          if (path === otherFile.path) return otherFile
          return null
        }),
        getAbstractFileByPath: jest.fn((path: string) => {
          if (path === file.path) return file
          if (path === otherFile.path) return otherFile
          return null
        }),
        process: jest.fn(
          async (_file: TFile, fn: (content: string) => string) => {
            fileContent = fn(fileContent)
            return fileContent
          },
        ),
      },
      workspace: {
        getLeavesOfType: jest.fn(() => (openView ? [{ view: openView }] : [])),
        getActiveFile: jest.fn(() => file),
        getActiveViewOfType: jest.fn(() => openView),
      },
    } as unknown as App

    const listSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'list')
      .mockResolvedValue(options?.storedNotes ?? [])
    const saveSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'save')
      .mockResolvedValue(undefined)
    const deleteSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'delete')
      .mockResolvedValue(undefined)

    const controller = new VoiceRecordingController({
      app,
      statusBarEl: options?.statusBarEl ?? null,
      transcriptionService: {
        getTarget: jest.fn(() => ({
          providerId: 'openai',
          model: 'whisper-1',
        })),
        transcribe:
          options?.transcribe ?? jest.fn().mockResolvedValue('transcript'),
      } as unknown as TranscriptionService,
      voiceNoteGenerator: {
        generate: options?.generate ?? jest.fn().mockResolvedValue('formatted'),
      } as unknown as VoiceNoteGenerator,
    })

    return {
      controller,
      file,
      otherFile,
      replaceRange,
      deleteSpy,
      noticeInstances,
      fakeDoc,
      fakeFragment,
      restoreMocks: () => {
        listSpy.mockRestore()
        saveSpy.mockRestore()
        deleteSpy.mockRestore()
      },
    }
  }

  it('sets an explicit reload error explanation on restored runs', async () => {
    const harness = createControllerHarness({
      storedNotes: [
        {
          id: 'restored-1',
          path: 'note.md',
          offset: 0,
          startedAt: 1000,
          mimeType: 'audio/webm',
          durationMs: 3000,
          transcripts: [],
          transcript: null,
          note: null,
        },
      ],
    })
    try {
      await harness.controller.restore()
      const run = harness.controller.getRunToRetry()
      expect(run).toBeDefined()
      expect(run?.error).toBe(
        'Obsidian closed or reloaded before processing finished.',
      )
    } finally {
      harness.restoreMocks()
    }
  })

  it('requires confirmation before discarding a failed run and preserves it when canceled', async () => {
    const harness = createControllerHarness({
      storedNotes: [
        {
          id: 'failed-1',
          path: 'note.md',
          offset: 0,
          startedAt: 1000,
          mimeType: 'audio/webm',
          durationMs: 3000,
          transcripts: ['hello'],
          transcript: 'hello',
          note: null,
        },
      ],
    })
    try {
      await harness.controller.restore()
      const run = harness.controller.getRunToCancel()
      if (!run) throw new Error('Expected run to cancel')

      mockedConfirmAsync.mockResolvedValueOnce(false)
      await harness.controller.cancel(run)
      expect(mockedConfirmAsync).toHaveBeenCalledTimes(1)
      expect(harness.deleteSpy).not.toHaveBeenCalled()
      expect(harness.controller.getRunToRetry()).toBe(run)

      mockedConfirmAsync.mockResolvedValueOnce(true)
      await harness.controller.cancel(run)
      expect(mockedConfirmAsync).toHaveBeenCalledTimes(2)
      expect(harness.deleteSpy).toHaveBeenCalledWith('failed-1')
      expect(harness.controller.getRunToRetry()).toBeUndefined()
    } finally {
      harness.restoreMocks()
    }
  })

  it('ignores duplicate cancel prompts for the same run and rechecks state after confirmation', async () => {
    const harness = createControllerHarness({
      storedNotes: [
        {
          id: 'failed-dup',
          path: 'note.md',
          offset: 0,
          startedAt: 1000,
          mimeType: 'audio/webm',
          durationMs: 3000,
          transcripts: ['hello'],
          transcript: 'hello',
          note: null,
        },
      ],
    })
    try {
      await harness.controller.restore()
      const run = harness.controller.getRunToCancel()
      if (!run) throw new Error('Expected run to cancel')

      let resolveConfirm!: (value: boolean) => void
      mockedConfirmAsync.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveConfirm = resolve
          }),
      )

      const first = harness.controller.cancel(run)
      const second = harness.controller.cancel(run)
      expect(mockedConfirmAsync).toHaveBeenCalledTimes(1)

      // Transition run to inserting before user confirms
      run.phase = 'inserting'
      resolveConfirm(true)
      await Promise.all([first, second])

      expect(harness.deleteSpy).not.toHaveBeenCalled()
      expect(harness.controller.getRunToCancel()).toBeUndefined()
    } finally {
      harness.restoreMocks()
    }
  })

  it('does not prompt when canceling a starting run and prompts for recording runs', async () => {
    let resolveStart!: () => void
    const startSpy = jest
      .spyOn(AudioRecorder.prototype, 'start')
      .mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveStart = resolve
          }),
      )
    const cancelSpy = jest
      .spyOn(AudioRecorder.prototype, 'cancel')
      .mockImplementation(() => {})

    const harness = createControllerHarness({ openInEditor: true })
    try {
      // Starting phase: immediate cancel without confirmation
      const startPromise = harness.controller.startRecording()
      const startingRun = harness.controller.getRunToCancel()
      if (!startingRun) throw new Error('Expected starting run')
      expect(startingRun.phase).toBe('starting')
      await harness.controller.cancel(startingRun)
      expect(mockedConfirmAsync).not.toHaveBeenCalled()
      expect(cancelSpy).toHaveBeenCalledTimes(1)
      resolveStart()
      await startPromise

      // Recording phase: requires confirmation
      startSpy.mockResolvedValueOnce(undefined)
      await harness.controller.startRecording()
      const recordingRun = harness.controller.getRunToCancel()
      if (!recordingRun) throw new Error('Expected recording run')
      expect(recordingRun.phase).toBe('recording')

      mockedConfirmAsync.mockResolvedValueOnce(false)
      await harness.controller.cancel(recordingRun)
      expect(mockedConfirmAsync).toHaveBeenCalledTimes(1)
      expect(harness.controller.recordingPhase).toBe('recording')

      mockedConfirmAsync.mockResolvedValueOnce(true)
      await harness.controller.cancel(recordingRun)
      expect(mockedConfirmAsync).toHaveBeenCalledTimes(2)
      expect(harness.controller.recordingPhase).toBeNull()
    } finally {
      startSpy.mockRestore()
      cancelSpy.mockRestore()
      harness.restoreMocks()
    }
  })

  it('exposes getRunToInsertTranscript and public insertTranscript', async () => {
    const harness = createControllerHarness({
      storedNotes: [
        {
          id: 'no-transcript',
          path: 'note.md',
          offset: 0,
          startedAt: 1000,
          mimeType: 'audio/webm',
          durationMs: 1000,
          transcripts: [],
          transcript: null,
          note: null,
        },
        {
          id: 'already-formatted',
          path: 'note.md',
          offset: 0,
          startedAt: 1500,
          mimeType: 'audio/webm',
          durationMs: 1000,
          transcripts: ['t'],
          transcript: 't',
          note: 'formatted',
        },
        {
          id: 'other-note-transcript',
          path: 'other.md',
          offset: 0,
          startedAt: 2000,
          mimeType: 'audio/webm',
          durationMs: 1000,
          transcripts: ['other transcript'],
          transcript: 'other transcript',
          note: null,
        },
        {
          id: 'active-note-transcript',
          path: 'note.md',
          offset: 7,
          startedAt: 2500,
          mimeType: 'audio/webm',
          durationMs: 1000,
          transcripts: ['raw transcript'],
          transcript: 'raw transcript',
          note: null,
        },
      ],
      openInEditor: true,
    })
    try {
      await harness.controller.restore()
      const run = harness.controller.getRunToInsertTranscript()
      if (!run) throw new Error('Expected run to insert transcript')
      expect(run.id).toBe('active-note-transcript')

      harness.controller.insertTranscript(run)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(harness.replaceRange).toHaveBeenCalledTimes(1)
      expect(harness.replaceRange.mock.calls[0][0]).toContain('raw transcript')
    } finally {
      harness.restoreMocks()
    }
  })

  it('renders mobile notices as a DocumentFragment of interactive elements without a 500ms rebuild interval', async () => {
    jest.useFakeTimers()
    const startSpy = jest
      .spyOn(AudioRecorder.prototype, 'start')
      .mockResolvedValue(undefined)
    const cancelSpy = jest
      .spyOn(AudioRecorder.prototype, 'cancel')
      .mockImplementation(() => {})
    const harness = createControllerHarness({
      withDocumentNotice: true,
      openInEditor: true,
      storedNotes: [
        {
          id: 'failed-mobile',
          path: 'note.md',
          offset: 0,
          startedAt: 1000,
          mimeType: 'audio/webm',
          durationMs: 2000,
          transcripts: ['raw'],
          transcript: 'raw',
          note: null,
        },
      ],
    })
    try {
      await harness.controller.restore()
      await harness.controller.startRecording()

      const notice = harness.noticeInstances[harness.noticeInstances.length - 1]
      expect(notice.setMessage).toHaveBeenCalled()
      const callsBeforeTick = notice.setMessage.mock.calls.length

      // Verify createVoiceNoteElement was called with notice class and showError: true
      const lastTwoCalls = mockedCreateVoiceNoteElement.mock.calls.slice(-2)
      expect(lastTwoCalls.map((call) => call[1])).toEqual([
        'smtcmp-voice-note--notice',
        'smtcmp-voice-note--notice',
      ])
      expect(lastTwoCalls[0][4]).toEqual({ showError: true })
      expect(lastTwoCalls[0][2].error).toBe(
        'Obsidian closed or reloaded before processing finished.',
      )
      expect(lastTwoCalls[0][3].onInsertTranscript).toBeDefined()

      // Advancing timers must not rebuild the Notice DOM every 500ms
      jest.advanceTimersByTime(3000)
      expect(notice.setMessage).toHaveBeenCalledTimes(callsBeforeTick)
    } finally {
      harness.controller.cleanup()
      startSpy.mockRestore()
      cancelSpy.mockRestore()
      harness.restoreMocks()
      jest.useRealTimers()
    }
  })

  it('recreates a detached mobile notice on phase transitions and failures without recreating on timer ticks', async () => {
    jest.useFakeTimers()
    const startSpy = jest
      .spyOn(AudioRecorder.prototype, 'start')
      .mockResolvedValue(undefined)
    const stopSpy = jest
      .spyOn(AudioRecorder.prototype, 'stop')
      .mockResolvedValue([new Blob(['audio'], { type: 'audio/webm' })])
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    let rejectTranscribe!: (error: Error) => void
    const transcribe = jest.fn(
      () =>
        new Promise<string>((_resolve, reject) => {
          rejectTranscribe = reject
        }),
    )

    const harness = createControllerHarness({
      withDocumentNotice: true,
      openInEditor: true,
      transcribe,
    })
    const getPersistentNotices = () =>
      harness.noticeInstances.filter((n) => n.duration === 0)

    try {
      await harness.controller.startRecording()
      expect(getPersistentNotices()).toHaveLength(1)
      const recordingNotice = getPersistentNotices()[0]
      expect(recordingNotice.setMessage).toHaveBeenCalled()

      // Simulate user dismissing the notice while recording continues
      if (!recordingNotice.messageEl) throw new Error('Expected messageEl')
      recordingNotice.messageEl.isConnected = false
      jest.advanceTimersByTime(3000)
      expect(getPersistentNotices()).toHaveLength(1)

      // Transitioning to processing via stopAndInsert() must recreate a connected notice
      const stopPromise = harness.controller.stopAndInsert()
      await Promise.resolve()
      expect(getPersistentNotices()).toHaveLength(2)
      const processingNotice = getPersistentNotices()[1]
      expect(processingNotice).not.toBe(recordingNotice)
      expect(processingNotice.setMessage).toHaveBeenCalled()

      // Simulate detaching via containerEl before transcription fails
      if (!processingNotice.containerEl) throw new Error('Expected containerEl')
      processingNotice.containerEl.isConnected = false
      rejectTranscribe(new Error('Network timeout'))
      await stopPromise

      expect(getPersistentNotices()).toHaveLength(3)
      const failedNotice = getPersistentNotices()[2]
      expect(failedNotice).not.toBe(processingNotice)
      expect(failedNotice.setMessage).toHaveBeenCalled()
    } finally {
      harness.controller.cleanup()
      startSpy.mockRestore()
      stopSpy.mockRestore()
      consoleErrorSpy.mockRestore()
      harness.restoreMocks()
      jest.useRealTimers()
    }
  })

  it('recreates a detached mobile notice on retry() and restore(), and clears without recreating when no runs remain', async () => {
    const readSegmentsSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'readSegments')
      .mockResolvedValue([new Blob(['audio'], { type: 'audio/webm' })])
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    let resolveTranscribe!: (value: string) => void
    const transcribe = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveTranscribe = resolve
        }),
    )
    let resolveGenerate!: (value: string) => void
    const generate = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveGenerate = resolve
        }),
    )

    const harness = createControllerHarness({
      withDocumentNotice: true,
      openInEditor: true,
      transcribe,
      generate,
      storedNotes: [
        {
          id: 'restored-detached',
          path: 'note.md',
          offset: 0,
          startedAt: 1000,
          mimeType: 'audio/webm',
          durationMs: 2000,
          transcripts: [],
          transcript: null,
          note: null,
        },
      ],
    })
    const getPersistentNotices = () =>
      harness.noticeInstances.filter((n) => n.duration === 0)

    try {
      await harness.controller.restore()
      expect(getPersistentNotices()).toHaveLength(1)
      const restoredNotice = getPersistentNotices()[0]

      // Detach notice and call restore() again: must recreate a connected notice
      if (!restoredNotice.containerEl) throw new Error('Expected containerEl')
      restoredNotice.containerEl.isConnected = false
      await harness.controller.restore()
      expect(getPersistentNotices()).toHaveLength(2)
      const recreatedAfterRestore = getPersistentNotices()[1]
      expect(recreatedAfterRestore.setMessage).toHaveBeenCalled()

      // Detach notice and call retry(): must recreate a connected notice
      if (!recreatedAfterRestore.messageEl) {
        throw new Error('Expected messageEl')
      }
      recreatedAfterRestore.messageEl.isConnected = false
      const run = harness.controller.getRunToRetry()
      if (!run) throw new Error('Expected run to retry')
      const retryPromise = harness.controller.retry(run)
      expect(getPersistentNotices()).toHaveLength(3)
      const retryNotice = getPersistentNotices()[2]
      expect(retryNotice.setMessage).toHaveBeenCalled()

      // Wait for readSegments() to resolve and transcribe() to start, then finish transcription
      await new Promise((resolve) => setTimeout(resolve, 0))
      resolveTranscribe('hello world')
      await new Promise((resolve) => setTimeout(resolve, 0))
      // Still on the same connected notice while formatting
      expect(getPersistentNotices()).toHaveLength(3)

      // Detach notice right before formatting completes and the last run finishes:
      // once no runs remain, notice is hidden and NOT recreated
      if (!retryNotice.messageEl) throw new Error('Expected messageEl')
      retryNotice.messageEl.isConnected = false
      resolveGenerate('formatted note')
      await retryPromise

      expect(harness.controller.hasActiveRuns()).toBe(false)
      expect(getPersistentNotices()).toHaveLength(3)
      expect(retryNotice.hide).toHaveBeenCalled()
    } finally {
      harness.controller.cleanup()
      readSegmentsSpy.mockRestore()
      consoleErrorSpy.mockRestore()
      harness.restoreMocks()
    }
  })

  it('resurfaces a detached mobile notice via showNotice() only when active runs exist on mobile', async () => {
    const harness = createControllerHarness({
      withDocumentNotice: true,
      storedNotes: [
        {
          id: 'resurface-run',
          path: 'note.md',
          offset: 0,
          startedAt: 1000,
          mimeType: 'audio/webm',
          durationMs: 2000,
          transcripts: ['hello'],
          transcript: 'hello',
          note: null,
        },
      ],
    })
    const getPersistentNotices = () =>
      harness.noticeInstances.filter((n) => n.duration === 0)

    try {
      // No active runs yet: showNotice() is a no-op
      expect(harness.controller.hasActiveRuns()).toBe(false)
      harness.controller.showNotice()
      expect(getPersistentNotices()).toHaveLength(0)

      await harness.controller.restore()
      expect(harness.controller.hasActiveRuns()).toBe(true)
      expect(getPersistentNotices()).toHaveLength(1)
      const initialNotice = getPersistentNotices()[0]

      // Detach and explicitly resurface via showNotice()
      if (!initialNotice.containerEl) throw new Error('Expected containerEl')
      initialNotice.containerEl.isConnected = false
      harness.controller.showNotice()
      expect(getPersistentNotices()).toHaveLength(2)
      expect(getPersistentNotices()[1].setMessage).toHaveBeenCalled()

      // Desktop controller with statusBarEl must not create a notice on showNotice()
      const desktopStatusBar = {
        ownerDocument: harness.fakeDoc,
        empty: jest.fn(),
        toggle: jest.fn(),
        appendChild: jest.fn(),
      } as unknown as HTMLElement
      const desktopHarness = createControllerHarness({
        withDocumentNotice: true,
        statusBarEl: desktopStatusBar,
        storedNotes: [
          {
            id: 'desktop-run',
            path: 'note.md',
            offset: 0,
            startedAt: 1000,
            mimeType: 'audio/webm',
            durationMs: 2000,
            transcripts: [],
            transcript: null,
            note: null,
          },
        ],
      })
      try {
        await desktopHarness.controller.restore()
        expect(desktopHarness.controller.hasActiveRuns()).toBe(true)
        desktopHarness.controller.showNotice()
        expect(
          desktopHarness.noticeInstances.filter((n) => n.duration === 0),
        ).toHaveLength(0)
      } finally {
        desktopHarness.controller.cleanup()
        desktopHarness.restoreMocks()
      }
    } finally {
      harness.controller.cleanup()
      harness.restoreMocks()
    }
  })

  it('stops click propagation on .smtcmp-voice-note--notice containers to prevent accidental dismissal', () => {
    const actualExtension = jest.requireActual<
      typeof import('./voiceRecordingEditorExtension')
    >('./voiceRecordingEditorExtension')

    type Listener = (event: {
      preventDefault: () => void
      stopPropagation: () => void
    }) => void
    type FakeEl = {
      className: string
      title: string
      isConnected: boolean
      listeners: Record<string, Listener[]>
      classList: {
        add: (cls: string) => void
        contains: (cls: string) => boolean
      }
      createSpan: (opts?: { cls?: string; text?: string }) => FakeEl
      createEl: (
        tag: string,
        opts?: { cls?: string; text?: string; type?: string },
      ) => FakeEl
      addEventListener: (event: string, listener: Listener) => void
      dispatchClick: () => boolean
    }

    const createFakeEl = (cls = ''): FakeEl => {
      const el: FakeEl = {
        className: cls,
        title: '',
        isConnected: true,
        listeners: {},
        classList: {
          add(name: string) {
            const parts = el.className.split(/\s+/).filter(Boolean)
            if (!parts.includes(name)) {
              parts.push(name)
              el.className = parts.join(' ')
            }
          },
          contains(name: string) {
            return el.className.split(/\s+/).includes(name)
          },
        },
        createSpan: (opts) => createFakeEl(opts?.cls ?? ''),
        createEl: (_tag, opts) => createFakeEl(opts?.cls ?? ''),
        addEventListener(event, listener) {
          el.listeners[event] ??= []
          el.listeners[event].push(listener)
        },
        dispatchClick() {
          let stopped = false
          for (const listener of el.listeners.click ?? []) {
            listener({
              preventDefault: () => {},
              stopPropagation: () => {
                stopped = true
              },
            })
          }
          return stopped
        },
      }
      return el
    }

    const fakeDoc = {
      createElement: () => createFakeEl(),
    } as unknown as Document

    const actions = {
      onStop: jest.fn(),
      onCancel: jest.fn(),
      onRetry: jest.fn(),
      onInsertTranscript: jest.fn(),
    }

    const recordingNoticeEl = actualExtension.createVoiceNoteElement(
      fakeDoc,
      'smtcmp-voice-note--notice',
      { phase: 'processing', label: 'Transcribing...', startedAt: 1000 },
      actions,
    ) as unknown as FakeEl
    expect(recordingNoticeEl.dispatchClick()).toBe(true)

    const failedNoticeEl = actualExtension.createVoiceNoteElement(
      fakeDoc,
      'smtcmp-voice-note--notice',
      {
        phase: 'failed',
        label: 'Transcription failed',
        startedAt: 1000,
        error: 'Network error',
      },
      actions,
      { showError: true },
    ) as unknown as FakeEl
    expect(failedNoticeEl.dispatchClick()).toBe(true)

    const statusBarEl = actualExtension.createVoiceNoteElement(
      fakeDoc,
      'smtcmp-voice-note--statusbar',
      { phase: 'processing', label: 'Transcribing...', startedAt: 1000 },
      actions,
    ) as unknown as FakeEl
    expect(statusBarEl.dispatchClick()).toBe(false)
  })
})

describe('VoiceRecordingController bounded concurrent transcription', () => {
  function createDeferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  function createTranscriptionHarness(options: {
    segmentCount: number
    initialTranscripts?: string[]
    transcriptionConcurrency?: number
    transcribeImpl: (
      target: unknown,
      segment: Blob,
      recording: { segments: number; durationMs: number },
    ) => Promise<string>
  }) {
    let fileContent = '# Note\n'
    const file = new TFile()
    Object.assign(file, { path: 'note.md', basename: 'note' })

    const segments = Array.from(
      { length: options.segmentCount },
      (_, i) => new Blob([`segment-${i}`], { type: 'audio/webm' }),
    )

    const app = {
      loadLocalStorage: jest.fn(() => '11111111-1111-4111-8111-111111111111'),
      saveLocalStorage: jest.fn(),
      vault: {
        adapter: {
          exists: jest.fn().mockResolvedValue(false),
          list: jest.fn().mockResolvedValue({ folders: [], files: [] }),
          read: jest.fn(),
          write: jest.fn().mockResolvedValue(undefined),
          mkdir: jest.fn().mockResolvedValue(undefined),
          rmdir: jest.fn().mockResolvedValue(undefined),
        },
        getFileByPath: jest.fn((path: string) =>
          path === file.path ? file : null,
        ),
        getAbstractFileByPath: jest.fn((path: string) =>
          path === file.path ? file : null,
        ),
        process: jest.fn(
          async (_file: TFile, fn: (content: string) => string) => {
            fileContent = fn(fileContent)
            return fileContent
          },
        ),
      },
      workspace: {
        getLeavesOfType: jest.fn(() => []),
        getActiveFile: jest.fn(() => file),
        getActiveViewOfType: jest.fn(() => null),
      },
    } as unknown as App

    const listSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'list')
      .mockResolvedValue([
        {
          id: 'multi-seg-note',
          path: 'note.md',
          offset: 7,
          startedAt: 1000,
          mimeType: 'audio/webm',
          durationMs: options.segmentCount * 60_000,
          transcripts: [...(options.initialTranscripts ?? [])],
          transcript: null,
          note: null,
        },
      ])
    const readSegmentsSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'readSegments')
      .mockResolvedValue(segments)
    const saveSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'save')
      .mockResolvedValue(undefined)
    const deleteSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'delete')
      .mockResolvedValue(undefined)

    const transcribeMock = jest.fn(options.transcribeImpl)
    const generateMock = jest.fn(async (transcript: string) => transcript)

    const controller = new VoiceRecordingController({
      app,
      statusBarEl: null,
      transcriptionService: {
        getTarget: jest.fn(() => ({
          providerId: 'openai',
          model: 'whisper-1',
        })),
        transcribe: transcribeMock,
      } as unknown as TranscriptionService,
      voiceNoteGenerator: {
        generate: generateMock,
      } as unknown as VoiceNoteGenerator,
      transcriptionConcurrency: options.transcriptionConcurrency,
    })

    return {
      controller,
      segments,
      transcribeMock,
      generateMock,
      saveSpy,
      deleteSpy,
      getFileContent: () => fileContent,
      restoreMocks: () => {
        listSpy.mockRestore()
        readSegmentsSpy.mockRestore()
        saveSpy.mockRestore()
        deleteSpy.mockRestore()
      },
    }
  }

  it('caps concurrent transcriptionService.transcribe calls at default 3 and assembles segments in exact index order when later segments resolve first', async () => {
    const segmentCount = 6
    let inFlight = 0
    let maxInFlight = 0
    const observedLabels: string[] = []

    const harness = createTranscriptionHarness({
      segmentCount,
      transcribeImpl: async (_target, segment) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        const text = await segment.text()
        const index = Number(text.split('-')[1])
        // Reverse delay so later segments resolve before earlier ones.
        await new Promise((resolve) =>
          setTimeout(resolve, (segmentCount - index) * 8),
        )
        inFlight -= 1
        return `transcript-${index}`
      },
    })

    const setStateSpy = jest.spyOn(
      harness.controller as unknown as {
        setState: (run: unknown, phase: string, label: string) => void
      },
      'setState',
    )

    try {
      await harness.controller.restore()
      const run = harness.controller.getRunToRetry()
      if (!run) throw new Error('Expected a run to retry')

      await harness.controller.retry(run)

      for (const call of setStateSpy.mock.calls) {
        if (call[2].startsWith('Transcribing')) {
          observedLabels.push(call[2])
        }
      }

      expect(maxInFlight).toBe(3)
      expect(harness.transcribeMock).toHaveBeenCalledTimes(segmentCount)
      expect(harness.generateMock).toHaveBeenCalledWith(
        'transcript-0\ntranscript-1\ntranscript-2\ntranscript-3\ntranscript-4\ntranscript-5',
        expect.anything(),
      )
      expect(observedLabels).toEqual([
        'Transcribing 1/6...',
        'Transcribing 2/6...',
        'Transcribing 3/6...',
        'Transcribing 4/6...',
        'Transcribing 5/6...',
        'Transcribing 6/6...',
      ])
    } finally {
      setStateSpy.mockRestore()
      harness.restoreMocks()
    }
  })

  it('clamps transcriptionConcurrency to [1, 5]', async () => {
    for (const [configured, expectedMax] of [
      [0, 1],
      [-3, 1],
      [10, 5],
    ] as const) {
      let inFlight = 0
      let maxInFlight = 0

      const harness = createTranscriptionHarness({
        segmentCount: 7,
        transcriptionConcurrency: configured,
        transcribeImpl: async (_target, segment) => {
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          await new Promise((resolve) => setTimeout(resolve, 10))
          inFlight -= 1
          return await segment.text()
        },
      })

      try {
        await harness.controller.restore()
        const run = harness.controller.getRunToRetry()
        if (!run) throw new Error('Expected a run to retry')
        await harness.controller.retry(run)
        expect(maxInFlight).toBe(expectedMax)
      } finally {
        harness.restoreMocks()
      }
    }
  })

  it('stops dispatching queued segments and ignores late responses when run.abortController is aborted', async () => {
    const deferreds = Array.from({ length: 6 }, () => createDeferred<string>())
    const startedIndices: number[] = []

    const harness = createTranscriptionHarness({
      segmentCount: 6,
      transcribeImpl: async (_target, segment) => {
        const index = Number((await segment.text()).split('-')[1])
        startedIndices.push(index)
        return deferreds[index].promise
      },
    })

    try {
      await harness.controller.restore()
      const run = harness.controller.getRunToRetry()
      if (!run) throw new Error('Expected a run to retry')

      const retryPromise = harness.controller.retry(run)
      // Wait for initial batch of 3 segments to be dispatched.
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(startedIndices).toEqual([0, 1, 2])

      const savesBeforeAbort = harness.saveSpy.mock.calls.length
      run.abortController.abort()

      // Resolve in-flight requests late.
      deferreds[0].resolve('late-0')
      deferreds[1].resolve('late-1')
      deferreds[2].resolve('late-2')

      await retryPromise
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Queued segments 3, 4, 5 must never have been dispatched.
      expect(startedIndices).toEqual([0, 1, 2])
      // Late responses must not mutate run.transcripts or save to disk.
      expect(run.transcripts).toEqual([])
      expect(run.transcript).toBeNull()
      expect(harness.saveSpy).toHaveBeenCalledTimes(savesBeforeAbort)
      expect(harness.generateMock).not.toHaveBeenCalled()
    } finally {
      harness.restoreMocks()
    }
  })

  it('persists only the contiguous completed prefix on mid-run failure and resumes cleanly on retry', async () => {
    const deferreds = Array.from({ length: 6 }, () => createDeferred<string>())
    const startedFirstAttempt: number[] = []
    let attempt = 1
    const startedSecondAttempt: number[] = []

    const harness = createTranscriptionHarness({
      segmentCount: 6,
      transcribeImpl: async (_target, segment) => {
        const index = Number((await segment.text()).split('-')[1])
        if (attempt === 1) {
          startedFirstAttempt.push(index)
          return deferreds[index].promise
        }
        startedSecondAttempt.push(index)
        return `seg-${index}`
      },
    })

    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await harness.controller.restore()
      const run = harness.controller.getRunToRetry()
      if (!run) throw new Error('Expected a run to retry')

      const firstRetry = harness.controller.retry(run)
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(startedFirstAttempt).toEqual([0, 1, 2])

      // Segment 2 finishes first (out of order): prefix cannot advance yet.
      deferreds[2].resolve('seg-2')
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(run.transcripts).toEqual([])
      // Worker that finished segment 2 picks up segment 3.
      expect(startedFirstAttempt).toEqual([0, 1, 2, 3])

      // Segment 0 finishes: contiguous prefix advances to ['seg-0'], worker picks up segment 4.
      deferreds[0].resolve('seg-0')
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(run.transcripts).toEqual(['seg-0'])
      expect(startedFirstAttempt).toEqual([0, 1, 2, 3, 4])

      // Segment 1 fails: queued segment 5 must NOT start, and even when
      // in-flight segments 3 and 4 resolve, contiguous prefix stays ['seg-0'].
      deferreds[1].reject(new Error('transient provider failure'))
      deferreds[3].resolve('seg-3')
      deferreds[4].resolve('seg-4')

      await firstRetry
      await new Promise((resolve) => setTimeout(resolve, 10))

      expect(startedFirstAttempt).not.toContain(5)
      expect(run.phase).toBe('failed')
      expect(run.transcripts).toEqual(['seg-0'])
      expect(run.transcript).toBeNull()

      const savedTranscriptsHistory = harness.saveSpy.mock.calls.map(
        (call) => call[0].transcripts,
      )
      expect(savedTranscriptsHistory).toContainEqual(['seg-0'])
      expect(savedTranscriptsHistory.every((t) => t.length <= 1)).toBe(true)

      // Retry should resume from index 1 without re-transcribing segment 0.
      attempt = 2
      await harness.controller.retry(run)

      expect(startedSecondAttempt).toEqual([1, 2, 3, 4, 5])
      expect(harness.generateMock).toHaveBeenCalledWith(
        'seg-0\nseg-1\nseg-2\nseg-3\nseg-4\nseg-5',
        expect.anything(),
      )
    } finally {
      errorSpy.mockRestore()
      harness.restoreMocks()
    }
  })
})

describe('VoiceRecordingController active source labels and warnings', () => {
  const mockedNotice = Notice as unknown as jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    mockedNotice.mockImplementation(() => ({
      setMessage: jest.fn(),
      hide: jest.fn(),
    }))
  })

  it('updates recording label for mixed sources and shows warnings only while recording is active', async () => {
    type RecorderCallbacks = {
      onWarning?: (message: string) => void
      onSourcesChanged?: (sources: {
        microphone: boolean
        systemAudio: boolean
      }) => void
    }
    type RecorderWithCallbacks = { callbacks: RecorderCallbacks }

    let capturedCallbacks: RecorderCallbacks | undefined
    const activeSourcesSpy = jest
      .spyOn(AudioRecorder.prototype, 'activeSources', 'get')
      .mockReturnValue({ microphone: true, systemAudio: true })
    const startSpy = jest
      .spyOn(AudioRecorder.prototype, 'start')
      .mockImplementation(async function (this: unknown) {
        capturedCallbacks = (this as RecorderWithCallbacks).callbacks
      })
    const stopSpy = jest
      .spyOn(AudioRecorder.prototype, 'stop')
      .mockResolvedValue([new Blob(['audio'], { type: 'audio/webm' })])

    const file = new TFile()
    Object.assign(file, { path: 'meeting.md', basename: 'meeting' })
    const openView = Object.assign(
      Object.create(MarkdownView.prototype) as MarkdownView,
      {
        file,
        getMode: () => 'source',
        editor: {
          getValue: () => '',
          getCursor: () => ({ line: 0, ch: 0 }),
          posToOffset: () => 0,
          offsetToPos: (offset: number) => ({ line: 0, ch: offset }),
          replaceRange: jest.fn(),
        },
      },
    )

    const app = {
      loadLocalStorage: jest.fn(() => '11111111-1111-4111-8111-111111111111'),
      saveLocalStorage: jest.fn(),
      vault: {
        adapter: {
          exists: jest.fn().mockResolvedValue(false),
          list: jest.fn().mockResolvedValue({ folders: [], files: [] }),
          read: jest.fn(),
          write: jest.fn().mockResolvedValue(undefined),
          mkdir: jest.fn().mockResolvedValue(undefined),
          rmdir: jest.fn().mockResolvedValue(undefined),
        },
        getFileByPath: jest.fn(() => file),
        getAbstractFileByPath: jest.fn(() => file),
        process: jest.fn(
          async (_file: TFile, fn: (content: string) => string) => fn(''),
        ),
      },
      workspace: {
        getLeavesOfType: jest.fn(() => [{ view: openView }]),
        getActiveFile: jest.fn(() => file),
        getActiveViewOfType: jest.fn(() => openView),
      },
    } as unknown as App

    const saveSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'save')
      .mockResolvedValue(undefined)
    const deleteSpy = jest
      .spyOn(VoiceNoteStore.prototype, 'delete')
      .mockResolvedValue(undefined)

    const controller = new VoiceRecordingController({
      app,
      statusBarEl: null,
      transcriptionService: {
        getTarget: jest.fn(() => ({
          providerId: 'openai',
          model: 'whisper-1',
        })),
        transcribe: jest.fn().mockResolvedValue('hello'),
      } as unknown as TranscriptionService,
      voiceNoteGenerator: {
        generate: jest.fn().mockResolvedValue('formatted'),
      } as unknown as VoiceNoteGenerator,
    })

    try {
      await controller.startRecording()
      const run = controller.getRunToCancel()
      if (!run) throw new Error('Expected active recording run')
      expect(run.label).toBe('Voice note (mic + system)')

      capturedCallbacks?.onWarning?.('System audio dropped.')
      expect(mockedNotice).toHaveBeenCalledWith('System audio dropped.', 8000)

      capturedCallbacks?.onSourcesChanged?.({
        microphone: true,
        systemAudio: false,
      })
      expect(run.label).toBe('Voice note')

      mockedNotice.mockClear()
      await controller.stopAndInsert()

      capturedCallbacks?.onWarning?.('Late warning after stop.')
      expect(mockedNotice).not.toHaveBeenCalledWith(
        'Late warning after stop.',
        8000,
      )
    } finally {
      activeSourcesSpy.mockRestore()
      startSpy.mockRestore()
      stopSpy.mockRestore()
      saveSpy.mockRestore()
      deleteSpy.mockRestore()
    }
  })
})
