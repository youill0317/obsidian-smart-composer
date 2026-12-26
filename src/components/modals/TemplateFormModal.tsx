import { $generateNodesFromSerializedNodes } from '@lexical/clipboard'
import { BaseSerializedNode } from '@lexical/clipboard/clipboard'
import { InitialEditorStateType } from '@lexical/react/LexicalComposer'
import {
  $getRoot,
  $insertNodes,
  $isParagraphNode,
  COMMAND_PRIORITY_LOW,
  KEY_ENTER_COMMAND,
  LexicalEditor,
  RootNode,
  SerializedEditorState,
  SerializedLexicalNode,
} from 'lexical'
import { App, Notice, Platform } from 'obsidian'
import React, { useEffect, useMemo, useRef, useState } from 'react'

import { AppProvider } from '../../contexts/app-context'
import { DuplicateTemplateException } from '../../database/json/exception'
import { TemplateManager } from '../../database/json/template/TemplateManager'
import LexicalContentEditable from '../chat-view/chat-input/LexicalContentEditable'
import { MENTION_NODE_TYPE } from '../chat-view/chat-input/plugins/mention/MentionNode'
import { editorStateToPlainText } from '../chat-view/chat-input/utils/editor-state-to-plain-text'
import { ObsidianButton } from '../common/ObsidianButton'
import { ObsidianSetting } from '../common/ObsidianSetting'
import { ObsidianTextInput } from '../common/ObsidianTextInput'
import { ReactModal } from '../common/ReactModal'

function containsMentionNode(node: SerializedLexicalNode): boolean {
  if (node.type === MENTION_NODE_TYPE) {
    return true
  }
  if ('children' in node && Array.isArray(node.children)) {
    return (node.children as SerializedLexicalNode[]).some(containsMentionNode)
  }
  return false
}

export function hasTemplateContent(
  editorState: SerializedEditorState,
): boolean {
  return (
    editorStateToPlainText(editorState).trim().length > 0 ||
    containsMentionNode(editorState.root)
  )
}

export function isTemplateSubmitShortcut(
  evt: Pick<
    KeyboardEvent,
    'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'
  > & { isComposing?: boolean },
  isMacOS: boolean = Platform.isMacOS,
): boolean {
  if (evt.isComposing || evt.key !== 'Enter') return false
  if (evt.shiftKey || evt.altKey) return false
  return isMacOS ? evt.metaKey && !evt.ctrlKey : evt.ctrlKey && !evt.metaKey
}

export function getTemplateSaveErrorMessage(templateId?: string): string {
  return templateId === undefined
    ? 'Failed to create template'
    : 'Failed to update template'
}

function isRootPristine(root: RootNode): boolean {
  const children = root.getChildren()
  if (children.length === 0) {
    return true
  }
  if (children.length === 1) {
    const firstChild = children[0]
    if ($isParagraphNode(firstChild)) {
      return firstChild
        .getChildren()
        .every(
          (child) =>
            child.getType() === 'text' && child.getTextContent().length === 0,
        )
    }
  }
  return false
}

export function hydrateTemplateEditor(
  editor: LexicalEditor,
  nodes: BaseSerializedNode[],
): void {
  editor.update(() => {
    const root = $getRoot()
    if (!isRootPristine(root)) {
      return
    }
    root.clear()
    const parsedNodes = $generateNodesFromSerializedNodes(nodes)
    if (parsedNodes.length > 0) {
      $insertNodes(parsedNodes)
    }
  })
}

type TemplateFormComponentProps = {
  app: App
  selectedSerializedNodes?: BaseSerializedNode[] | null
  templateId?: string
  onSubmit?: () => void
  onClose: () => void
}

export class CreateTemplateModal extends ReactModal<TemplateFormComponentProps> {
  constructor({
    app,
    selectedSerializedNodes,
    onSubmit,
  }: {
    app: App
    selectedSerializedNodes?: BaseSerializedNode[] | null
    onSubmit?: () => void
  }) {
    super({
      app: app,
      Component: TemplateFormComponentWrapper,
      props: {
        app,
        selectedSerializedNodes,
        onSubmit,
      },
      options: {
        title: 'Add Template',
      },
    })
  }
}

export class EditTemplateModal extends ReactModal<TemplateFormComponentProps> {
  constructor({
    app,
    templateId,
    onSubmit,
  }: {
    app: App
    templateId?: string
    onSubmit?: () => void
  }) {
    super({
      app: app,
      Component: TemplateFormComponentWrapper,
      props: {
        app,
        templateId,
        onSubmit,
      },
      options: {
        title: 'Edit Template',
      },
    })
  }
}

