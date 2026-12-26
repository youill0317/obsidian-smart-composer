import {
  EditorSelection,
  EditorState,
  TransactionSpec,
} from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { App, Editor, MarkdownView, Platform, TFile } from 'obsidian'

import { APPLY_VIEW_TYPE } from '../../constants'
import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../settings/schema/setting.types'
import { LLMResponseStreaming } from '../../types/llm/response'
import { BaseLLMProvider } from '../llm/base'
import { LLMAPIKeyNotSetException } from '../llm/exception'

import { InlineQuickAskController } from './inlineQuickAskController'

type FakeEditorView = {
  state: EditorState
  dispatch: (spec: TransactionSpec) => void
  focus: jest.Mock
  dom: { ownerDocument: Document }
}

function createFakeEditorView(
  doc: string,
  selection: { anchor: number; head?: number },
  controller: InlineQuickAskController,
): FakeEditorView {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.single(
      selection.anchor,
      selection.head ?? selection.anchor,
    ),
    extensions: [controller.editorExtension],
  })

  const view: FakeEditorView = {
    get state() {
      return state
    },
    set state(next: EditorState) {
      state = next
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state
    },
    focus: jest.fn(),
    dom: { ownerDocument: {} as Document },
  }

  return view
}

function makeChunk(content: string): LLMResponseStreaming {
  return {
    id: 'chunk-1',
    model: 'test-model',
    object: 'chat.completion.chunk',
    choices: [
      {
        finish_reason: null,
        delta: { content },
      },
    ],
  }
}

