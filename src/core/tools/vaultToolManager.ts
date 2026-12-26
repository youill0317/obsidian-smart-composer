import { Minimatch } from 'minimatch'
import { App, TFile, TFolder, normalizePath } from 'obsidian'

import { ApplyViewState } from '../../ApplyView'
import { APPLY_VIEW_TYPE } from '../../constants'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import { McpTool } from '../../types/mcp.types'
import {
  ToolCallResponseStatus as Status,
  ToolCallResponse,
} from '../../types/tool-call.types'
import {
  VaultToolName,
  isVaultToolName,
  vaultCreateNoteArgsSchema,
  vaultGetLinksArgsSchema,
  vaultListFilesArgsSchema,
  vaultProposeEditArgsSchema,
  vaultReadNoteArgsSchema,
  vaultSearchNotesArgsSchema,
} from '../../types/vault-tools.types'
import { compileGlobPatterns, matchesAnyGlob } from '../../utils/glob-utils'
import { readTFileContent } from '../../utils/obsidian'

export const DEFAULT_LIST_FILES_LIMIT = 100
export const MAX_LIST_FILES_LIMIT = 200
export const DEFAULT_SEARCH_LIMIT = 20
export const MAX_SEARCH_LIMIT = 50
export const MAX_SNIPPETS_PER_FILE = 3
export const MAX_SNIPPET_CHARS = 200
export const MAX_LINKS_PER_GROUP = 200
export const MAX_READ_NOTE_CHARS = 16_000
export const MAX_TOOL_OUTPUT_CHARS = 20_000

const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:/

const VAULT_TOOLS: McpTool[] = [
  {
    name: 'vault_list_files',
    description:
      'List Markdown notes in the Obsidian vault, optionally filtered to a folder. Respects excluded path patterns.',
    inputSchema: {
      type: 'object',
      properties: {
        folder: {
          type: 'string',
          description:
            'Optional folder path relative to vault root (e.g. "Projects" or "Projects/2026"). Omit to list from vault root.',
        },
        limit: {
          type: 'number',
          description: `Maximum number of file paths to return (default ${DEFAULT_LIST_FILES_LIMIT}, max ${MAX_LIST_FILES_LIMIT}).`,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'vault_search_notes',
    description:
      'Search Markdown note paths and contents in the Obsidian vault for a case-insensitive query string. Returns matching note paths and short line snippets.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Non-empty search text to match against note paths and contents.',
        },
        folder: {
          type: 'string',
          description:
            'Optional folder path relative to vault root to restrict the search.',
        },
        limit: {
          type: 'number',
          description: `Maximum number of matching notes to return (default ${DEFAULT_SEARCH_LIMIT}, max ${MAX_SEARCH_LIMIT}).`,
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'vault_read_note',
    description:
      'Read the contents of a Markdown note by its vault-relative path, with optional 1-based line range and automatic truncation for large notes.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            'Vault-relative path to the note (e.g. "Notes/Topic.md").',
        },
        startLine: {
          type: 'number',
          description: 'Optional 1-based starting line number (inclusive).',
        },
        endLine: {
          type: 'number',
          description: 'Optional 1-based ending line number (inclusive).',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'vault_get_links',
    description:
      'Get outgoing links, backlinks (incoming links), and unresolved links for a Markdown note using Obsidian metadata cache.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            'Vault-relative path to the note (e.g. "Notes/Topic.md").',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'vault_propose_edit',
    description:
      'Propose a replacement edit for an existing Markdown note and open it in Obsidian ApplyView for user diff review. Does not modify the file until the user accepts the diff.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Vault-relative path to the existing note.',
        },
        newContent: {
          type: 'string',
          description: 'Complete proposed new Markdown content for the note.',
        },
      },
      required: ['path', 'newContent'],
      additionalProperties: false,
    },
  },
  {
    name: 'vault_create_note',
    description:
      'Propose creating a new Markdown note at a non-existent vault path and open it in Obsidian ApplyView for user diff review before saving its content.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            'Vault-relative path for the new Markdown note (e.g. "Summaries/Topic.md").',
        },
        content: {
          type: 'string',
          description: 'Proposed Markdown content for the new note.',
        },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
]

