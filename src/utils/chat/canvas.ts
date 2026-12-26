import { TFile } from 'obsidian'

const DEFAULT_MAX_CANVAS_MARKDOWN_LENGTH = 50_000
const MAX_NODE_LABEL_LENGTH = 80
const TRUNCATION_NOTICE = '\n\n[Canvas content truncated due to size limit]'

type CanvasNode = {
  id?: unknown
  type?: unknown
  text?: unknown
  file?: unknown
  subpath?: unknown
  url?: unknown
  label?: unknown
}

type CanvasEdge = {
  id?: unknown
  fromNode?: unknown
  toNode?: unknown
  label?: unknown
}

export function isCanvasFile(
  file: Pick<TFile, 'extension' | 'path'> | null | undefined,
): boolean {
  if (!file) return false
  if (typeof file.extension === 'string' && file.extension.length > 0) {
    return file.extension.toLowerCase() === 'canvas'
  }
  return file.path.toLowerCase().endsWith('.canvas')
}

function truncateLabel(text: string): string {
  const singleLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (!singleLine) return 'Text Card'
  const stripped = singleLine.replace(/^#{1,6}\s+/, '').trim()
  if (!stripped) return 'Text Card'
  if (stripped.length <= MAX_NODE_LABEL_LENGTH) {
    return stripped
  }
  return `${stripped.slice(0, MAX_NODE_LABEL_LENGTH - 1)}…`
}

function formatMultilineBullet(prefix: string, content: string): string {
  const lines = content.replace(/\r\n/g, '\n').trim().split('\n')
  if (lines.length === 1) {
    return `- ${prefix}: ${lines[0]}`
  }
  const indented = lines.map((line) => `  ${line}`).join('\n')
  return `- ${prefix}:\n${indented}`
}

function getNodeLabel(node: CanvasNode): string {
  if (node.type === 'group') {
    const label = typeof node.label === 'string' ? node.label.trim() : ''
    return label || 'Untitled Group'
  }
  if (node.type === 'file') {
    const file = typeof node.file === 'string' ? node.file.trim() : ''
    const subpath = typeof node.subpath === 'string' ? node.subpath.trim() : ''
    return file ? `${file}${subpath}` : 'Untitled File'
  }
  if (node.type === 'link') {
    const url = typeof node.url === 'string' ? node.url.trim() : ''
    return url || 'Untitled Link'
  }
  if (node.type === 'text') {
    const text = typeof node.text === 'string' ? node.text : ''
    return truncateLabel(text)
  }
  return typeof node.id === 'string' && node.id.trim().length > 0
    ? node.id.trim()
    : 'Canvas Node'
}

export function parseCanvasToMarkdown(
  rawContent: string,
  options?: {
    maxLength?: number
    filePath?: string
  },
): string {
  const maxLength = options?.maxLength ?? DEFAULT_MAX_CANVAS_MARKDOWN_LENGTH
  const fileSuffix = options?.filePath ? ` (${options.filePath})` : ''

  if (!rawContent || !rawContent.trim()) {
    return `[Unable to parse Canvas file${fileSuffix}: file is empty or invalid JSON]`
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawContent)
  } catch {
    return `[Unable to parse Canvas file${fileSuffix}: invalid JSON format]`
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return `[Unable to parse Canvas file${fileSuffix}: expected a JSON object]`
  }

  const record = parsed as Record<string, unknown>
  const rawNodes = Array.isArray(record.nodes)
    ? (record.nodes as unknown[])
    : []
  const rawEdges = Array.isArray(record.edges)
    ? (record.edges as unknown[])
    : []

  if (rawNodes.length === 0 && rawEdges.length === 0) {
    return '[Empty Canvas]'
  }

  const nodeLabels = new Map<string, string>()
  const groupLines: string[] = []
  const cardLines: string[] = []

  for (const entry of rawNodes) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue
    }
    const node = entry as CanvasNode
    const id = typeof node.id === 'string' ? node.id : ''
    const label = getNodeLabel(node)
    if (id) {
      nodeLabels.set(id, label)
    }

    switch (node.type) {
      case 'group': {
        groupLines.push(`- ${label}`)
        break
      }
      case 'text': {
        const text = typeof node.text === 'string' ? node.text.trim() : ''
        if (text) {
          cardLines.push(formatMultilineBullet('**Text**', text))
        }
        break
      }
      case 'file': {
        const file = typeof node.file === 'string' ? node.file.trim() : ''
        const subpath =
          typeof node.subpath === 'string' ? node.subpath.trim() : ''
        if (file) {
          cardLines.push(`- **File**: [[${file}${subpath}]]`)
        }
        break
      }
      case 'link': {
        const url = typeof node.url === 'string' ? node.url.trim() : ''
        if (url) {
          cardLines.push(`- **Link**: ${url}`)
        }
        break
      }
      default:
        break
    }
  }

  const connectionLines: string[] = []
  for (const entry of rawEdges) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue
    }
    const edge = entry as CanvasEdge
    const fromId = typeof edge.fromNode === 'string' ? edge.fromNode.trim() : ''
    const toId = typeof edge.toNode === 'string' ? edge.toNode.trim() : ''
    if (!fromId || !toId) {
      continue
    }
    const fromLabel = nodeLabels.get(fromId) ?? fromId
    const toLabel = nodeLabels.get(toId) ?? toId
    const edgeLabel = typeof edge.label === 'string' ? edge.label.trim() : ''
    connectionLines.push(
      edgeLabel
        ? `- ${fromLabel} -> ${toLabel} (${edgeLabel})`
        : `- ${fromLabel} -> ${toLabel}`,
    )
  }

  const sections: string[] = []
  if (groupLines.length > 0) {
    sections.push(`## Groups\n${groupLines.join('\n')}`)
  }
  if (cardLines.length > 0) {
    sections.push(`## Cards\n${cardLines.join('\n')}`)
  }
  if (connectionLines.length > 0) {
    sections.push(`## Connections\n${connectionLines.join('\n')}`)
  }

  if (sections.length === 0) {
    return '[Empty Canvas]'
  }

  const markdown = sections.join('\n\n')
  if (markdown.length <= maxLength) {
    return markdown
  }

  const budget = Math.max(0, maxLength - TRUNCATION_NOTICE.length)
  return `${markdown.slice(0, budget)}${TRUNCATION_NOTICE}`
}