function TemplateFormComponentWrapper({
  app,
  selectedSerializedNodes,
  templateId,
  onSubmit,
  onClose,
}: TemplateFormComponentProps) {
  return (
    <AppProvider app={app}>
      <TemplateFormComponent
        app={app}
        selectedSerializedNodes={selectedSerializedNodes}
        templateId={templateId}
        onSubmit={onSubmit}
        onClose={onClose}
      />
    </AppProvider>
  )
}

export function TemplateFormComponent({
  app,
  selectedSerializedNodes,
  templateId,
  onSubmit,
  onClose,
}: TemplateFormComponentProps) {
  const templateManager = useMemo(() => new TemplateManager(app), [app])

  const [templateName, setTemplateName] = useState('')
  const editorRef = useRef<LexicalEditor | null>(null)
  const contentEditableRef = useRef<HTMLDivElement>(null)

  const initialEditorState: InitialEditorStateType = (
    editor: LexicalEditor,
  ) => {
    if (!selectedSerializedNodes) return
    editor.update(() => {
      const parsedNodes = $generateNodesFromSerializedNodes(
        selectedSerializedNodes,
      )
      $insertNodes(parsedNodes)
    })
  }

  const handleSubmit = async () => {
    try {
      if (!editorRef.current) return
      const serializedEditorState = editorRef.current.toJSON()
      const nodes = serializedEditorState.editorState.root.children
      if (!hasTemplateContent(serializedEditorState.editorState)) {
        new Notice('Please enter a content for your template')
        return
      }
      if (templateName.trim().length === 0) {
        new Notice('Please enter a name for your template')
        return
      }

      if (templateId === undefined) {
        await templateManager.createTemplate({
          name: templateName,
          content: { nodes },
        })
      } else {
        await templateManager.updateTemplate(templateId, {
          name: templateName,
          content: { nodes },
        })
      }

      new Notice(
        `Template ${templateId === undefined ? 'created' : 'updated'}: ${templateName}`,
      )

      onSubmit?.()
      onClose()
    } catch (error) {
      if (error instanceof DuplicateTemplateException) {
        new Notice('A template with this name already exists')
      } else {
        console.error(error)
        new Notice(getTemplateSaveErrorMessage(templateId))
      }
    }
  }

  const handleSubmitRef = useRef(handleSubmit)
  handleSubmitRef.current = handleSubmit

  useEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    return editor.registerCommand(
      KEY_ENTER_COMMAND,
      (evt: KeyboardEvent | null) => {
        if (!evt || !isTemplateSubmitShortcut(evt)) {
          return false
        }
        evt.preventDefault()
        evt.stopPropagation()
        void handleSubmitRef.current()
        return true
      },
      COMMAND_PRIORITY_LOW,
    )
  }, [])

  const handleFormKeyDown = (evt: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      evt.defaultPrevented ||
      !isTemplateSubmitShortcut({
        key: evt.key,
        metaKey: evt.metaKey,
        ctrlKey: evt.ctrlKey,
        shiftKey: evt.shiftKey,
        altKey: evt.altKey,
        isComposing: evt.nativeEvent?.isComposing,
      })
    ) {
      return
    }
    evt.preventDefault()
    evt.stopPropagation()
    void handleSubmit()
  }

  const hasEditedNameRef = useRef(false)

  useEffect(() => {
    let isCancelled = false
    hasEditedNameRef.current = false

    async function fetchExistingTemplate(id: string) {
      try {
        const existingTemplate = await templateManager.findById(id)
        if (existingTemplate && !isCancelled) {
          if (!hasEditedNameRef.current) {
            setTemplateName(existingTemplate.name)
          }
          if (editorRef.current) {
            hydrateTemplateEditor(
              editorRef.current,
              existingTemplate.content.nodes,
            )
          }
        }
      } catch (error) {
        if (!isCancelled) {
          console.error('Failed to fetch existing template:', error)
          new Notice('Failed to load template. Please try again.')
        }
      }
    }
    if (templateId) {
      fetchExistingTemplate(templateId)
    }

    return () => {
      isCancelled = true
    }
  }, [templateId, templateManager])

  return (
    <div onKeyDown={handleFormKeyDown}>
      <ObsidianSetting name="Name" desc="The name of the template" required>
        <ObsidianTextInput
          value={templateName}
          onChange={(value) => {
            hasEditedNameRef.current = true
            setTemplateName(value)
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Template Content"
        desc="Content of the template"
        className="smtcmp-settings-description-preserve-whitespace"
        required
      />
      <div className="smtcmp-chat-user-input-container">
        <LexicalContentEditable
          initialEditorState={initialEditorState}
          editorRef={editorRef}
          contentEditableRef={contentEditableRef}
          ariaLabel="Template content"
        />
      </div>

      <ObsidianSetting>
        <ObsidianButton text="Save" onClick={handleSubmit} cta />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </div>
  )
}
