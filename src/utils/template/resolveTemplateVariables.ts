import {
  SerializedEditorState,
  SerializedElementNode,
  SerializedLexicalNode,
  SerializedLineBreakNode,
  SerializedTextNode,
} from 'lexical'
import { App, MarkdownView, TFile } from 'obsidian'

import { Mentionable, MentionableBlockData } from '../../types/mentionable'
import { getMentionableBlockData, readTFileContent } from '../obsidian'

function formatLocalDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export const TEMPLATE_VARIABLE_REGEX =
  /\{\{(selection|activeNote|title|date)\}\}|\{\}|\{activeNote\}/g

export type DetectedTemplateVariables = {
  usesSelection: boolean
  usesActiveNote: boolean
  usesTitle: boolean
  usesDate: boolean
}

export type TemplateVariableValues = {
  selection: string
  activeNote: string
  title: string
  date: string
}

export type ResolvedTemplate = {
  nodes: SerializedLexicalNode[]
  editorState: SerializedEditorState
  mentionables: Mentionable[]
  selectedBlock?: MentionableBlockData
  noticeMessage: string | null
}

function isSerializedTextNode(
  node: SerializedLexicalNode,
): node is SerializedTextNode {
  return node.type === 'text' && 'text' in node && typeof node.text === 'string'
}

function hasChildren(
  node: SerializedLexicalNode,
): node is SerializedElementNode {
  return 'children' in node && Array.isArray(node.children)
}

function createLineBreakNode(): SerializedLineBreakNode {
  return {
    type: 'linebreak',
    version: 1,
  }
}

export function detectTemplateVariables(
  nodes: SerializedLexicalNode[],
): DetectedTemplateVariables {
  const detected: DetectedTemplateVariables = {
    usesSelection: false,
    usesActiveNote: false,
    usesTitle: false,
    usesDate: false,
  }

  const visit = (node: SerializedLexicalNode) => {
    if (isSerializedTextNode(node)) {
      for (const match of node.text.matchAll(TEMPLATE_VARIABLE_REGEX)) {
        const token = match[0]
        if (token === '{{selection}}' || token === '{}') {
          detected.usesSelection = true
        } else if (token === '{{activeNote}}' || token === '{activeNote}') {
          detected.usesActiveNote = true
        } else if (token === '{{title}}') {
          detected.usesTitle = true
        } else if (token === '{{date}}') {
          detected.usesDate = true
        }
      }
      return
    }

    if (hasChildren(node)) {
      for (const child of node.children) {
        visit(child)
      }
    }
  }

  for (const node of nodes) {
    visit(node)
  }

  return detected
}

export function replaceTemplateVariablesInText(
  text: string,
  values: TemplateVariableValues,
): string {
  return text.replace(TEMPLATE_VARIABLE_REGEX, (token) => {
    switch (token) {
      case '{{selection}}':
      case '{}':
        return values.selection
      case '{{activeNote}}':
      case '{activeNote}':
        return values.activeNote
      case '{{title}}':
        return values.title
      case '{{date}}':
        return values.date
      default:
        return token
    }
  })
}

function expandTextNodeToNodes(
  node: SerializedTextNode,
  values: TemplateVariableValues,
): SerializedLexicalNode[] {
  const expandedText = replaceTemplateVariablesInText(node.text, values)
  if (!expandedText.includes('\n') && !expandedText.includes('\r')) {
    const updatedNode: SerializedTextNode = { ...node, text: expandedText }
    return [updatedNode]
  }

  const lines = expandedText.split(/\r?\n/)
  const result: SerializedLexicalNode[] = []
  lines.forEach((line, index) => {
    if (index > 0) {
      result.push(createLineBreakNode())
    }
    if (line.length > 0 || lines.length === 1) {
      const lineNode: SerializedTextNode = { ...node, text: line }
      result.push(lineNode)
    }
  })
  return result
}

