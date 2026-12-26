import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types'
import { z } from 'zod'

export type McpTool = Tool
export type McpToolCallResult = CallToolResult
type McpClient = Client

const httpUrlSchema = z
  .string()
  .url()
  .refine(
    (value) => {
      try {
        const parsed = new URL(value)
        return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      } catch {
        return false
      }
    },
    { message: 'URL must use http:// or https://' },
  )

export const mcpStdioServerParametersSchema = z.object({
  transport: z.literal('stdio').optional(),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
})
export type McpStdioServerParameters = z.infer<
  typeof mcpStdioServerParametersSchema
>

export const mcpRemoteServerParametersSchema = z.object({
  transport: z.enum(['streamable-http', 'sse']),
  url: httpUrlSchema,
  headers: z.record(z.string(), z.string()).optional(),
})
export type McpRemoteServerParameters = z.infer<
  typeof mcpRemoteServerParametersSchema
>

export const mcpServerParametersSchema = z.union([
  mcpStdioServerParametersSchema,
  mcpRemoteServerParametersSchema,
])
export type McpServerParameters = z.infer<typeof mcpServerParametersSchema>

export const strictMcpServerParametersSchema = z.union([
  mcpStdioServerParametersSchema.strict(),
  mcpRemoteServerParametersSchema.strict(),
])

export type McpTransportType = 'stdio' | 'streamable-http' | 'sse'

export function isRemoteMcpServerParameters(
  parameters: McpServerParameters,
): parameters is McpRemoteServerParameters {
  return (
    parameters.transport === 'streamable-http' || parameters.transport === 'sse'
  )
}

export function getMcpTransportType(
  parameters: McpServerParameters,
): McpTransportType {
  return parameters.transport ?? 'stdio'
}

const mcpServerToolOptionsSchema = z.record(
  z.string(),
  z.object({
    disabled: z.boolean().optional(),
    allowAutoExecution: z.boolean().optional(),
  }),
)

export const mcpServerConfigSchema = z.object({
  id: z.string(),
  parameters: mcpServerParametersSchema,
  enabled: z.boolean(),
  toolOptions: mcpServerToolOptionsSchema,
  credentialsSecretId: z.string().optional(),
})
export type McpServerConfig = z.infer<typeof mcpServerConfigSchema>

export enum McpServerStatus {
  Disconnected = 'disconnected',
  Connecting = 'connecting',
  Connected = 'connected',
  Error = 'error',
}

export type McpServerState = {
  name: string
  config: McpServerConfig
} & (
  | {
      status: McpServerStatus.Connecting | McpServerStatus.Disconnected
    }
  | {
      status: McpServerStatus.Connected
      client: McpClient
      tools: McpTool[]
    }
  | {
      status: McpServerStatus.Error
      error: Error
    }
)
