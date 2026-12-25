import {
  EditorState,
  Extension,
  Prec,
  StateEffect,
  StateField,
} from '@codemirror/state'
import {
  Decoration,
  DecorationSet,
  EditorView,
  Tooltip,
  ViewPlugin,
  WidgetType,
  keymap,
  showTooltip,
} from '@codemirror/view'
import { Platform } from 'obsidian'
import React from 'react'
import { Root, createRoot } from 'react-dom/client'

import { InlineQuickAskPanel } from '../../components/quick-ask/InlineQuickAskPanel'

import {
  QuickAskAnchor,
  QuickAskPanelActions,
  QuickAskSessionSnapshot,
  mapAnchorThroughChanges,
} from './quickAskTypes'

export type QuickAskFieldState = {
  sessionId: string
  anchor: QuickAskAnchor
}

export const openQuickAskEffect = StateEffect.define<QuickAskFieldState>()
export const closeQuickAskEffect = StateEffect.define()
export const refreshToolbarEffect = StateEffect.define()

export type QuickAskExtensionCallbacks = {
  isToolbarEnabled: () => boolean
  onToolbarQuickAsk: (view: EditorView) => void
  onToolbarAddToChat: (view: EditorView) => void
  getSessionSnapshot: (sessionId: string) => QuickAskSessionSnapshot | null
  subscribeSession: (sessionId: string, listener: () => void) => () => void
  getPanelActions: (sessionId: string) => QuickAskPanelActions
  onWidgetDestroyed: (sessionId: string) => void
  onViewDestroyed: (view: EditorView) => void
  onEscape: (view: EditorView, sessionId: string) => void
}

class QuickAskWidget extends WidgetType {
  private root: Root | null = null

  constructor(
    readonly sessionId: string,
    private readonly callbacks: QuickAskExtensionCallbacks,
  ) {
    super()
  }

  eq(other: QuickAskWidget): boolean {
    return this.sessionId === other.sessionId
  }

  toDOM(view: EditorView): HTMLElement {
    const container = view.dom.ownerDocument.createElement('div')
    container.className = 'smtcmp-quick-ask-widget'
    container.addEventListener('mousedown', (event) => {
      event.stopPropagation()
    })

    const root = createRoot(container)
    this.root = root
    root.render(
      React.createElement(InlineQuickAskPanel, {
        getSnapshot: () => this.callbacks.getSessionSnapshot(this.sessionId),
        subscribe: (listener) =>
          this.callbacks.subscribeSession(this.sessionId, listener),
        actions: this.callbacks.getPanelActions(this.sessionId),
      }),
    )

    return container
  }

  destroy(_dom: HTMLElement): void {
    this.root?.unmount()
    this.root = null
    this.callbacks.onWidgetDestroyed(this.sessionId)
  }

  ignoreEvent(): boolean {
    return true
  }
}

export function createSelectionToolbarElement(
  doc: Document,
  onQuickAsk: () => void,
  onAddToChat: () => void,
): HTMLElement {
  const container = doc.createElement('div')
  container.className = 'smtcmp-selection-toolbar'
  container.setAttribute('role', 'toolbar')
  container.setAttribute('aria-label', 'Selection actions')

  const preventSelectionLoss = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
  }

  container.addEventListener('mousedown', preventSelectionLoss)

  const addButton = (label: string, onClick: () => void, primary = false) => {
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = primary
      ? 'smtcmp-selection-toolbar__btn smtcmp-selection-toolbar__btn--primary'
      : 'smtcmp-selection-toolbar__btn'
    button.textContent = label
    button.addEventListener('mousedown', preventSelectionLoss)
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      onClick()
    })
    container.appendChild(button)
  }

  addButton('Quick Ask', onQuickAsk, true)
  addButton('Add to chat', onAddToChat)

  return container
}

