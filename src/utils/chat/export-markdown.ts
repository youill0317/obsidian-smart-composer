import { App, normalizePath } from 'obsidian'

import { editorStateToPlainText } from '../../components/chat-view/chat-input/utils/editor-state-to-plain-text'
import { InvalidToolNameException } from '../../core/mcp/exception'
import { parseToolName } from '../../core/mcp/tool-name-utils'
import { ChatConversation } from '../../database/json/chat/types'
import { SerializedChatToolMessage } from '../../types/chat'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import {
  neutralizeExecutableCodeBlocks,
  sanitizeExecutableFenceLanguage,
} from '../markdown/neutralize-executable-blocks'
import { readTFileContent } from '../obsidian'

import { isReferenceBlock, parseTagContents } from './parse-tag-content'

const MAX_EXPORT_FILENAME_LENGTH = 100
const INVALID_FILENAME_CHARS_REGEX = /[\\/:*?"<>|]+/g

const TOOL_STATUS_LABELS: Record<ToolCallResponseStatus, string> = {
  [ToolCallResponseStatus.PendingApproval]: 'Call',
  [ToolCallResponseStatus.Rejected]: 'Rejected',
  [ToolCallResponseStatus.Running]: 'Running',
  [ToolCallResponseStatus.Success]: 'Called',
  [ToolCallResponseStatus.Error]: 'Failed',
  [ToolCallResponseStatus.Aborted]: 'Aborted',
}

export function sanitizeExportFileName(title: string): string {
  const withoutControlChars = Array.from(title, (char) =>
    char.charCodeAt(0) < 32 ? ' ' : char,
  ).join('')
  const cleaned = withoutControlChars
    .replace(INVALID_FILENAME_CHARS_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')

  const truncated = Array.from(cleaned)
    .slice(0, MAX_EXPORT_FILENAME_LENGTH)
    .join('')
    .replace(/[.\s]+$/g, '')

  return truncated || 'Untitled chat'
}

export async function ensureVaultFolderExists(
  app: App,
  folderPath: string,
): Promise<void> {
  const cleaned = folderPath.trim().replace(/^\/+|\/+$/g, '')
  if (!cleaned) return

  const segments = cleaned.split('/').filter(Boolean)
  let current = ''
  for (const segment of segments) {
    current = normalizePath(current ? `${current}/${segment}` : segment)
    const existsInVault = Boolean(app.vault.getAbstractFileByPath?.(current))
    const existsInAdapter = app.vault.adapter?.exists
      ? await app.vault.adapter.exists(current)
      : false
    if (!existsInVault && !existsInAdapter) {
      if (typeof app.vault.createFolder === 'function') {
        await app.vault.createFolder(current)
      } else if (typeof app.vault.adapter?.mkdir === 'function') {
        await app.vault.adapter.mkdir(current)
      }
    }
  }
}

export async function resolveUniqueMarkdownPath(
  app: App,
  folder: string,
  title: string,
): Promise<string> {
  const baseName = sanitizeExportFileName(title)
  const cleanedFolder = folder.trim().replace(/^\/+|\/+$/g, '')

  const buildPath = (fileName: string) =>
    normalizePath(
      cleanedFolder ? `${cleanedFolder}/${fileName}.md` : `${fileName}.md`,
    )

  const pathExists = async (filePath: string): Promise<boolean> => {
    if (app.vault.getAbstractFileByPath?.(filePath)) {
      return true
    }
    if (app.vault.adapter?.exists) {
      return await app.vault.adapter.exists(filePath)
    }
    return false
  }

  let candidate = buildPath(baseName)
  let counter = 1
  while (await pathExists(candidate)) {
    candidate = buildPath(`${baseName} ${counter}`)
    counter += 1
  }
  return candidate
}

function buildFencedCodeBlock(content: string, language?: string): string {
  const backtickRuns = content.match(/`+/g)
  const longestRun = backtickRuns
    ? Math.max(...backtickRuns.map((run) => run.length))
    : 0
  const fence = '`'.repeat(Math.max(3, longestRun + 1))
  const lang = sanitizeExecutableFenceLanguage(language)
  return `${fence}${lang}\n${content}\n${fence}`
}

function formatCallout(
  type: string,
  title: string,
  body: string,
  collapsed = false,
): string {
  const trimmed = body.trim()
  if (!trimmed) return ''
  const collapseSuffix = collapsed ? '-' : ''
  const quotedLines = trimmed
    .split('\n')
    .map((line) => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n')
  return `> [!${type}]${collapseSuffix} ${title}\n${quotedLines}`
}

async function resolveReferenceBlock(
  block: {
    filename: string
    startLine: number
    endLine: number
    language?: string
    content: string
  },
  app: App,
): Promise<string> {
  const file = app.vault.getFileByPath?.(block.filename)
  if (file) {
    const fileContent = await readTFileContent(file, app)
    const lines = fileContent.split('\n')
    const start = Math.max(1, block.startLine)
    const end = Math.min(lines.length, block.endLine)
    if (start <= end) {
      const resolved = lines.slice(start - 1, end).join('\n')
      if (block.language && block.language !== 'markdown') {
        return buildFencedCodeBlock(resolved, block.language)
      }
      return (
        formatCallout(
          'quote',
          `[[${block.filename}]] (lines ${start}-${end})`,
          resolved,
        ) || `[[${block.filename}]] (lines ${start}-${end})`
      )
    }
  }

  if (block.content.trim()) {
    return buildFencedCodeBlock(block.content, block.language)
  }

  return `[[${block.filename}]] (lines ${block.startLine}-${block.endLine})`
}

export async function formatAssistantContentToMarkdown(
  content: string,
  options: {
    app: App
    includeThinking?: boolean
    reasoning?: string
  },
): Promise<string> {
  const parts: string[] = []
  const includeThinking = Boolean(options.includeThinking)

  if (includeThinking && options.reasoning?.trim()) {
    const reasoningCallout = formatCallout(
      'note',
      'Thinking',
      options.reasoning,
      true,
    )
    if (reasoningCallout) {
      parts.push(reasoningCallout)
    }
  }

  const parsedBlocks = parseTagContents(content)
  for (const block of parsedBlocks) {
    if (block.type === 'string') {
      const trimmed = block.content.trim()
      if (trimmed) {
        parts.push(trimmed)
      }
    } else if (block.type === 'think') {
      if (includeThinking) {
        const callout = formatCallout('note', 'Thinking', block.content, true)
        if (callout) {
          parts.push(callout)
        }
      }
    } else if (isReferenceBlock(block)) {
      const resolved = await resolveReferenceBlock(block, options.app)
      if (resolved) {
        parts.push(resolved)
      }
    } else {
      parts.push(buildFencedCodeBlock(block.content, block.language))
    }
  }

  return neutralizeExecutableCodeBlocks(parts.join('\n\n'))
}

function formatToolMessageForExport(
  message: SerializedChatToolMessage,
): string {
  const lines = message.toolCalls
    .map((toolCall) => {
      const { serverName, toolName } = (() => {
        try {
          return parseToolName(toolCall.request.name)
        } catch (error) {
          if (error instanceof InvalidToolNameException) {
            return { serverName: null, toolName: toolCall.request.name }
          }
          throw error
        }
      })()
      const label = `${TOOL_STATUS_LABELS[toolCall.response.status]} ${serverName ? `${serverName}:${toolName}` : toolName}`
      return toolCall.request.arguments
        ? `${label}\nParameters: ${toolCall.request.arguments}`
        : label
    })
    .filter(Boolean)
    .join('\n\n')

  return formatCallout('info', 'Tool Call', lines, true)
}

export async function formatConversationToMarkdown(
  conversation: ChatConversation,
  options: {
    app: App
    includeThinking?: boolean
  },
): Promise<string> {
  const safeTitle = neutralizeExecutableCodeBlocks(conversation.title)
  const frontmatter = [
    '---',
    `title: ${JSON.stringify(safeTitle)}`,
    `createdAt: ${new Date(conversation.createdAt).toISOString()}`,
    `updatedAt: ${new Date(conversation.updatedAt).toISOString()}`,
    '---',
  ].join('\n')

  const bodySections: string[] = [`# ${safeTitle}`]

  for (const message of conversation.messages) {
    if (message.role === 'user') {
      const plainText = message.content
        ? editorStateToPlainText(message.content).trim()
        : ''
      if (plainText) {
        bodySections.push(`## User\n\n${plainText}`)
      }
    } else if (message.role === 'assistant') {
      const formatted = await formatAssistantContentToMarkdown(
        message.content,
        {
          app: options.app,
          includeThinking: options.includeThinking,
          reasoning: message.reasoning,
        },
      )
      if (formatted) {
        bodySections.push(`## Assistant\n\n${formatted}`)
      }
    } else if (message.role === 'tool') {
      const formattedTool = formatToolMessageForExport(message)
      if (formattedTool) {
        bodySections.push(formattedTool)
      }
    }
  }

  const body = neutralizeExecutableCodeBlocks(bodySections.join('\n\n'))
  return `${frontmatter}\n\n${body}\n`
}
