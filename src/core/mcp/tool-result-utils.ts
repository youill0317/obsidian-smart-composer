import { McpToolCallResult } from '../../types/mcp.types'

type McpContentBlock = McpToolCallResult['content'][number]

export type FormattedMcpToolCallResult = {
  text: string
  hasReadableContent: boolean
}

type FormattedMcpContentBlock = {
  text: string
  isReadable: boolean
}

function formatMcpContentBlockWithMeta(
  block: McpContentBlock,
): FormattedMcpContentBlock {
  if (!block || typeof block !== 'object') {
    return {
      text: '[Unsupported MCP content block type: unknown]',
      isReadable: false,
    }
  }

  switch (block.type) {
    case 'text':
      if (typeof block.text === 'string') {
        return {
          text: block.text,
          isReadable: true,
        }
      }
      return {
        text: '[Unsupported MCP content block type: text]',
        isReadable: false,
      }

    case 'resource': {
      const resource = block.resource
      if (resource && 'text' in resource && typeof resource.text === 'string') {
        const mimeSuffix = resource.mimeType ? ` (${resource.mimeType})` : ''
        const header = `[Resource: ${resource.uri}${mimeSuffix}]`
        return {
          text: resource.text ? `${header}\n${resource.text}` : header,
          isReadable: true,
        }
      }
      if (resource && 'blob' in resource) {
        const mimeSuffix = resource.mimeType ? ` (${resource.mimeType})` : ''
        return {
          text: `[Omitted binary resource: ${resource.uri}${mimeSuffix}]`,
          isReadable: false,
        }
      }
      const uri =
        resource &&
        typeof (resource as { uri?: unknown }).uri === 'string' &&
        (resource as { uri: string }).uri
          ? (resource as { uri: string }).uri
          : 'unknown'
      return {
        text: `[Unsupported resource block: ${uri}]`,
        isReadable: false,
      }
    }

    case 'resource_link': {
      const label = block.title || block.name
      const mimeSuffix = block.mimeType ? ` (${block.mimeType})` : ''
      const header = `[Resource link: ${label} - ${block.uri}${mimeSuffix}]`
      return {
        text: block.description ? `${header}\n${block.description}` : header,
        isReadable: true,
      }
    }

    case 'image':
    case 'audio': {
      const mimeSuffix = block.mimeType ? ` (${block.mimeType})` : ''
      return {
        text: `[Omitted ${block.type} content${mimeSuffix}]`,
        isReadable: false,
      }
    }

    default: {
      const unknownType =
        typeof (block as { type?: unknown }).type === 'string'
          ? (block as { type: string }).type
          : 'unknown'
      return {
        text: `[Unsupported MCP content block type: ${unknownType}]`,
        isReadable: false,
      }
    }
  }
}

function normalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeJsonValue)
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, normalizeJsonValue(record[key])]),
    )
  }
  return value
}

function hasEquivalentStructuredJsonText(
  content: McpContentBlock[],
  structuredContent: unknown,
): boolean {
  const canonicalStructured = JSON.stringify(
    normalizeJsonValue(structuredContent),
  )
  return content.some((block) => {
    if (
      !block ||
      typeof block !== 'object' ||
      block.type !== 'text' ||
      typeof block.text !== 'string'
    ) {
      return false
    }
    const trimmed = block.text.trim()
    if (!trimmed) {
      return false
    }
    try {
      return (
        JSON.stringify(normalizeJsonValue(JSON.parse(trimmed))) ===
        canonicalStructured
      )
    } catch {
      return false
    }
  })
}

/**
 * Formats a single MCP CallToolResult content block into deterministic plain text.
 * Never decodes or inlines raw base64 bytes from image, audio, or binary blob blocks.
 */
export function formatMcpContentBlock(block: McpContentBlock): string {
  return formatMcpContentBlockWithMeta(block).text
}

/**
 * Normalizes all blocks in an MCP CallToolResult into a single plain-text string
 * along with whether any readable content (text, embedded text resource,
 * resource_link, or structuredContent) was present.
 * - Single text block without additional structuredContent is returned unchanged.
 * - Multiple blocks are formatted in original order and joined by blank lines.
 * - structuredContent is serialized as formatted JSON when content is empty, and
 *   appended alongside non-empty content unless an equivalent JSON text block is
 *   already present.
 * - Throws if both content and structuredContent are absent/empty.
 */
export function formatMcpToolCallResult(
  result: McpToolCallResult,
): FormattedMcpToolCallResult {
  const content = Array.isArray(result.content) ? result.content : []
  const hasStructuredContent =
    result.structuredContent !== undefined && result.structuredContent !== null

  if (content.length === 0) {
    if (hasStructuredContent) {
      return {
        text: JSON.stringify(result.structuredContent, null, 2),
        hasReadableContent: true,
      }
    }
    throw new Error('Tool call returned no content')
  }

  const formattedBlocks = content.map((block) =>
    formatMcpContentBlockWithMeta(block),
  )
  const sections = formattedBlocks.map((block) => block.text)
  let hasReadableContent = formattedBlocks.some((block) => block.isReadable)

  if (
    hasStructuredContent &&
    !hasEquivalentStructuredJsonText(content, result.structuredContent)
  ) {
    sections.push(
      `[Structured content]\n${JSON.stringify(result.structuredContent, null, 2)}`,
    )
    hasReadableContent = true
  }

  return {
    text: sections.join('\n\n'),
    hasReadableContent,
  }
}
