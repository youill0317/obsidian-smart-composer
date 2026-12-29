import {
  InitialConfigType,
  InitialEditorStateType,
  LexicalComposer,
} from '@lexical/react/LexicalComposer'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { EditorRefPlugin } from '@lexical/react/LexicalEditorRefPlugin'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin'
import { OnChangePlugin } from '@lexical/react/LexicalOnChangePlugin'
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin'
import { EditorState, LexicalEditor, SerializedEditorState } from 'lexical'
import { Platform } from 'obsidian'
import { RefObject, useCallback, useEffect, useRef } from 'react'

import { useApp } from '../../../contexts/app-context'
import { SendShortcut } from '../../../settings/schema/setting.types'
import { MentionableImage } from '../../../types/mentionable'
import {
  fuzzySearch,
  warmupFuzzySearchTargets,
} from '../../../utils/fuzzy-search'

import DragDropPaste from './plugins/image/DragDropPastePlugin'
import ImagePastePlugin from './plugins/image/ImagePastePlugin'
import AutoLinkMentionPlugin from './plugins/mention/AutoLinkMentionPlugin'
import { MentionNode } from './plugins/mention/MentionNode'
import MentionPlugin from './plugins/mention/MentionPlugin'
import NoFormatPlugin from './plugins/no-format/NoFormatPlugin'
import OnEnterPlugin from './plugins/on-enter/OnEnterPlugin'
import OnMutationPlugin, {
  NodeMutations,
} from './plugins/on-mutation/OnMutationPlugin'
import CreateTemplatePopoverPlugin from './plugins/template/CreateTemplatePopoverPlugin'
import TemplatePlugin from './plugins/template/TemplatePlugin'

export type LexicalContentEditableProps = {
  editorRef: RefObject<LexicalEditor>
  contentEditableRef: RefObject<HTMLDivElement>
  onChange?: (content: SerializedEditorState) => void
  onEnter?: (evt: KeyboardEvent) => void
  onFocus?: () => void
  onMentionNodeMutation?: (mutations: NodeMutations<MentionNode>) => void
  onCreateImageMentionables?: (mentionables: MentionableImage[]) => void
  initialEditorState?: InitialEditorStateType
  autoFocus?: boolean
  contentEditableClassName?: string
  ariaLabel?: string
  enableCompactCommand?: boolean
  plugins?: {
    onEnter?: {
      onVaultChat?: () => void
      sendShortcut?: SendShortcut
    }
    templatePopover?: {
      anchorElement: HTMLElement | null
    }
  }
}

export default function LexicalContentEditable({
  editorRef,
  contentEditableRef,
  onChange,
  onEnter,
  onFocus,
  onMentionNodeMutation,
  onCreateImageMentionables,
  initialEditorState,
  autoFocus = false,
  contentEditableClassName = 'obsidian-default-textarea',
  ariaLabel,
  enableCompactCommand = false,
  plugins,
}: LexicalContentEditableProps) {
  const app = useApp()

  const initialConfig: InitialConfigType = {
    namespace: 'LexicalContentEditable',
    theme: {
      root: 'smtcmp-lexical-content-editable-root',
      paragraph: 'smtcmp-lexical-content-editable-paragraph',
    },
    nodes: [MentionNode],
    editorState: initialEditorState,
    onError: (error) => {
      console.error(error)
    },
  }

  const searchResultByQuery = useCallback(
    (query: string) => fuzzySearch(app, query),
    [app],
  )

  const warmupCancelRef = useRef<(() => void) | null>(null)
  const triggerMentionWarmup = useCallback(() => {
    const prevCancel = warmupCancelRef.current
    warmupCancelRef.current = warmupFuzzySearchTargets(app)
    prevCancel?.()
  }, [app])

  const onFocusRef = useRef(onFocus)
  onFocusRef.current = onFocus

  const handleFocus = useCallback(() => {
    triggerMentionWarmup()
    onFocusRef.current?.()
  }, [triggerMentionWarmup])

  useEffect(() => {
    return () => {
      warmupCancelRef.current?.()
      warmupCancelRef.current = null
    }
  }, [app])

  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const onMentionNodeMutationRef = useRef(onMentionNodeMutation)
  onMentionNodeMutationRef.current = onMentionNodeMutation

  const handleEditorChange = useCallback((editorState: EditorState) => {
    onChangeRef.current?.(editorState.toJSON())
  }, [])

  const handleMentionNodeMutation = useCallback(
    (mutations: NodeMutations<MentionNode>) => {
      onMentionNodeMutationRef.current?.(mutations)
    },
    [],
  )

  /*
   * Using requestAnimationFrame for autoFocus instead of using editor.focus()
   * due to known issues with editor.focus() when initialConfig.editorState is set
   * See: https://github.com/facebook/lexical/issues/4460
   */
  useEffect(() => {
    if (autoFocus) {
      requestAnimationFrame(() => {
        contentEditableRef.current?.focus()
      })
    }
  }, [autoFocus, contentEditableRef])

  return (
    <LexicalComposer initialConfig={initialConfig}>
      {/* 
            There was two approach to make mentionable node copy and pasteable.
            1. use RichTextPlugin and reset text format when paste
              - so I implemented NoFormatPlugin to reset text format when paste
            2. use PlainTextPlugin and override paste command
              - PlainTextPlugin only pastes text, so we need to implement custom paste handler.
              - https://github.com/facebook/lexical/discussions/5112
           */}
      <RichTextPlugin
        contentEditable={
          <ContentEditable
            className={contentEditableClassName}
            style={{
              background: 'transparent',
            }}
            ariaLabel={ariaLabel}
            onFocus={handleFocus}
            ref={contentEditableRef}
          />
        }
        ErrorBoundary={LexicalErrorBoundary}
      />
      <HistoryPlugin />
      <MentionPlugin
        searchResultByQuery={searchResultByQuery}
        onMentionTrigger={triggerMentionWarmup}
      />
      {onChange && (
        <OnChangePlugin
          ignoreSelectionChange={true}
          onChange={handleEditorChange}
        />
      )}
      {onEnter && (
        <OnEnterPlugin
          onEnter={onEnter}
          onVaultChat={plugins?.onEnter?.onVaultChat}
          sendShortcut={plugins?.onEnter?.sendShortcut}
        />
      )}
      <OnMutationPlugin
        nodeClass={MentionNode}
        onMutation={handleMentionNodeMutation}
      />
      <EditorRefPlugin editorRef={editorRef} />
      <NoFormatPlugin />
      {Platform.isDesktop && <AutoLinkMentionPlugin />}
      <ImagePastePlugin onCreateImageMentionables={onCreateImageMentionables} />
      <DragDropPaste onCreateImageMentionables={onCreateImageMentionables} />
      <TemplatePlugin enableCompactCommand={enableCompactCommand} />
      {plugins?.templatePopover && (
        <CreateTemplatePopoverPlugin
          app={app}
          anchorElement={plugins.templatePopover.anchorElement}
          contentEditableElement={contentEditableRef.current}
        />
      )}
    </LexicalComposer>
  )
}