describe('InlineQuickAskController', () => {
  let settings: SmartComposerSettings
  let onAddSelectionToChat: jest.Mock
  let onSendToChat: jest.Mock
  let openSettings: jest.Mock
  let copyToClipboard: jest.Mock
  let setViewState: jest.Mock
  let getLeaf: jest.Mock
  let mockFile: TFile
  let mockSave: jest.Mock
  let activeMarkdownView: MarkdownView | null

  beforeEach(() => {
    ;(Platform as { isMobile: boolean }).isMobile = false
    settings = smartComposerSettingsSchema.parse({})
    onAddSelectionToChat = jest.fn().mockResolvedValue(undefined)
    onSendToChat = jest.fn().mockResolvedValue(undefined)
    openSettings = jest.fn()
    copyToClipboard = jest.fn().mockResolvedValue(undefined)
    setViewState = jest.fn().mockResolvedValue(undefined)
    getLeaf = jest.fn(() => ({ setViewState }))
    mockFile = {
      path: 'notes/active.md',
      name: 'active.md',
      stat: { mtime: 123456 },
    } as unknown as TFile
    mockSave = jest.fn().mockResolvedValue(undefined)
    activeMarkdownView = Object.assign(
      Object.create(MarkdownView.prototype) as MarkdownView,
      {
        file: mockFile,
        save: mockSave,
      },
    )
  })

  function createController(
    streamResponseImpl?: BaseLLMProvider<never>['streamResponse'],
  ) {
    const getModelClient = streamResponseImpl
      ? jest.fn(() => ({
          providerClient: {
            streamResponse: streamResponseImpl,
          } as unknown as BaseLLMProvider<never>,
          model: settings.chatModels[0],
        }))
      : undefined

    const controller = new InlineQuickAskController({
      app: {
        workspace: {
          getActiveViewOfType: jest.fn(() => activeMarkdownView),
          getLeaf,
        },
      } as unknown as App,
      getSettings: () => settings,
      setSettings: jest.fn(),
      openSettings,
      onAddSelectionToChat,
      onSendToChat,
      getModelClient,
      copyToClipboard,
    })

    return { controller, getModelClient }
  }

  it('keeps floating selection toolbar off by default and shows it only on non-empty desktop selections when enabled and panel is closed', () => {
    const { controller } = createController()
    const view = createFakeEditorView(
      'Hello world',
      { anchor: 0, head: 5 },
      controller,
    )

    // Default off -> toolbar hidden even with non-empty selection
    expect(settings.chatOptions.enableSelectionToolbar).toBe(false)
    expect(view.state.field(controller.selectionToolbarField)).toBeNull()

    // Opt in -> toolbar shown on non-empty desktop selection
    settings = {
      ...settings,
      chatOptions: { ...settings.chatOptions, enableSelectionToolbar: true },
    }
    view.dispatch({ selection: EditorSelection.single(0, 5) })
    expect(view.state.field(controller.selectionToolbarField)).not.toBeNull()

    // Empty selection -> toolbar hidden
    view.dispatch({ selection: EditorSelection.cursor(3) })
    expect(view.state.field(controller.selectionToolbarField)).toBeNull()

    // Restore selection, then disable setting -> toolbar hidden
    view.dispatch({ selection: EditorSelection.single(0, 5) })
    expect(view.state.field(controller.selectionToolbarField)).not.toBeNull()

    settings = {
      ...settings,
      chatOptions: { ...settings.chatOptions, enableSelectionToolbar: false },
    }
    view.dispatch({ selection: EditorSelection.single(1, 5) })
    expect(view.state.field(controller.selectionToolbarField)).toBeNull()

    // Re-enable on mobile -> toolbar hidden
    settings = {
      ...settings,
      chatOptions: { ...settings.chatOptions, enableSelectionToolbar: true },
    }
    ;(Platform as { isMobile: boolean }).isMobile = true
    view.dispatch({ selection: EditorSelection.single(0, 5) })
    expect(view.state.field(controller.selectionToolbarField)).toBeNull()

    // Back to desktop, open Quick Ask -> toolbar hidden while panel is open
    ;(Platform as { isMobile: boolean }).isMobile = false
    view.dispatch({ selection: EditorSelection.single(0, 5) })
    expect(view.state.field(controller.selectionToolbarField)).not.toBeNull()

    controller.openForView(view as unknown as EditorView)
    expect(view.state.field(controller.selectionToolbarField)).toBeNull()
  })

  it('enforces one active Quick Ask panel per EditorView', () => {
    const { controller } = createController()
    const view = createFakeEditorView(
      'First line\nSecond line',
      { anchor: 0, head: 5 },
      controller,
    )

    const firstId = controller.openForView(view as unknown as EditorView)
    expect(view.state.field(controller.quickAskField)?.sessionId).toBe(firstId)

    const secondId = controller.openForView(view as unknown as EditorView)
    expect(secondId).not.toBe(firstId)
    expect(view.state.field(controller.quickAskField)?.sessionId).toBe(secondId)
    expect(controller.getSessionSnapshot(firstId)).toBeNull()
  })

  it('streams tokens, supports inline follow-ups, and opens Apply View for the mapped selection replacement without mutating the editor directly', async () => {
    const streamResponse = jest.fn(async (_model, request) => {
      const lastUser = request.messages[request.messages.length - 1]
      const reply =
        typeof lastUser.content === 'string' &&
        lastUser.content.includes('shorter')
          ? ['Concise ', 'version']
          : ['Initial ', 'draft']
      return (async function* () {
        for (const token of reply) {
          yield makeChunk(token)
        }
      })()
    })

    const { controller } = createController(streamResponse)
    const view = createFakeEditorView(
      'Intro\nOld text here\nOutro',
      { anchor: 6, head: 19 },
      controller,
    )

    const sessionId = controller.openForView(view as unknown as EditorView)
    await controller.submitPrompt(sessionId, 'Rewrite this')

    // Simulate a live document edit BEFORE the anchored selection while panel is open.
    view.dispatch({ changes: { from: 0, insert: 'Header\n' } })

    // Send an inline follow-up prompt in the same panel.
    await controller.submitPrompt(sessionId, 'Make it shorter')

    const snapshot = controller.getSessionSnapshot(sessionId)
    expect(snapshot?.turns).toEqual([
      { role: 'user', content: 'Rewrite this' },
      { role: 'assistant', content: 'Initial draft' },
      { role: 'user', content: 'Make it shorter' },
      { role: 'assistant', content: 'Concise version' },
    ])

    const replaced = await controller.replaceSelection(sessionId)
    expect(replaced).toBe(true)
    // Editor document remains untouched until confirmed in Apply View
    expect(view.state.doc.toString()).toBe(
      'Header\nIntro\nOld text here\nOutro',
    )
    expect(mockSave).toHaveBeenCalledTimes(1)
    expect(getLeaf).toHaveBeenCalledWith(true)
    expect(setViewState).toHaveBeenCalledWith({
      type: APPLY_VIEW_TYPE,
      active: true,
      state: {
        file: mockFile,
        originalContent: 'Header\nIntro\nOld text here\nOutro',
        originalMtime: 123456,
        newContent: 'Header\nIntro\nConcise version\nOutro',
      },
    })
    expect(view.state.field(controller.quickAskField)).toBeNull()
  })

  it('opens Apply View for insertion at the mapped cursor offset and copies raw output to clipboard', async () => {
    const streamResponse = jest.fn(async () =>
      (async function* () {
        yield makeChunk('Generated paragraph.')
      })(),
    )

    const { controller } = createController(streamResponse)
    const view = createFakeEditorView(
      'Line 1\nLine 2',
      { anchor: 6 },
      controller,
    )

    const sessionId = controller.openForView(view as unknown as EditorView)
    await controller.submitPrompt(sessionId, 'Draft a sentence')

    expect(await controller.copyResult(sessionId)).toBe(true)
    expect(copyToClipboard).toHaveBeenCalledWith('Generated paragraph.')

    // Edit document before cursor while panel is open
    view.dispatch({ changes: { from: 0, insert: 'Top\n' } })

    expect(await controller.insertAtCursor(sessionId)).toBe(true)
    // Editor document remains untouched until confirmed in Apply View
    expect(view.state.doc.toString()).toBe('Top\nLine 1\nLine 2')
    expect(setViewState).toHaveBeenCalledWith({
      type: APPLY_VIEW_TYPE,
      active: true,
      state: {
        file: mockFile,
        originalContent: 'Top\nLine 1\nLine 2',
        originalMtime: 123456,
        newContent: 'Top\nLine 1Generated paragraph.\nLine 2',
      },
    })
    expect(view.state.field(controller.quickAskField)).toBeNull()
  })

  it('does not mutate the document or close the panel if no active note file is available for Apply View', async () => {
    activeMarkdownView = null
    const streamResponse = jest.fn(async () =>
      (async function* () {
        yield makeChunk('Proposed edit')
      })(),
    )

    const { controller } = createController(streamResponse)
    const view = createFakeEditorView(
      'Original note',
      { anchor: 0, head: 8 },
      controller,
    )

    const sessionId = controller.openForView(view as unknown as EditorView)
    await controller.submitPrompt(sessionId, 'Rewrite')

    expect(await controller.replaceSelection(sessionId)).toBe(false)
    expect(view.state.doc.toString()).toBe('Original note')
    expect(setViewState).not.toHaveBeenCalled()
    expect(view.state.field(controller.quickAskField)?.sessionId).toBe(
      sessionId,
    )
  })

  it('aborts an active stream cleanly on cancelStream and cleanup', async () => {
    let capturedSignal: AbortSignal | undefined
    let resolveFirstChunk!: () => void
    const firstChunkYielded = new Promise<void>((resolve) => {
      resolveFirstChunk = resolve
    })
    const streamResponse = jest.fn(async (_model, _request, options) => {
      capturedSignal = options?.signal
      return (async function* () {
        yield makeChunk('Partial ')
        resolveFirstChunk()
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5000)
          options?.signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            const err = new Error('Aborted')
            err.name = 'AbortError'
            reject(err)
          })
        })
        yield makeChunk('never reached')
      })()
    })

    const { controller } = createController(streamResponse)
    const view = createFakeEditorView(
      'Hello world',
      { anchor: 0, head: 5 },
      controller,
    )

    const sessionId = controller.openForView(view as unknown as EditorView)
    const pending = controller.submitPrompt(sessionId, 'Stream slowly')

    await firstChunkYielded
    await Promise.resolve()

    controller.cancelStream(sessionId)
    await pending

    expect(capturedSignal?.aborted).toBe(true)
    const snapshot = controller.getSessionSnapshot(sessionId)
    expect(snapshot?.status).toBe('idle')
    expect(snapshot?.error).toBeNull()
    expect(snapshot?.turns[1]?.content).toBe('Partial ')

    controller.cleanup()
    expect(controller.getSessionSnapshot(sessionId)).toBeNull()
  })

  it('surfaces missing API key errors inline and supports retry', async () => {
    let shouldFail = true
    const streamResponse = jest.fn(async () => {
      if (shouldFail) {
        throw new LLMAPIKeyNotSetException('OpenAI API key is not set.')
      }
      return (async function* () {
        yield makeChunk('Recovered output')
      })()
    })

    const { controller } = createController(streamResponse)
    const view = createFakeEditorView('Note', { anchor: 4 }, controller)
    const sessionId = controller.openForView(view as unknown as EditorView)

    await controller.submitPrompt(sessionId, 'Help me')

    const errored = controller.getSessionSnapshot(sessionId)
    expect(errored?.status).toBe('error')
    expect(errored?.error?.category).toBe('auth')
    expect(errored?.error?.openSettingsRecommended).toBe(true)
    expect(errored?.lastFailedPrompt).toBe('Help me')

    shouldFail = false
    controller.retryLastPrompt(sessionId)
    await new Promise((resolve) => setTimeout(resolve, 10))

    const recovered = controller.getSessionSnapshot(sessionId)
    expect(recovered?.status).toBe('idle')
    expect(recovered?.error).toBeNull()
    expect(recovered?.turns).toEqual([
      { role: 'user', content: 'Help me' },
      { role: 'assistant', content: 'Recovered output' },
    ])
  })

  it('hands off selected block and prompt context to ChatView and closes the inline panel', async () => {
    const streamResponse = jest.fn(async () =>
      (async function* () {
        yield makeChunk('Quick answer')
      })(),
    )

    const mockFile = { path: 'notes/test.md', name: 'test.md' } as TFile
    const mockEditor = {
      getSelection: jest.fn(() => 'Second line'),
      getCursor: jest.fn((which: 'from' | 'to') =>
        which === 'from' ? { line: 1, ch: 0 } : { line: 1, ch: 11 },
      ),
      getValue: jest.fn(() => 'First line\nSecond line\nThird line'),
      setSelection: jest.fn(),
      offsetToPos: jest.fn(),
    } as unknown as Editor

    const mockMarkdownView = Object.assign(
      Object.create(MarkdownView.prototype) as MarkdownView,
      {
        file: mockFile,
        editor: mockEditor,
      },
    )

    const controller = new InlineQuickAskController({
      app: {
        workspace: {
          getActiveViewOfType: jest.fn(() => mockMarkdownView),
        },
      } as unknown as App,
      getSettings: () => settings,
      setSettings: jest.fn(),
      openSettings,
      onAddSelectionToChat,
      onSendToChat,
      getModelClient: jest.fn(() => ({
        providerClient: {
          streamResponse,
        } as unknown as BaseLLMProvider<never>,
        model: settings.chatModels[0],
      })),
      copyToClipboard,
    })

    const view = createFakeEditorView(
      'First line\nSecond line\nThird line',
      { anchor: 11, head: 22 },
      controller,
    )

    const sessionId = controller.openForView(view as unknown as EditorView)
    await controller.submitPrompt(sessionId, 'Explain this line')
    await controller.sendToChat(sessionId, 'Can we go deeper?')

    expect(view.state.field(controller.quickAskField)).toBeNull()
    expect(controller.getSessionSnapshot(sessionId)).toBeNull()
    expect(onSendToChat).toHaveBeenCalledWith({
      selectedBlock: {
        content: 'Second line',
        file: mockFile,
        startLine: 2,
        endLine: 2,
      },
      promptText:
        'Prompt: Explain this line\n\nResponse:\nQuick answer\n\nCan we go deeper?',
    })
  })
})
