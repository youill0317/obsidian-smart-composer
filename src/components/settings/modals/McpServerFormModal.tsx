import { App, Notice, Platform } from 'obsidian'
import { useCallback, useEffect, useMemo, useState } from 'react'
import TextareaAutosize from 'react-textarea-autosize'
import * as z from 'zod'

import { validateServerName } from '../../../core/mcp/tool-name-utils'
import SmartComposerPlugin from '../../../main'
import {
  McpServerParameters,
  McpTransportType,
  getMcpTransportType,
  isRemoteMcpServerParameters,
  mcpRemoteServerParametersSchema,
  mcpStdioServerParametersSchema,
} from '../../../types/mcp.types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ReactModal } from '../../common/ReactModal'

type McpServerFormComponentProps = {
  plugin: SmartComposerPlugin
  onClose: () => void
  serverId?: string
}

const STDIO_PARAMETERS_PLACEHOLDER = JSON.stringify(
  {
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    env: {
      GITHUB_PERSONAL_ACCESS_TOKEN: '<YOUR_TOKEN>',
    },
  },
  null,
  2,
)

const REMOTE_HEADERS_PLACEHOLDER = JSON.stringify(
  {
    Authorization: 'Bearer <YOUR_TOKEN>',
  },
  null,
  2,
)

export class AddMcpServerModal extends ReactModal<McpServerFormComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin) {
    super({
      app: app,
      Component: McpServerFormComponent,
      props: { plugin },
      options: {
        title: 'Add MCP Server',
      },
    })
  }
}

export class EditMcpServerModal extends ReactModal<McpServerFormComponentProps> {
  constructor(app: App, plugin: SmartComposerPlugin, editServerId: string) {
    super({
      app: app,
      Component: McpServerFormComponent,
      props: { plugin, serverId: editServerId },
      options: {
        title: 'Edit MCP Server',
      },
    })
  }
}

function formatZodError(error: z.ZodError): string {
  return error.errors
    .map((err) => {
      const path = err.path.length > 0 ? `${err.path.join('.')}: ` : ''
      return `${path}${err.message}`
    })
    .join('\n')
}

