import { Plus, Trash2 } from 'lucide-react'
import { App, Notice } from 'obsidian'
import { useCallback, useState } from 'react'
import TextareaAutosize from 'react-textarea-autosize'
import * as z from 'zod'

import { validateServerName } from '../../../core/mcp/tool-name-utils'
import SmartComposerPlugin from '../../../main'
import {
  McpServerParameters,
  McpServerStatus,
  mcpServerParametersSchema,
} from '../../../types/mcp.types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ReactModal } from '../../common/ReactModal'

type McpServerFormComponentProps = {
  plugin: SmartComposerPlugin
  onClose: () => void
  serverId?: string
}

type EnvRow = {
  id: number
  key: string
  value: string
}

type ArgRow = {
  id: number
  value: string
}

type FormMode = 'structured' | 'json'

const PARAMETERS_PLACEHOLDER = JSON.stringify(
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

export function serializeStructuredMcpParameters({
  command,
  args,
  env,
}: {
  command: string
  args: string[]
  env: { key: string; value: string }[]
}): McpServerParameters {
  const trimmedCommand = command.trim()
  if (trimmedCommand.length === 0) {
    throw new Error('Command is required')
  }

  const normalizedArgs = args
    .map((arg) => arg.trim())
    .filter((arg) => arg.length > 0)

  const envEntries: Record<string, string> = {}
  for (const row of env) {
    const key = row.key.trim()
    if (!key && !row.value) continue
    if (!key) {
      throw new Error('Environment variable name is required')
    }
    envEntries[key] = row.value
  }

  const parameters: McpServerParameters = {
    command: trimmedCommand,
    ...(normalizedArgs.length > 0 ? { args: normalizedArgs } : {}),
    ...(Object.keys(envEntries).length > 0 ? { env: envEntries } : {}),
  }

  return mcpServerParametersSchema.strict().parse(parameters)
}

export function validateRawMcpParameters(rawJson: string): McpServerParameters {
  if (rawJson.trim().length === 0) {
    throw new Error('Parameters are required')
  }
  let parsedParameters: unknown
  try {
    parsedParameters = JSON.parse(rawJson)
  } catch {
    throw new Error('Invalid JSON format')
  }
  try {
    return mcpServerParametersSchema.strict().parse(parsedParameters)
  } catch (error) {
    if (error instanceof z.ZodError) {
      const formattedErrors = error.errors
        .map((err) => {
          const path = err.path.length > 0 ? `${err.path.join('.')}: ` : ''
          return `${path}${err.message}`
        })
        .join('\n')
      throw new Error(formattedErrors)
    }
    throw error
  }
}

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

export function McpServerFormComponent({
  plugin,
  onClose,
  serverId,
}: McpServerFormComponentProps) {
  const existingServer = serverId
    ? plugin.settings.mcp.servers.find((server) => server.id === serverId)
    : undefined

  const [mode, setMode] = useState<FormMode>('structured')
  const [name, setName] = useState(existingServer?.id ?? '')
  const [command, setCommand] = useState(
    existingServer?.parameters.command ?? '',
  )
  const [argRows, setArgRows] = useState<ArgRow[]>(() =>
    (existingServer?.parameters.args ?? []).map((value, index) => ({
      id: index + 1,
      value,
    })),
  )
  const [envRows, setEnvRows] = useState<EnvRow[]>(() =>
    Object.entries(existingServer?.parameters.env ?? {}).map(
      ([key, value], index) => ({
        id: index + 1,
        key,
        value,
      }),
    ),
  )
  const [nextRowId, setNextRowId] = useState(() =>
    Math.max(
      (existingServer?.parameters.args?.length ?? 0) + 1,
      Object.keys(existingServer?.parameters.env ?? {}).length + 1,
      1,
    ),
  )
  const [rawJson, setRawJson] = useState(
    existingServer ? JSON.stringify(existingServer.parameters, null, 2) : '',
  )
  const [showValidation, setShowValidation] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)

  const validateCurrentParameters = useCallback(
    (
      nextMode: FormMode,
      nextState: {
        command: string
        argRows: ArgRow[]
        envRows: EnvRow[]
        rawJson: string
      },
    ): string | null => {
      try {
        if (nextMode === 'structured') {
          serializeStructuredMcpParameters({
            command: nextState.command,
            args: nextState.argRows.map((row) => row.value),
            env: nextState.envRows,
          })
        } else {
          validateRawMcpParameters(nextState.rawJson)
        }
        return null
      } catch (error) {
        return error instanceof Error ? error.message : 'Invalid parameters'
      }
    },
    [],
  )

  const runDeferredValidation = useCallback(
    (overrides?: {
      mode?: FormMode
      command?: string
      argRows?: ArgRow[]
      envRows?: EnvRow[]
      rawJson?: string
    }) => {
      setShowValidation(true)
      const error = validateCurrentParameters(overrides?.mode ?? mode, {
        command: overrides?.command ?? command,
        argRows: overrides?.argRows ?? argRows,
        envRows: overrides?.envRows ?? envRows,
        rawJson: overrides?.rawJson ?? rawJson,
      })
      setValidationError(error)
      return error
    },
    [argRows, command, envRows, mode, rawJson, validateCurrentParameters],
  )

  const handleToggleMode = () => {
    if (mode === 'structured') {
      const normalizedArgs = argRows
        .map((row) => row.value.trim())
        .filter((arg) => arg.length > 0)
      const envEntries: Record<string, string> = {}
      for (const row of envRows) {
        const key = row.key.trim()
        if (key) {
          envEntries[key] = row.value
        }
      }
      const nextParameters: Partial<McpServerParameters> = {
        command: command.trim(),
        ...(normalizedArgs.length > 0 ? { args: normalizedArgs } : {}),
        ...(Object.keys(envEntries).length > 0 ? { env: envEntries } : {}),
      }
      const serialized =
        command.trim() ||
        normalizedArgs.length > 0 ||
        Object.keys(envEntries).length > 0
          ? JSON.stringify(nextParameters, null, 2)
          : rawJson
      setRawJson(serialized)
      setMode('json')
      if (showValidation) {
        setValidationError(
          validateCurrentParameters('json', {
            command,
            argRows,
            envRows,
            rawJson: serialized,
          }),
        )
      }
      return
    }

    if (rawJson.trim().length === 0) {
      setCommand('')
      setArgRows([])
      setEnvRows([])
      setMode('structured')
      if (showValidation) {
        setValidationError(
          validateCurrentParameters('structured', {
            command: '',
            argRows: [],
            envRows: [],
            rawJson,
          }),
        )
      }
      return
    }

    try {
      const parsed = validateRawMcpParameters(rawJson)
      const nextArgs = (parsed.args ?? []).map((value, index) => ({
        id: nextRowId + index,
        value,
      }))
      const envOffset = nextRowId + nextArgs.length
      const nextEnv = Object.entries(parsed.env ?? {}).map(
        ([key, value], index) => ({
          id: envOffset + index,
          key,
          value,
        }),
      )
      setNextRowId(envOffset + nextEnv.length + 1)
      setCommand(parsed.command)
      setArgRows(nextArgs)
      setEnvRows(nextEnv)
      setMode('structured')
      setValidationError(null)
    } catch (error) {
      setShowValidation(true)
      setValidationError(
        error instanceof Error ? error.message : 'Invalid JSON format',
      )
    }
  }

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

      setShowValidation(true)
      const validatedParameters: McpServerParameters =
        mode === 'structured'
          ? serializeStructuredMcpParameters({
              command,
              args: argRows.map((row) => row.value),
              env: envRows,
            })
          : validateRawMcpParameters(rawJson)
      setValidationError(null)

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

      if (existingServer) {
        const mcpManager = await plugin.getMcpManager()
        const serverState = mcpManager
          .getServers()
          .find((s) => s.name === serverName)
        if (serverState?.status === McpServerStatus.Error) {
          void mcpManager.retryServer(serverName)
        }
      }

      onClose()
    } catch (error) {
      if (error instanceof Error) {
        setValidationError(error.message)
        new Notice(error.message)
      } else {
        console.error(error)
        new Notice('Failed to add MCP server.')
      }
    }
  }

  const handleCommandChange = (nextCommand: string) => {
    setCommand(nextCommand)
    if (showValidation) {
      setValidationError(
        validateCurrentParameters('structured', {
          command: nextCommand,
          argRows,
          envRows,
          rawJson,
        }),
      )
    }
  }

  const handleAddArg = () => {
    const id = nextRowId
    setNextRowId(id + 1)
    setArgRows((prev) => [...prev, { id, value: '' }])
  }

  const handleArgChange = (id: number, value: string) => {
    const nextArgs = argRows.map((row) =>
      row.id === id ? { ...row, value } : row,
    )
    setArgRows(nextArgs)
    if (showValidation) {
      setValidationError(
        validateCurrentParameters('structured', {
          command,
          argRows: nextArgs,
          envRows,
          rawJson,
        }),
      )
    }
  }

  const handleRemoveArg = (id: number) => {
    const nextArgs = argRows.filter((row) => row.id !== id)
    setArgRows(nextArgs)
    if (showValidation) {
      setValidationError(
        validateCurrentParameters('structured', {
          command,
          argRows: nextArgs,
          envRows,
          rawJson,
        }),
      )
    }
  }

  const handleAddEnv = () => {
    const id = nextRowId
    setNextRowId(id + 1)
    setEnvRows((prev) => [...prev, { id, key: '', value: '' }])
  }

  const handleEnvChange = (
    id: number,
    field: 'key' | 'value',
    value: string,
  ) => {
    const nextEnv = envRows.map((row) =>
      row.id === id ? { ...row, [field]: value } : row,
    )
    setEnvRows(nextEnv)
    if (showValidation) {
      setValidationError(
        validateCurrentParameters('structured', {
          command,
          argRows,
          envRows: nextEnv,
          rawJson,
        }),
      )
    }
  }

  const handleRemoveEnv = (id: number) => {
    const nextEnv = envRows.filter((row) => row.id !== id)
    setEnvRows(nextEnv)
    if (showValidation) {
      setValidationError(
        validateCurrentParameters('structured', {
          command,
          argRows,
          envRows: nextEnv,
          rawJson,
        }),
      )
    }
  }

  return (
    <>
      <ObsidianSetting name="Name" desc="The name of the MCP server" required>
        <ObsidianTextInput
          value={name}
          onChange={(value: string) => setName(value)}
          placeholder="e.g. 'github'"
        />
      </ObsidianSetting>

      <div className="smtcmp-mcp-server-modal-mode-bar">
        <span className="smtcmp-mcp-server-modal-section-title">
          Server Configuration
        </span>
        <button
          type="button"
          className="smtcmp-mcp-server-modal-mode-toggle"
          onClick={handleToggleMode}
        >
          {mode === 'structured' ? 'Edit raw JSON' : 'Use structured form'}
        </button>
      </div>

      {mode === 'structured' ? (
        <div className="smtcmp-mcp-server-modal-structured">
          <ObsidianSetting
            name="Command"
            desc="Executable to launch the MCP server (for example, npx, node, or uvx)"
            required
          >
            <ObsidianTextInput
              value={command}
              onChange={handleCommandChange}
              onBlur={() => {
                runDeferredValidation()
              }}
              placeholder="e.g. npx"
            />
          </ObsidianSetting>

          <div className="smtcmp-mcp-server-modal-list-section">
            <div className="smtcmp-mcp-server-modal-list-header">
              <div>
                <div className="smtcmp-mcp-server-modal-list-title">
                  Arguments
                </div>
                <div className="smtcmp-mcp-server-modal-list-desc">
                  Command-line arguments passed to the executable in order
                </div>
              </div>
              <button
                type="button"
                className="smtcmp-mcp-server-modal-add-btn"
                onClick={handleAddArg}
              >
                <Plus size={14} aria-hidden="true" />
                <span>Add argument</span>
              </button>
            </div>
            {argRows.length > 0 && (
              <div className="smtcmp-mcp-server-modal-rows">
                {argRows.map((row, index) => (
                  <div key={row.id} className="smtcmp-mcp-server-modal-arg-row">
                    <input
                      type="text"
                      value={row.value}
                      onChange={(e) => handleArgChange(row.id, e.target.value)}
                      onBlur={() => {
                        runDeferredValidation()
                      }}
                      placeholder={
                        index === 0
                          ? '-y'
                          : '@modelcontextprotocol/server-github'
                      }
                      aria-label={`Argument ${index + 1}`}
                    />
                    <button
                      type="button"
                      className="clickable-icon"
                      aria-label={`Remove argument ${index + 1}`}
                      onClick={() => handleRemoveArg(row.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="smtcmp-mcp-server-modal-list-section">
            <div className="smtcmp-mcp-server-modal-list-header">
              <div>
                <div className="smtcmp-mcp-server-modal-list-title">
                  Environment variables
                </div>
                <div className="smtcmp-mcp-server-modal-list-desc">
                  Key-value pairs injected into the server process environment
                </div>
              </div>
              <button
                type="button"
                className="smtcmp-mcp-server-modal-add-btn"
                onClick={handleAddEnv}
              >
                <Plus size={14} aria-hidden="true" />
                <span>Add variable</span>
              </button>
            </div>
            {envRows.length > 0 && (
              <div className="smtcmp-mcp-server-modal-rows">
                {envRows.map((row, index) => (
                  <div key={row.id} className="smtcmp-mcp-server-modal-env-row">
                    <input
                      type="text"
                      value={row.key}
                      onChange={(e) =>
                        handleEnvChange(row.id, 'key', e.target.value)
                      }
                      onBlur={() => {
                        runDeferredValidation()
                      }}
                      placeholder="KEY"
                      aria-label={`Environment variable name ${index + 1}`}
                    />
                    <input
                      type="text"
                      value={row.value}
                      onChange={(e) =>
                        handleEnvChange(row.id, 'value', e.target.value)
                      }
                      onBlur={() => {
                        runDeferredValidation()
                      }}
                      placeholder="Value"
                      aria-label={`Environment variable value ${index + 1}`}
                    />
                    <button
                      type="button"
                      className="clickable-icon"
                      aria-label={`Remove environment variable ${index + 1}`}
                      onClick={() => handleRemoveEnv(row.id)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          <ObsidianSetting
            name="Parameters (JSON)"
            desc={`JSON configuration with "command", optional "args" array, and optional "env" object.`}
            className="smtcmp-settings-textarea-header"
            required
          />
          <TextareaAutosize
            value={rawJson}
            placeholder={PARAMETERS_PLACEHOLDER}
            onChange={(e) => {
              const nextValue = e.target.value
              setRawJson(nextValue)
              if (showValidation) {
                setValidationError(
                  validateCurrentParameters('json', {
                    command,
                    argRows,
                    envRows,
                    rawJson: nextValue,
                  }),
                )
              }
            }}
            onBlur={() => {
              runDeferredValidation()
            }}
            className="smtcmp-mcp-server-modal-textarea"
            maxRows={20}
            minRows={PARAMETERS_PLACEHOLDER.split('\n').length}
          />
        </>
      )}

      {showValidation &&
        (validationError !== null ? (
          <div
            className="smtcmp-mcp-server-modal-validation smtcmp-mcp-server-modal-validation--error"
            role="alert"
          >
            {validationError}
          </div>
        ) : (
          <div className="smtcmp-mcp-server-modal-validation smtcmp-mcp-server-modal-validation--success">
            Valid parameters
          </div>
        ))}

      <ObsidianSetting>
        <ObsidianButton text="Save" onClick={handleSubmit} cta />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
