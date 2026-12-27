import { EditorState, Extension } from '@codemirror/state'
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from '@codemirror/view'
import { TFile, editorInfoField } from 'obsidian'

import { formatDurationMs } from './audioUtils'

export type VoiceNoteState = {
  phase:
    | 'starting'
    | 'recording'
    | 'processing'
    | 'ready'
    | 'inserting'
    | 'failed'
  label: string
  startedAt: number
  error?: string
}

type VoiceNoteTarget = {
  // null when the note was gone when the voice note was restored
  file: TFile | null
  offset: number
}

export type VoiceNote = VoiceNoteState & VoiceNoteTarget

export type VoiceNoteActions = {
  onStop: () => void
  onCancel: () => void
  onRetry: () => void
  onReview?: () => void
  // Only for a failed voice note with a transcript but no formatted note
  onInsertTranscript?: () => void
}

type VoiceNoteMarkerCallbacks<T extends VoiceNote> = {
  getVoiceNotes: () => T[]
  getActions: (voiceNote: T) => VoiceNoteActions
  onTargetMoved: (voiceNote: T, offset: number) => void
}

export type VoiceNoteElementOptions = {
  showError?: boolean
}

/** Builds the state and controls shown in the note, status bar, and notice. */
export function createVoiceNoteElement(
  doc: Document,
  className: string,
  { phase, label, startedAt, error }: VoiceNoteState,
  { onStop, onCancel, onRetry, onReview, onInsertTranscript }: VoiceNoteActions,
  options?: VoiceNoteElementOptions,
): HTMLElement {
  const container = doc.createElement('span')
  container.className = `smtcmp-voice-note ${className}`
  if (container.classList.contains('smtcmp-voice-note--notice')) {
    // Prevent taps on non-button notice content from bubbling to Obsidian and
    // dismissing the persistent mobile controls notice.
    container.addEventListener('click', (event) => event.stopPropagation())
  }

  const addSpan = (name: string, text = '') =>
    container.createSpan({ cls: `smtcmp-voice-note__${name}`, text })
  const addButton = (
    parent: HTMLElement,
    text: string,
    onClick: () => void,
    modifier?: string,
  ) => {
    const button = parent.createEl('button', {
      cls: `smtcmp-voice-note__btn${
        modifier ? ` smtcmp-voice-note__btn--${modifier}` : ''
      }`,
      text,
      type: 'button',
    })
    // Keeps the focus and the cursor in the editor.
    button.addEventListener('mousedown', (event) => event.preventDefault())
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      onClick()
    })
  }

  if (phase === 'failed') {
    addSpan('label', label).classList.add('smtcmp-voice-note__label--failed')
    container.title = error ?? ''
    if (options?.showError && error) {
      addSpan('error', error)
    }
    const actions = addSpan('actions')
    addButton(actions, 'Retry', onRetry)
    if (onInsertTranscript) {
      addButton(actions, 'Insert transcript', onInsertTranscript)
    }
    addButton(actions, 'Discard', onCancel, 'discard')
    return container
  }

  if (phase === 'ready') {
    addSpan('label', label)
    const actions = addSpan('actions')
    if (onReview) {
      addButton(actions, 'Review', onReview)
    }
    addButton(actions, 'Discard', onCancel, 'discard')
    return container
  }

  if (phase === 'recording') {
    container.createSpan({ cls: 'smtcmp-live-dot smtcmp-live-dot--listening' })
  } else {
    addSpan('spinner')
  }
  addSpan('label', label)
  if (phase === 'recording') {
    const getElapsed = () => formatDurationMs(Date.now() - startedAt)
    const timer = addSpan('timer', getElapsed())
    const interval = setInterval(() => {
      if (container.isConnected) timer.textContent = getElapsed()
      else clearInterval(interval)
    }, 500)
  }
  if (phase !== 'inserting') {
    const actions = addSpan('actions')
    if (phase === 'recording') addButton(actions, 'Stop', onStop, 'stop')
    addButton(actions, 'Cancel', onCancel)
  }
  return container
}

class VoiceNoteWidget extends WidgetType {
  // A copy, as the voice note changes in place and the widget is compared
  // with the one shown before.
  private readonly state: VoiceNoteState

  constructor(
    private readonly voiceNote: VoiceNote,
    private readonly actions: VoiceNoteActions,
  ) {
    super()
    const { phase, label, startedAt, error } = voiceNote
    this.state = { phase, label, startedAt, error }
  }

  eq(other: VoiceNoteWidget): boolean {
    return (
      this.voiceNote === other.voiceNote &&
      this.state.phase === other.state.phase &&
      this.state.label === other.state.label &&
      this.state.startedAt === other.state.startedAt &&
      this.state.error === other.state.error &&
      Boolean(this.actions.onReview) === Boolean(other.actions.onReview) &&
      Boolean(this.actions.onInsertTranscript) ===
        Boolean(other.actions.onInsertTranscript)
    )
  }

  toDOM(view: EditorView): HTMLElement {
    return createVoiceNoteElement(
      view.dom.ownerDocument,
      'smtcmp-voice-note--inline',
      this.state,
      this.actions,
    )
  }
}

function getFile(state: EditorState): TFile | null {
  return state.field(editorInfoField).file
}

/**
 * Shows each voice note at its target position in every editor of its note,
 * and keeps that position in step with edits. Edits also arrive while the
 * editor is not focused, e.g. from another pane or from sync.
 */
export function createVoiceNoteMarker<T extends VoiceNote>(
  callbacks: VoiceNoteMarkerCallbacks<T>,
): {
  extension: Extension
  refresh: () => void
} {
  const views = new Set<EditorView>()

  class VoiceNoteMarker {
    decorations: DecorationSet = Decoration.none
    // The position in this editor's document of each voice note of its note.
    private positions = new Map<T, number>()

    constructor(private readonly view: EditorView) {
      views.add(view)
      this.show(view.state)
    }

    update({ docChanged, changes, state }: ViewUpdate) {
      if (docChanged) {
        const file = getFile(state)
        this.positions.forEach((position, voiceNote) => {
          if (voiceNote.file !== file) return
          const moved = changes.mapPos(position, 1)
          if (moved === position) return
          this.positions.set(voiceNote, moved)
          callbacks.onTargetMoved(voiceNote, moved)
        })
      }
      this.show(state)
    }

    destroy() {
      views.delete(this.view)
    }

    private show(state: EditorState) {
      const file = getFile(state)
      const positions = new Map<T, number>()
      for (const voiceNote of callbacks.getVoiceNotes()) {
        if (!file || voiceNote.file !== file) continue
        // The note may have been edited while it was not open.
        positions.set(
          voiceNote,
          this.positions.get(voiceNote) ??
            Math.min(voiceNote.offset, state.doc.length),
        )
      }
      this.positions = positions
      this.decorations = Decoration.set(
        [...positions].map(([voiceNote, position]) =>
          Decoration.widget({
            widget: new VoiceNoteWidget(
              voiceNote,
              callbacks.getActions(voiceNote),
            ),
            side: 1,
          }).range(position),
        ),
        true,
      )
    }
  }

  return {
    extension: ViewPlugin.fromClass(VoiceNoteMarker, {
      decorations: (marker) => marker.decorations,
    }),
    refresh: () => {
      views.forEach((view) => view.dispatch({}))
    },
  }
}
