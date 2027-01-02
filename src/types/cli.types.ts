import * as z from 'zod/v4'

export const CLI_TOOL_NAME = 'sc_cli_execute'
const text = z
  .string()
  .refine((value) => !value.includes('\0'), 'NUL is not allowed')

export const GWSCLI_WRITE_SERVICES = [
  'drive',
  'gmail',
  'calendar',
  'docs',
  'sheets',
  'slides',
  'tasks',
  'chat',
] as const
export type GwscliWriteService = (typeof GWSCLI_WRITE_SERVICES)[number]

export const GOOGLE_OAUTH_AUTH_URI =
  'https://accounts.google.com/o/oauth2/v2/auth'
export const GOOGLE_OAUTH_TOKEN_URI = 'https://oauth2.googleapis.com/token'
export const GOOGLE_OAUTH_ALLOWED_AUTH_HOSTNAMES: ReadonlySet<string> = new Set(
  ['accounts.google.com'],
)
export const GOOGLE_OAUTH_ALLOWED_TOKEN_HOSTNAMES: ReadonlySet<string> =
  new Set(['oauth2.googleapis.com', 'www.googleapis.com'])

export function isAllowedGoogleOAuthEndpoint(
  value: string,
  allowedHostnames: ReadonlySet<string>,
): boolean {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  return (
    parsed.protocol === 'https:' &&
    allowedHostnames.has(parsed.hostname) &&
    !parsed.username &&
    !parsed.password &&
    !parsed.port &&
    !parsed.search &&
    !parsed.hash
  )
}

export const gwscliOAuthClientSchema = z.object({
  clientId: z.string().trim().min(1),
  clientSecret: z.string().trim().min(1),
  authUri: z
    .string()
    .trim()
    .min(1)
    .refine(
      (value) =>
        isAllowedGoogleOAuthEndpoint(
          value,
          GOOGLE_OAUTH_ALLOWED_AUTH_HOSTNAMES,
        ),
      'Unsupported auth_uri. Expected Google OAuth HTTPS endpoint.',
    )
    .default(GOOGLE_OAUTH_AUTH_URI),
  tokenUri: z
    .string()
    .trim()
    .min(1)
    .refine(
      (value) =>
        isAllowedGoogleOAuthEndpoint(
          value,
          GOOGLE_OAUTH_ALLOWED_TOKEN_HOSTNAMES,
        ),
      'Unsupported token_uri. Expected Google OAuth HTTPS endpoint.',
    )
    .default(GOOGLE_OAUTH_TOKEN_URI),
  projectId: z.string().trim().min(1).optional(),
})
export type GwscliOAuthClient = z.infer<typeof gwscliOAuthClientSchema>

export const cliConnectionSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  name: z.string().trim().min(1),
  preset: z.enum(['custom', 'obsidian', 'gwscli']).default('custom'),
  command: z
    .string()
    .trim()
    .min(1)
    .refine((value) => !value.includes('\0'), 'NUL is not allowed'),
  args: z.array(text).default([]),
  // Preserve the argument handling of connections saved before this option existed.
  batchArgumentMode: z.enum(['direct', 'forwarded']).default('forwarded'),
  cwd: text.default(''),
  instructions: z.string().default(''),
  enabled: z.boolean().default(false),
  timeoutSeconds: z.number().int().min(1).max(300).default(60),
  gwscliWriteServices: z.array(z.enum(GWSCLI_WRITE_SERVICES)).default([]),
  credentialsSecretId: z.string().optional(),
  // Runtime-only; stripped before disk persistence by CredentialSettingsStore.
  gwscliOAuthClient: gwscliOAuthClientSchema.optional(),
})
export type CliConnection = z.infer<typeof cliConnectionSchema>

export const DEFAULT_OBSIDIAN_CLI: CliConnection = {
  id: 'obsidian',
  name: 'Obsidian',
  preset: 'obsidian',
  command: 'Obsidian.com',
  args: [],
  batchArgumentMode: 'direct',
  cwd: '',
  instructions:
    'Controls this Obsidian vault: search, read, create and edit notes, and run Obsidian commands. Use it when a request needs notes outside the conversation or a change in the vault. Run help <command> for syntax.',
  enabled: false,
  timeoutSeconds: 60,
  gwscliWriteServices: [],
}

export const DEFAULT_GWSCLI: CliConnection = {
  id: 'gwscli',
  name: 'Google Workspace',
  preset: 'gwscli',
  command: 'gwscli.exe',
  args: [],
  batchArgumentMode: 'direct',
  cwd: '',
  instructions:
    'Use the official Google Workspace CLI (gwscli) for services the user has authorized. Check syntax with <service> <command> --help. Authentication is session-only and managed in Smart Composer Settings -> CLI, and interactive confirmations must be handled by the user outside chat. Never request or supply credentials or approval choices.',
  enabled: false,
  timeoutSeconds: 60,
  gwscliWriteServices: [],
}

export const CLI_PRESETS = [DEFAULT_OBSIDIAN_CLI, DEFAULT_GWSCLI]

const defaultConnections = () =>
  CLI_PRESETS.map((preset) => ({
    ...preset,
    args: [],
    gwscliWriteServices: [],
  }))

// Keeps what is valid in a broken connection and disables it; null if no
// valid connection can be built (id, name or command invalid or missing).
function salvageConnection(raw: unknown): CliConnection | null {
  const valid = cliConnectionSchema.safeParse(raw)
  if (valid.success) return valid.data
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const salvaged: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(cliConnectionSchema.shape)) {
    const own = field.safeParse(record[key])
    const result = own.success ? own : field.safeParse(undefined)
    if (!result.success) return null
    salvaged[key] = result.data
  }
  const result = cliConnectionSchema.safeParse({ ...salvaged, enabled: false })
  return result.success ? result.data : null
}

export const cliSettingsSchema = z
  .object({
    connections: z
      .array(z.unknown())
      .transform((items) =>
        items.flatMap((item) => salvageConnection(item) ?? []),
      )
      .default(defaultConnections())
      .catch(defaultConnections),
  })
  .catch(() => ({ connections: defaultConnections() }))

export const cliRequestSchema = z
  .object({
    cliId: z.string(),
    args: z.array(text),
    stdin: text.optional(),
    // Shown to the user in place of the tool name
    description: z.string().optional(),
  })
  .strict()

export type CliExecution = {
  cliId: string
  name: string
  command: string
  args: string[]
  cwd: string
  stdin?: string
  timeoutSeconds: number
  batchArgumentMode?: 'direct' | 'forwarded'
  automatic: boolean
  configuration: string
}