type VaultSearchSnippet = {
  line: number
  text: string
}

type VaultSearchResultItem = {
  path: string
  matchedInPath: boolean
  snippets: VaultSearchSnippet[]
}

export class VaultToolManager {
  private readonly activeToolCalls = new Map<string, AbortController>()

  constructor(
    private readonly app: App,
    private readonly getSettings: () => SmartComposerSettings,
  ) {}

  isEnabled(): boolean {
    return this.getSettings().chatOptions.enableVaultTools
  }

  listAvailableTools(): McpTool[] {
    if (!this.isEnabled()) {
      return []
    }
    return VAULT_TOOLS.map((tool) => ({
      ...tool,
      inputSchema: { ...tool.inputSchema },
    }))
  }

  async callTool(params: {
    name: string
    args?: string
    id: string
    signal?: AbortSignal
  }): Promise<ToolCallResponse> {
    if (!isVaultToolName(params.name)) {
      return {
        status: Status.Error,
        error: `Unknown vault tool: ${params.name}`,
      }
    }

    if (!this.isEnabled()) {
      return {
        status: Status.Error,
        error:
          'Built-in vault tools are disabled. Enable them in Chat settings to allow vault tool access.',
      }
    }

    if (params.signal?.aborted) {
      return { status: Status.Aborted }
    }

    const controller = new AbortController()
    const existing = this.activeToolCalls.get(params.id)
    if (existing) {
      existing.abort()
    }
    this.activeToolCalls.set(params.id, controller)

    const onAbort = () => controller.abort()
    params.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      const parsedArgs = parseToolArgs(params.args)
      const text = await this.dispatchTool(
        params.name,
        parsedArgs,
        controller.signal,
      )
      if (controller.signal.aborted) {
        return { status: Status.Aborted }
      }
      return {
        status: Status.Success,
        data: {
          type: 'text',
          text,
        },
      }
    } catch (error) {
      if (controller.signal.aborted) {
        return { status: Status.Aborted }
      }
      return {
        status: Status.Error,
        error: error instanceof Error ? error.message : String(error),
      }
    } finally {
      params.signal?.removeEventListener('abort', onAbort)
      if (this.activeToolCalls.get(params.id) === controller) {
        this.activeToolCalls.delete(params.id)
      }
    }
  }

  abortToolCall(id: string): boolean {
    const controller = this.activeToolCalls.get(id)
    if (!controller) return false
    controller.abort()
    this.activeToolCalls.delete(id)
    return true
  }

  cleanup(): void {
    for (const controller of this.activeToolCalls.values()) {
      controller.abort()
    }
    this.activeToolCalls.clear()
  }

  private async dispatchTool(
    name: VaultToolName,
    rawArgs: unknown,
    signal: AbortSignal,
  ): Promise<string> {
    switch (name) {
      case 'vault_list_files':
        return this.listFiles(rawArgs, signal)
      case 'vault_search_notes':
        return await this.searchNotes(rawArgs, signal)
      case 'vault_read_note':
        return await this.readNote(rawArgs, signal)
      case 'vault_get_links':
        return this.getLinks(rawArgs, signal)
      case 'vault_propose_edit':
        return await this.proposeEdit(rawArgs, signal)
      case 'vault_create_note':
        return await this.createNote(rawArgs, signal)
    }
  }

  private getExcludeMatchers(): Minimatch[] {
    const patterns = this.getSettings().ragOptions.excludePatterns ?? []
    return compileGlobPatterns(patterns)
  }

  private getConfigDir(): string {
    const raw = (this.app.vault as { configDir?: unknown }).configDir
    return typeof raw === 'string' && raw.trim().length > 0
      ? raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
      : '.obsidian'
  }

  private isHiddenOrConfigPath(vaultPath: string): boolean {
    const configDir = this.getConfigDir()
    if (vaultPath === configDir || vaultPath.startsWith(`${configDir}/`)) {
      return true
    }
    const segments = vaultPath.split('/')
    return segments.some(
      (segment) =>
        segment === '.' || segment === '..' || segment.startsWith('.'),
    )
  }

  private isPathExcluded(
    vaultPath: string,
    excludeMatchers: Minimatch[],
  ): boolean {
    return (
      this.isHiddenOrConfigPath(vaultPath) ||
      matchesAnyGlob(vaultPath, excludeMatchers)
    )
  }

  private validateVaultPath(
    rawPath: string,
    excludeMatchers: Minimatch[],
    options?: { allowEmpty?: boolean },
  ): string {
    const trimmed = rawPath.trim()
    if (trimmed.length === 0) {
      if (options?.allowEmpty) return ''
      throw new Error('Path must not be empty.')
    }
    if (trimmed.includes('\0')) {
      throw new Error('Invalid path: NUL byte is not allowed.')
    }
    if (
      trimmed.startsWith('/') ||
      trimmed.startsWith('\\') ||
      WINDOWS_DRIVE_PREFIX.test(trimmed)
    ) {
      throw new Error(
        `Access denied: absolute path "${rawPath}" is not allowed.`,
      )
    }

    const rawSegments = trimmed.split(/[/\\]/)
    for (const segment of rawSegments) {
      if (segment === '..' || segment === '.') {
        throw new Error(
          `Access denied: path traversal in "${rawPath}" is not allowed.`,
        )
      }
      if (segment.startsWith('.')) {
        throw new Error(
          `Access denied: hidden or config path "${rawPath}" is not allowed.`,
        )
      }
    }

    const normalized = normalizePath(trimmed.replace(/\\/g, '/')).replace(
      /^\/+|\/+$/g,
      '',
    )
    if (normalized.length === 0) {
      if (options?.allowEmpty) return ''
      throw new Error('Path must not be empty.')
    }

    if (this.isHiddenOrConfigPath(normalized)) {
      throw new Error(
        `Access denied: hidden or config directory path "${normalized}" is not allowed.`,
      )
    }
    if (
      matchesAnyGlob(normalized, excludeMatchers) ||
      matchesAnyGlob(`${normalized}/`, excludeMatchers)
    ) {
      throw new Error(
        `Access denied: "${normalized}" is excluded by vault excludePatterns.`,
      )
    }

    return normalized
  }

  private listFiles(rawArgs: unknown, signal: AbortSignal): string {
    if (signal.aborted) {
      throw new Error('Aborted')
    }
    const args = vaultListFilesArgsSchema.parse(rawArgs)
    const excludeMatchers = this.getExcludeMatchers()
    const folder =
      args.folder && args.folder.trim() !== '/'
        ? this.validateVaultPath(args.folder, excludeMatchers, {
            allowEmpty: true,
          })
        : ''
    const limit = args.limit ?? DEFAULT_LIST_FILES_LIMIT

    const matchedPaths = this.app.vault
      .getMarkdownFiles()
      .map((file) => file.path)
      .filter((filePath) => {
        if (this.isPathExcluded(filePath, excludeMatchers)) return false
        if (folder && !filePath.startsWith(`${folder}/`)) return false
        return true
      })
      .sort((a, b) => a.localeCompare(b))

    let files = matchedPaths.slice(0, limit)
    let truncated = matchedPaths.length > files.length

    const buildPayload = (items: string[], isTruncated: boolean) =>
      JSON.stringify({
        folder: folder || '/',
        totalMatched: matchedPaths.length,
        returned: items.length,
        truncated: isTruncated,
        files: items,
      })

    let output = buildPayload(files, truncated)
    while (output.length > MAX_TOOL_OUTPUT_CHARS && files.length > 0) {
      files = files.slice(0, Math.max(0, Math.floor(files.length * 0.75)))
      truncated = true
      output = buildPayload(files, truncated)
    }
    return output
  }

  private async searchNotes(
    rawArgs: unknown,
    signal: AbortSignal,
  ): Promise<string> {
    const args = vaultSearchNotesArgsSchema.parse(rawArgs)
    const excludeMatchers = this.getExcludeMatchers()
    const folder =
      args.folder && args.folder.trim() !== '/'
        ? this.validateVaultPath(args.folder, excludeMatchers, {
            allowEmpty: true,
          })
        : ''
    const limit = args.limit ?? DEFAULT_SEARCH_LIMIT
    const queryLower = args.query.toLowerCase()

    const candidateFiles = this.app.vault
      .getMarkdownFiles()
      .filter((file) => {
        if (this.isPathExcluded(file.path, excludeMatchers)) return false
        if (folder && !file.path.startsWith(`${folder}/`)) return false
        return true
      })
      .sort((a, b) => a.path.localeCompare(b.path))

    const results: VaultSearchResultItem[] = []
    let truncated = false

    for (const file of candidateFiles) {
      if (signal.aborted) {
        throw new Error('Aborted')
      }
      const matchedInPath = file.path.toLowerCase().includes(queryLower)
      const content = await readTFileContent(file, this.app)
      if (signal.aborted) {
        throw new Error('Aborted')
      }

      const snippets: VaultSearchSnippet[] = []
      const lines = content.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(queryLower)) {
          snippets.push({
            line: i + 1,
            text: truncateSnippet(lines[i], MAX_SNIPPET_CHARS),
          })
          if (snippets.length >= MAX_SNIPPETS_PER_FILE) {
            break
          }
        }
      }

      if (matchedInPath || snippets.length > 0) {
        if (results.length >= limit) {
          truncated = true
          break
        }
        results.push({
          path: file.path,
          matchedInPath,
          snippets,
        })
      }
    }

    let boundedResults = results
    const buildPayload = (
      items: VaultSearchResultItem[],
      isTruncated: boolean,
    ) =>
      JSON.stringify({
        query: args.query,
        folder: folder || '/',
        returned: items.length,
        truncated: isTruncated,
        results: items,
      })

    let output = buildPayload(boundedResults, truncated)
    while (output.length > MAX_TOOL_OUTPUT_CHARS && boundedResults.length > 0) {
      boundedResults = boundedResults.slice(
        0,
        Math.max(0, Math.floor(boundedResults.length * 0.75)),
      )
      truncated = true
      output = buildPayload(boundedResults, truncated)
    }
    return output
  }

  private async readNote(
    rawArgs: unknown,
    signal: AbortSignal,
  ): Promise<string> {
    if (signal.aborted) {
      throw new Error('Aborted')
    }
    const args = vaultReadNoteArgsSchema.parse(rawArgs)
    const excludeMatchers = this.getExcludeMatchers()
    const normalizedPath = this.validateVaultPath(args.path, excludeMatchers)

    const file = this.app.vault.getAbstractFileByPath(normalizedPath)
    if (!(file instanceof TFile)) {
      throw new Error(`Note not found: "${normalizedPath}".`)
    }

    const fullContent = await readTFileContent(file, this.app)
    if (signal.aborted) {
      throw new Error('Aborted')
    }

    const lines = fullContent.split(/\r?\n/)
    const totalLines = lines.length
    const startLine = Math.min(args.startLine ?? 1, Math.max(1, totalLines))
    const requestedEndLine = args.endLine ?? totalLines
    const endLine = Math.min(requestedEndLine, totalLines)

    const selectedLines =
      totalLines === 0 ? [] : lines.slice(startLine - 1, endLine)
    const selectedContent = selectedLines.join('\n')

    const { text: boundedContent, truncated } = truncateContent(
      selectedContent,
      MAX_READ_NOTE_CHARS,
    )

    return JSON.stringify({
      path: file.path,
      totalLines,
      startLine,
      endLine:
        truncated && boundedContent.length > 0
          ? startLine + boundedContent.split('\n').length - 1
          : endLine,
      totalChars: selectedContent.length,
      returnedChars: boundedContent.length,
      truncated,
      ...(truncated
        ? {
            notice:
              'Note content was truncated to stay within size limits. Pass startLine and endLine to read specific sections.',
          }
        : {}),
      content: boundedContent,
    })
  }

  private getLinks(rawArgs: unknown, signal: AbortSignal): string {
    if (signal.aborted) {
      throw new Error('Aborted')
    }
    const args = vaultGetLinksArgsSchema.parse(rawArgs)
    const excludeMatchers = this.getExcludeMatchers()
    const normalizedPath = this.validateVaultPath(args.path, excludeMatchers)

    const file = this.app.vault.getAbstractFileByPath(normalizedPath)
    if (!(file instanceof TFile)) {
      throw new Error(`Note not found: "${normalizedPath}".`)
    }

    const resolvedLinks = this.app.metadataCache?.resolvedLinks ?? {}
    const unresolvedLinksMap = this.app.metadataCache?.unresolvedLinks ?? {}

    const outgoingAll = Object.keys(resolvedLinks[file.path] ?? {})
      .filter((targetPath) => !this.isPathExcluded(targetPath, excludeMatchers))
      .sort((a, b) => a.localeCompare(b))

    const backlinksAll = Object.entries(resolvedLinks)
      .filter(([sourcePath, targets]) => {
        if (this.isPathExcluded(sourcePath, excludeMatchers)) return false
        return (targets?.[file.path] ?? 0) > 0
      })
      .map(([sourcePath]) => sourcePath)
      .sort((a, b) => a.localeCompare(b))

    const unresolvedAll = Object.keys(unresolvedLinksMap[file.path] ?? {})
      .filter((target) => {
        const cleanTarget = target.replace(/\\/g, '/').replace(/^\/+/, '')
        if (this.isPathExcluded(cleanTarget, excludeMatchers)) return false
        if (
          !cleanTarget.toLowerCase().endsWith('.md') &&
          this.isPathExcluded(`${cleanTarget}.md`, excludeMatchers)
        ) {
          return false
        }
        return true
      })
      .sort((a, b) => a.localeCompare(b))

    let outgoingLinks = outgoingAll.slice(0, MAX_LINKS_PER_GROUP)
    let backlinks = backlinksAll.slice(0, MAX_LINKS_PER_GROUP)
    let unresolvedLinks = unresolvedAll.slice(0, MAX_LINKS_PER_GROUP)
    let truncated =
      outgoingAll.length > outgoingLinks.length ||
      backlinksAll.length > backlinks.length ||
      unresolvedAll.length > unresolvedLinks.length

    const buildPayload = (
      out: string[],
      back: string[],
      unres: string[],
      isTruncated: boolean,
    ) =>
      JSON.stringify({
        path: file.path,
        outgoingLinks: out,
        backlinks: back,
        unresolvedLinks: unres,
        truncated: isTruncated,
      })

    let output = buildPayload(
      outgoingLinks,
      backlinks,
      unresolvedLinks,
      truncated,
    )
    while (
      output.length > MAX_TOOL_OUTPUT_CHARS &&
      (outgoingLinks.length > 0 ||
        backlinks.length > 0 ||
        unresolvedLinks.length > 0)
    ) {
      outgoingLinks = outgoingLinks.slice(
        0,
        Math.floor(outgoingLinks.length * 0.75),
      )
      backlinks = backlinks.slice(0, Math.floor(backlinks.length * 0.75))
      unresolvedLinks = unresolvedLinks.slice(
        0,
        Math.floor(unresolvedLinks.length * 0.75),
      )
      truncated = true
      output = buildPayload(
        outgoingLinks,
        backlinks,
        unresolvedLinks,
        truncated,
      )
    }

    return output
  }

  private async proposeEdit(
    rawArgs: unknown,
    signal: AbortSignal,
  ): Promise<string> {
    if (signal.aborted) {
      throw new Error('Aborted')
    }
    const args = vaultProposeEditArgsSchema.parse(rawArgs)
    const excludeMatchers = this.getExcludeMatchers()
    const normalizedPath = this.validateVaultPath(args.path, excludeMatchers)

    const file = this.app.vault.getAbstractFileByPath(normalizedPath)
    if (!(file instanceof TFile)) {
      throw new Error(
        `Note not found: "${normalizedPath}". Use vault_create_note to create a new note.`,
      )
    }

    const originalContent = await readTFileContent(file, this.app)
    const originalMtime = file.stat?.mtime
    if (signal.aborted) {
      throw new Error('Aborted')
    }

    await this.app.workspace.getLeaf(true).setViewState({
      type: APPLY_VIEW_TYPE,
      active: true,
      state: {
        file,
        originalContent,
        originalMtime,
        newContent: args.newContent,
      } satisfies ApplyViewState,
    })

    return JSON.stringify({
      status: 'opened_in_apply_view',
      path: file.path,
      message: `Opened proposed edit for "${file.path}" in ApplyView for diff review. Changes are not saved until the user accepts them.`,
    })
  }

  private async createNote(
    rawArgs: unknown,
    signal: AbortSignal,
  ): Promise<string> {
    if (signal.aborted) {
      throw new Error('Aborted')
    }
    const args = vaultCreateNoteArgsSchema.parse(rawArgs)
    const excludeMatchers = this.getExcludeMatchers()

    const preNormalized = this.validateVaultPath(args.path, excludeMatchers)
    const targetPath = ensureMarkdownNotePath(preNormalized)
    // Re-validate after ensuring .md extension so patterns like "private/*.md" match.
    const normalizedPath = this.validateVaultPath(targetPath, excludeMatchers)

    const existing = this.app.vault.getAbstractFileByPath(normalizedPath)
    if (existing) {
      throw new Error(
        `File already exists: "${normalizedPath}". Use vault_propose_edit to propose edits to existing notes.`,
      )
    }

    await this.ensureParentFoldersExist(normalizedPath, excludeMatchers)
    if (signal.aborted) {
      throw new Error('Aborted')
    }

    const createdFile = await this.app.vault.create(normalizedPath, '')
    const originalMtime = createdFile.stat?.mtime

    await this.app.workspace.getLeaf(true).setViewState({
      type: APPLY_VIEW_TYPE,
      active: true,
      state: {
        file: createdFile,
        originalContent: '',
        originalMtime,
        newContent: args.content,
      } satisfies ApplyViewState,
    })

    return JSON.stringify({
      status: 'opened_in_apply_view',
      path: createdFile.path,
      message: `Created "${createdFile.path}" and opened proposed content in ApplyView for diff review. Content is not saved until the user accepts it.`,
    })
  }

  private async ensureParentFoldersExist(
    filePath: string,
    excludeMatchers: Minimatch[],
  ): Promise<void> {
    const segments = filePath.split('/')
    if (segments.length <= 1) return

    let current = ''
    for (let i = 0; i < segments.length - 1; i++) {
      current = current ? `${current}/${segments[i]}` : segments[i]
      this.validateVaultPath(current, excludeMatchers)
      const existing = this.app.vault.getAbstractFileByPath(current)
      if (!existing) {
        await this.app.vault.createFolder(current)
      } else if (!(existing instanceof TFolder)) {
        throw new Error(
          `Cannot create folder "${current}": a file already exists at that path.`,
        )
      }
    }
  }
}

