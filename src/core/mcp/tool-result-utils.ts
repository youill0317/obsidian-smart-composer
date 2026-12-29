import { McpToolCallResult } from '../../types/mcp.types'

type McpContentBlock = McpToolCallResult['content'][number]

/**
 * Formats a single MCP CallToolResult content block into deterministic plain text.
 * Never decodes or inlines raw base64 bytes from image, audio, or binary blob blocks.
 */
export function formatMcpContentBlock(block: McpContentBlock): string {
  if (!block || typeof block !== 'object') {
    return '[Unsupported MCP content block type: unknown]'
  }

  switch (block.type) {
    case 'text':
      return block.text

    case 'resource': {
      const resource = block.resource
      if (resource && 'text' in resource && typeof resource.text === 'string') {
        const mimeSuffix = resource.mimeType ? ` (${resource.mimeType})` : ''
        const header = `[Resource: ${resource.uri}${mimeSuffix}]`
        return resource.text ? `${header}\n${resource.text}` : header
      }
      if (resource && 'blob' in resource) {
        const mimeSuffix = resource.mimeType ? ` (${resource.mimeType})` : ''
        return `[Omitted binary resource: ${resource.uri}${mimeSuffix}]`
      }
      const uri =
        resource &&
        typeof (resource as { uri?: unknown }).uri === 'string' &&
        (resource as { uri: string }).uri
          ? (resource as { uri: string }).uri
          : 'unknown'
      return `[Unsupported resource block: ${uri}]`
    }

    case 'resource_link': {
      const label = block.title || block.name
      const mimeSuffix = block.mimeType ? ` (${block.mimeType})` : ''
      const header = `[Resource link: ${label} - ${block.uri}${mimeSuffix}]`
      return block.description ? `${header}\n${block.description}` : header
    }

    case 'image':
    case 'audio': {
      const mimeSuffix = block.mimeType ? ` (${block.mimeType})` : ''
      return `[Omitted ${block.type} content${mimeSuffix}]`
    }

    default: {
      const unknownType =
        typeof (block as { type?: unknown }).type === 'string'
          ? (block as { type: string }).type
          : 'unknown'
      return `[Unsupported MCP content block type: ${unknownType}]`
    }
  }
}

/**
 * Normalizes all blocks in an MCP CallToolResult into a single plain-text string.
 * - Single text block is returned unchanged.
 * - Multiple blocks are formatted in original order and joined by blank lines.
 * - Empty content falls back to formatted JSON of structuredContent when present.
 * - Throws if both content and structuredContent are absent/empty.
 */
export function formatMcpToolCallResult(result: McpToolCallResult): string {
  const content = Array.isArray(result.content) ? result.content : []

  if (content.length === 0) {
    if (
      result.structuredContent !== undefined &&
      result.structuredContent !== null
    ) {
      return JSON.stringify(result.structuredContent, null, 2)
    }
    throw new Error('Tool call returned no content')
  }

  if (content.length === 1 && content[0]?.type === 'text') {
    return content[0].text
  }

  return content.map((block) => formatMcpContentBlock(block)).join('\n\n')
}
