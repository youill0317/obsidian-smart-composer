import { z } from 'zod'

export const VAULT_READ_ONLY_TOOL_NAMES = [
  'vault_list_files',
  'vault_search_notes',
  'vault_read_note',
  'vault_get_links',
] as const

export const VAULT_WRITE_TOOL_NAMES = [
  'vault_propose_edit',
  'vault_create_note',
] as const

export const VAULT_TOOL_NAMES = [
  ...VAULT_READ_ONLY_TOOL_NAMES,
  ...VAULT_WRITE_TOOL_NAMES,
] as const

export type VaultReadOnlyToolName = (typeof VAULT_READ_ONLY_TOOL_NAMES)[number]
export type VaultWriteToolName = (typeof VAULT_WRITE_TOOL_NAMES)[number]
export type VaultToolName = (typeof VAULT_TOOL_NAMES)[number]

const READ_ONLY_TOOL_SET = new Set<string>(VAULT_READ_ONLY_TOOL_NAMES)
const WRITE_TOOL_SET = new Set<string>(VAULT_WRITE_TOOL_NAMES)
const ALL_VAULT_TOOL_SET = new Set<string>(VAULT_TOOL_NAMES)

export function isVaultToolName(name: string): name is VaultToolName {
  return ALL_VAULT_TOOL_SET.has(name)
}

export function isReadOnlyVaultTool(
  name: string,
): name is VaultReadOnlyToolName {
  return READ_ONLY_TOOL_SET.has(name)
}

export function isWriteVaultTool(name: string): name is VaultWriteToolName {
  return WRITE_TOOL_SET.has(name)
}

export const vaultListFilesArgsSchema = z.object({
  folder: z.string().optional(),
  limit: z.number().int().min(1).max(200).optional(),
})

export const vaultSearchNotesArgsSchema = z.object({
  query: z.string().min(1, 'Search query must not be empty.'),
  folder: z.string().optional(),
  limit: z.number().int().min(1).max(50).optional(),
})

export const vaultReadNoteArgsSchema = z
  .object({
    path: z.string().min(1, 'Note path is required.'),
    startLine: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
  })
  .refine(
    (data) =>
      data.startLine === undefined ||
      data.endLine === undefined ||
      data.endLine >= data.startLine,
    {
      message: 'endLine must be greater than or equal to startLine.',
    },
  )

export const vaultGetLinksArgsSchema = z.object({
  path: z.string().min(1, 'Note path is required.'),
})

export const vaultProposeEditArgsSchema = z.object({
  path: z.string().min(1, 'Note path is required.'),
  newContent: z.string(),
})

export const vaultCreateNoteArgsSchema = z.object({
  path: z.string().min(1, 'Note path is required.'),
  content: z.string(),
})
