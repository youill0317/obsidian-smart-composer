import { App, MarkdownView, TFile } from 'obsidian'

import { TranscriptionService } from './transcriptionService'
import { VoiceNoteGenerator } from './voiceNoteGenerator'
import { VoiceNoteStore } from './voiceNoteStore'
import { VoiceRecordingController } from './voiceRecordingController'

jest.mock('lodash.debounce', () => ({
  __esModule: true,
  default: (fn: (...args: unknown[]) => unknown) => {
    const wrapped = (...args: unknown[]) => fn(...args)
    wrapped.flush = jest.fn()
    return wrapped
  },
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