export function createQuickAskEditorExtension(
  callbacks: QuickAskExtensionCallbacks,
): {
  extension: Extension
  quickAskField: StateField<QuickAskFieldState | null>
  selectionToolbarField: StateField<Tooltip | null>
  getViews: () => Set<EditorView>
  refreshToolbars: () => void
  closeAllViews: () => void
} {
  const views = new Set<EditorView>()

  const quickAskField = StateField.define<QuickAskFieldState | null>({
    create: () => null,
    update(value, tr) {
      let next = value
      if (next && tr.docChanged) {
        next = {
          ...next,
          anchor: mapAnchorThroughChanges(next.anchor, (pos, assoc) =>
            tr.changes.mapPos(pos, assoc),
          ),
        }
      }

      for (const effect of tr.effects) {
        if (effect.is(closeQuickAskEffect)) {
          next = null
        } else if (effect.is(openQuickAskEffect)) {
          next = effect.value
        }
      }

      return next
    },
  })

  const buildDecorations = (state: EditorState): DecorationSet => {
    const active = state.field(quickAskField, false)
    if (!active) return Decoration.none

    const decorations = []
    const { from, to, hasSelection } = active.anchor
    const clampedFrom = Math.max(0, Math.min(from, state.doc.length))
    const clampedTo = Math.max(clampedFrom, Math.min(to, state.doc.length))

    if (hasSelection && clampedFrom < clampedTo) {
      decorations.push(
        Decoration.mark({
          class: 'smtcmp-quick-ask-anchor-highlight',
        }).range(clampedFrom, clampedTo),
      )
    }

    const anchorLine = state.doc.lineAt(clampedTo)
    decorations.push(
      Decoration.widget({
        widget: new QuickAskWidget(active.sessionId, callbacks),
        block: true,
        side: 1,
      }).range(anchorLine.to),
    )

    return Decoration.set(decorations, true)
  }

  const quickAskDecorations = EditorView.decorations.compute(
    [quickAskField],
    buildDecorations,
  )

  const computeSelectionToolbar = (state: EditorState): Tooltip | null => {
    if (Platform.isMobile) return null
    if (!callbacks.isToolbarEnabled()) return null
    if (state.field(quickAskField, false) !== null) return null

    const main = state.selection.main
    if (main.empty) return null

    return {
      pos: main.from,
      end: main.to,
      above: true,
      strictSide: false,
      arrow: false,
      create: (view) => ({
        dom: createSelectionToolbarElement(
          view.dom.ownerDocument,
          () => callbacks.onToolbarQuickAsk(view),
          () => callbacks.onToolbarAddToChat(view),
        ),
      }),
    }
  }

  const selectionToolbarField = StateField.define<Tooltip | null>({
    create: (state) => computeSelectionToolbar(state),
    update(tooltip, tr) {
      const hasRelevantEffect = tr.effects.some(
        (effect) =>
          effect.is(openQuickAskEffect) ||
          effect.is(closeQuickAskEffect) ||
          effect.is(refreshToolbarEffect),
      )
      if (!tr.docChanged && !tr.selection && !hasRelevantEffect) {
        return tooltip
      }
      return computeSelectionToolbar(tr.state)
    },
    provide: (field) => showTooltip.from(field),
  })

  const viewTracker = ViewPlugin.fromClass(
    class {
      constructor(private readonly view: EditorView) {
        views.add(view)
      }

      destroy() {
        views.delete(this.view)
        callbacks.onViewDestroyed(this.view)
      }
    },
  )

  const escapeKeymap = Prec.high(
    keymap.of([
      {
        key: 'Escape',
        run: (view) => {
          const active = view.state.field(quickAskField, false)
          if (!active) return false
          callbacks.onEscape(view, active.sessionId)
          return true
        },
      },
    ]),
  )

  return {
    extension: [
      quickAskField,
      quickAskDecorations,
      selectionToolbarField,
      viewTracker,
      escapeKeymap,
    ],
    quickAskField,
    selectionToolbarField,
    getViews: () => views,
    refreshToolbars: () => {
      views.forEach((view) => {
        view.dispatch({ effects: refreshToolbarEffect.of(null) })
      })
    },
    closeAllViews: () => {
      views.forEach((view) => {
        if (view.state.field(quickAskField, false)) {
          view.dispatch({ effects: closeQuickAskEffect.of(null) })
        }
      })
    },
  }
}