export function expandTemplateNodes(
  nodes: SerializedLexicalNode[],
  values: TemplateVariableValues,
): SerializedLexicalNode[] {
  const expandNode = (
    node: SerializedLexicalNode,
    allowSplitTextNode: boolean,
  ): SerializedLexicalNode[] => {
    if (isSerializedTextNode(node)) {
      if (allowSplitTextNode) {
        return expandTextNodeToNodes(node, values)
      }
      const updatedNode: SerializedTextNode = {
        ...node,
        text: replaceTemplateVariablesInText(node.text, values),
      }
      return [updatedNode]
    }

    if (hasChildren(node)) {
      const updatedElement: SerializedElementNode = {
        ...node,
        children: node.children.flatMap((child) => expandNode(child, true)),
      }
      return [updatedElement]
    }

    return [{ ...node }]
  }

  return nodes.flatMap((node) => expandNode(node, false))
}

export function serializedNodesToEditorState(
  nodes: SerializedLexicalNode[],
): SerializedEditorState {
  const children: SerializedLexicalNode[] =
    nodes.length > 0
      ? nodes
      : [
          {
            children: [],
            direction: 'ltr',
            format: '',
            indent: 0,
            type: 'paragraph',
            version: 1,
          } as SerializedElementNode,
        ]

  return {
    root: {
      children,
      direction: 'ltr',
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  }
}

function findActiveMarkdownView(
  app: App,
  activeFile: TFile | null,
): MarkdownView | null {
  const activeView = app.workspace.getActiveViewOfType(MarkdownView)
  if (activeView) {
    return activeView
  }
  if (!activeFile) {
    return null
  }
  for (const leaf of app.workspace.getLeavesOfType('markdown')) {
    if (
      leaf.view instanceof MarkdownView &&
      leaf.view.file?.path === activeFile.path
    ) {
      return leaf.view
    }
  }
  return null
}

export async function resolveTemplateVariables(
  app: App,
  nodes: SerializedLexicalNode[],
  options?: { now?: Date },
): Promise<ResolvedTemplate> {
  const detected = detectTemplateVariables(nodes)
  const activeMarkdownView = app.workspace.getActiveViewOfType(MarkdownView)
  const activeFile =
    activeMarkdownView?.file ?? app.workspace.getActiveFile() ?? null

  const mentionables: Mentionable[] = []
  let selectedBlock: MentionableBlockData | undefined
  let selectionText = ''
  let activeNoteText = ''
  let missingSelection = false
  let missingActiveNote = false

  if (detected.usesSelection) {
    const view = activeMarkdownView ?? findActiveMarkdownView(app, activeFile)
    if (view?.editor) {
      const blockData = await getMentionableBlockData(view.editor, view)
      if (blockData) {
        selectedBlock = blockData
        selectionText = blockData.content
        mentionables.push({
          type: 'block',
          ...blockData,
        })
      } else {
        missingSelection = true
      }
    } else {
      missingSelection = true
    }
  }

  if (detected.usesActiveNote) {
    if (activeFile) {
      activeNoteText = await readTFileContent(activeFile, app)
      mentionables.push({
        type: 'current-file',
        file: activeFile,
      })
    } else {
      missingActiveNote = true
    }
  }

  if (detected.usesTitle && !activeFile) {
    missingActiveNote = true
  }

  const values: TemplateVariableValues = {
    selection: selectionText,
    activeNote: activeNoteText,
    title: activeFile?.basename ?? '',
    date: formatLocalDate(options?.now ?? new Date()),
  }

  const expandedNodes = expandTemplateNodes(nodes, values)
  const editorState = serializedNodesToEditorState(expandedNodes)

  let noticeMessage: string | null = null
  if (missingSelection && missingActiveNote) {
    noticeMessage = 'No active Markdown editor or selection found'
  } else if (missingSelection) {
    noticeMessage = activeFile
      ? 'No text selected in the active note'
      : 'No active Markdown editor with selected text'
  } else if (missingActiveNote) {
    noticeMessage = 'No active note found'
  }

  return {
    nodes: expandedNodes,
    editorState,
    mentionables,
    selectedBlock,
    noticeMessage,
  }
}