function parseToolArgs(args?: string): Record<string, unknown> {
  if (args === undefined || args.trim() === '') {
    return {}
  }
  const parsed: unknown = JSON.parse(args)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Tool arguments must be a JSON object.')
  }
  return parsed as Record<string, unknown>
}

function ensureMarkdownNotePath(vaultPath: string): string {
  const lastSlash = vaultPath.lastIndexOf('/')
  const basename = lastSlash >= 0 ? vaultPath.slice(lastSlash + 1) : vaultPath
  const lastDot = basename.lastIndexOf('.')
  if (lastDot === -1) {
    return `${vaultPath}.md`
  }
  const ext = basename.slice(lastDot).toLowerCase()
  if (ext !== '.md') {
    throw new Error(
      `Only Markdown (.md) notes can be created; received "${vaultPath}".`,
    )
  }
  return vaultPath
}

function truncateSnippet(line: string, maxChars: number): string {
  const trimmed = line.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`
}

function truncateContent(
  content: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (content.length <= maxChars) {
    return { text: content, truncated: false }
  }
  const slice = content.slice(0, maxChars)
  const lastNewline = slice.lastIndexOf('\n')
  if (lastNewline > Math.floor(maxChars * 0.5)) {
    return { text: slice.slice(0, lastNewline), truncated: true }
  }
  return { text: slice, truncated: true }
}