function McpServerFormComponent({
  plugin,
  onClose,
  serverId,
}: McpServerFormComponentProps) {
  const existingServer = serverId
    ? plugin.settings.mcp.servers.find((server) => server.id === serverId)
    : undefined

  const initialTransport: McpTransportType = existingServer
    ? getMcpTransportType(existingServer.parameters)
    : Platform.isDesktop
      ? 'stdio'
      : 'streamable-http'

  const [name, setName] = useState(existingServer?.id ?? '')
  const [transport, setTransport] = useState<McpTransportType>(initialTransport)
  const [stdioParameters, setStdioParameters] = useState(
    existingServer && !isRemoteMcpServerParameters(existingServer.parameters)
      ? JSON.stringify(existingServer.parameters, null, 2)
      : '',
  )
  const [remoteUrl, setRemoteUrl] = useState(
    existingServer && isRemoteMcpServerParameters(existingServer.parameters)
      ? existingServer.parameters.url
      : '',
  )
  const [remoteHeaders, setRemoteHeaders] = useState(
    existingServer &&
      isRemoteMcpServerParameters(existingServer.parameters) &&
      existingServer.parameters.headers
      ? JSON.stringify(existingServer.parameters.headers, null, 2)
      : '',
  )
  const [remoteHeadersChanged, setRemoteHeadersChanged] = useState(false)
  const hasUnresolvedHeaders = Boolean(
    existingServer &&
      isRemoteMcpServerParameters(existingServer.parameters) &&
      existingServer.credentialsSecretId &&
      (!existingServer.parameters.headers ||
        Object.keys(existingServer.parameters.headers).length === 0),
  )
  const [validationError, setValidationError] = useState<string | null>(null)

  const transportOptions = useMemo<Record<string, string>>(() => {
    const options: Record<string, string> = {
      'streamable-http': 'Streamable HTTP',
      sse: 'SSE (Legacy)',
    }
    if (Platform.isDesktop || initialTransport === 'stdio') {
      options.stdio = 'Local (stdio)'
    }
    return options
  }, [initialTransport])

  const parseFormParameters = useCallback((): McpServerParameters => {
    if (transport === 'stdio') {
      if (stdioParameters.trim().length === 0) {
        throw new Error('Parameters are required')
      }
      let parsedParameters: unknown
      try {
        parsedParameters = JSON.parse(stdioParameters)
      } catch {
        throw new Error('Parameters must be valid JSON')
      }
      return mcpStdioServerParametersSchema.strict().parse(parsedParameters)
    }

    const trimmedUrl = remoteUrl.trim()
    if (trimmedUrl.length === 0) {
      throw new Error('URL is required')
    }

    let parsedHeaders: unknown
    if (remoteHeaders.trim().length > 0) {
      try {
        parsedHeaders = JSON.parse(remoteHeaders)
      } catch {
        throw new Error('Headers must be valid JSON')
      }
    }

    const candidate: Record<string, unknown> = {
      transport,
      url: trimmedUrl,
    }
    if (parsedHeaders !== undefined) {
      candidate.headers = parsedHeaders
    }

    const validated = mcpRemoteServerParametersSchema.strict().parse(candidate)
    if (validated.headers && Object.keys(validated.headers).length === 0) {
      const { headers: _headers, ...withoutEmptyHeaders } = validated
      return withoutEmptyHeaders
    }
    return validated
  }, [transport, stdioParameters, remoteUrl, remoteHeaders])

  const handleSubmit = async () => {
    try {
      const serverName = name.trim()
      if (serverName.length === 0) {
        throw new Error('Name is required')
      }
      validateServerName(serverName)

      if (
        plugin.settings.mcp.servers.find(
          (server) =>
            server.id === serverName && server.id !== existingServer?.id,
        )
      ) {
        throw new Error('Server with same name already exists')
      }

      const validatedParameters = parseFormParameters()
      const hasNewRemoteHeaders =
        isRemoteMcpServerParameters(validatedParameters) &&
        Boolean(
          validatedParameters.headers &&
            Object.keys(validatedParameters.headers).length > 0,
        )

      await plugin.setSettings((current) => ({
        ...current,
        mcp: {
          ...current.mcp,
          servers: existingServer
            ? current.mcp.servers.map((server) =>
                server.id === existingServer.id
                  ? {
                      ...server,
                      id: serverName,
                      parameters: validatedParameters,
                      credentialsSecretId: !isRemoteMcpServerParameters(
                        validatedParameters,
                      )
                        ? undefined
                        : remoteHeadersChanged && !hasNewRemoteHeaders
                          ? undefined
                          : server.credentialsSecretId,
                    }
                  : server,
              )
            : [
                ...current.mcp.servers,
                {
                  id: serverName,
                  parameters: validatedParameters,
                  toolOptions: {},
                  enabled: true,
                },
              ],
        },
      }))

      onClose()
    } catch (error) {
      if (error instanceof z.ZodError) {
        new Notice(formatZodError(error))
      } else if (error instanceof Error) {
        new Notice(error.message)
      } else {
        console.error(error)
        new Notice('Failed to add MCP server.')
      }
    }
  }

  useEffect(() => {
    try {
      parseFormParameters()
      setValidationError(null)
    } catch (error) {
      if (error instanceof z.ZodError) {
        setValidationError(formatZodError(error))
      } else {
        setValidationError(
          error instanceof Error ? error.message : 'Invalid parameters',
        )
      }
    }
  }, [parseFormParameters])

  return (
    <>
      <ObsidianSetting name="Name" desc="The name of the MCP server" required>
        <ObsidianTextInput
          value={name}
          onChange={(value: string) => setName(value)}
          placeholder="e.g. 'github'"
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Transport"
        desc="Connection transport for the MCP server"
        required
      >
        <ObsidianDropdown
          value={transport}
          options={transportOptions}
          onChange={(value: string) => setTransport(value as McpTransportType)}
        />
      </ObsidianSetting>

      {transport === 'stdio' ? (
        <>
          <ObsidianSetting
            name="Parameters"
            desc={`JSON configuration that defines how to run the MCP server. Format must include:
- "command": The executable name (e.g., "npx", "node")
- "args": (Optional) Array of command-line arguments
- "env": (Optional) Key-value pairs of environment variables`}
            className="smtcmp-settings-textarea-header smtcmp-settings-description-preserve-whitespace"
            required
          />
          <TextareaAutosize
            value={stdioParameters}
            placeholder={STDIO_PARAMETERS_PLACEHOLDER}
            onChange={(e) => setStdioParameters(e.target.value)}
            className="smtcmp-mcp-server-modal-textarea"
            maxRows={20}
            minRows={STDIO_PARAMETERS_PLACEHOLDER.split('\n').length}
          />
        </>
      ) : (
        <>
          <ObsidianSetting
            name="URL"
            desc="Remote MCP server endpoint (http:// or https://)"
            required
          >
            <ObsidianTextInput
              value={remoteUrl}
              onChange={(value: string) => setRemoteUrl(value)}
              placeholder={
                transport === 'streamable-http'
                  ? 'https://example.com/mcp'
                  : 'https://example.com/sse'
              }
            />
          </ObsidianSetting>

          <ObsidianSetting
            name="Headers (JSON)"
            desc={
              hasUnresolvedHeaders && !remoteHeadersChanged
                ? 'Headers are stored in Obsidian Keychain but could not be loaded. Leave blank to keep the existing reference, or enter new headers to replace them.'
                : 'Optional HTTP headers sent with requests (e.g., Authorization). Stored in Obsidian Keychain when available.'
            }
            className="smtcmp-settings-textarea-header"
          />
          <TextareaAutosize
            value={remoteHeaders}
            placeholder={REMOTE_HEADERS_PLACEHOLDER}
            onChange={(e) => {
              setRemoteHeaders(e.target.value)
              setRemoteHeadersChanged(true)
            }}
            className="smtcmp-mcp-server-modal-textarea"
            maxRows={12}
            minRows={REMOTE_HEADERS_PLACEHOLDER.split('\n').length}
          />
        </>
      )}

      {validationError !== null ? (
        <div className="smtcmp-mcp-server-modal-validation smtcmp-mcp-server-modal-validation--error">
          {validationError}
        </div>
      ) : (
        <div className="smtcmp-mcp-server-modal-validation smtcmp-mcp-server-modal-validation--success">
          Valid parameters
        </div>
      )}

      <ObsidianSetting>
        <ObsidianButton text="Save" onClick={handleSubmit} cta />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
