import {
  Check,
  CircleMinus,
  Copy,
  Edit,
  Loader2,
  LogOut,
  Play,
  Trash2,
  X,
} from 'lucide-react'
import { App, FileSystemAdapter, Notice } from 'obsidian'
import { ChangeEvent, useEffect, useRef, useState } from 'react'
import { v4 as uuidv4 } from 'uuid'

import { useSettings } from '../../../contexts/settings-context'
import {
  isGwscliCallbackCancelledError,
  parseGoogleOAuthClientJson,
} from '../../../core/cli/gwscliAuth'
import SmartComposerPlugin from '../../../main'
import {
  CLI_PRESETS,
  CliConnection,
  DEFAULT_OBSIDIAN_CLI,
  GWSCLI_WRITE_SERVICES,
  GwscliWriteService,
  cliConnectionSchema,
} from '../../../types/cli.types'
import { ToolCallResponseStatus } from '../../../types/tool-call.types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextArea } from '../../common/ObsidianTextArea'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ObsidianToggle } from '../../common/ObsidianToggle'
import { ReactModal } from '../../common/ReactModal'
import { ConfirmModal, ConfirmModalOptions } from '../../modals/ConfirmModal'

export function buildDeleteCliConfirmOptions(
  connection: Pick<CliConnection, 'name'>,
  onConfirm: () => void | Promise<void>,
): ConfirmModalOptions {
  return {
    title: 'Delete CLI Connection',
    message: `Are you sure you want to delete CLI connection "${connection.name}"?`,
    ctaText: 'Delete',
    onConfirm: () => {
      void onConfirm()
    },
  }
}

type CliTestResult =
  | { state: 'testing' }
  | { state: 'passed' }
  | { state: 'error'; message: string }

const GWSCLI_WRITE_SERVICE_LABELS: Record<GwscliWriteService, string> = {
  drive: 'Drive',
  gmail: 'Gmail',
  calendar: 'Calendar',
  docs: 'Docs',
  sheets: 'Sheets',
  slides: 'Slides',
  tasks: 'Tasks',
  chat: 'Chat',
}

function maskClientId(clientId: string): string {
  const suffix = '.apps.googleusercontent.com'
  if (clientId.endsWith(suffix)) {
    const prefix = clientId.slice(0, -suffix.length)
    return prefix.length > 10
      ? `${prefix.slice(0, 6)}...${prefix.slice(-4)}${suffix}`
      : `${prefix}${suffix}`
  }
  return clientId.length > 16
    ? `${clientId.slice(0, 8)}...${clientId.slice(-4)}`
    : clientId
}

function sameServices(
  a: readonly GwscliWriteService[] | undefined,
  b: readonly GwscliWriteService[] | undefined,
): boolean {
  const left = [...(a ?? [])].sort()
  const right = [...(b ?? [])].sort()
  return left.length === right.length && left.every((v, i) => v === right[i])
}

const testSignature = ({
  enabled: _enabled,
  name: _name,
  gwscliOAuthClient,
  credentialsSecretId,
  gwscliWriteServices,
  ...connection
}: CliConnection) =>
  JSON.stringify({
    ...connection,
    hasClient: !!gwscliOAuthClient,
    clientId: gwscliOAuthClient?.clientId ?? '',
    credentialsSecretId: credentialsSecretId ?? '',
    gwscliWriteServices: [...(gwscliWriteServices ?? [])].sort(),
  })

export function CliSection({
  app,
  plugin,
}: {
  app: App
  plugin: SmartComposerPlugin
}) {
  const { settings, setSettings } = useSettings()
  const [status, setStatus] = useState<
    Record<string, CliTestResult & { signature: string }>
  >({})
  const [, setAuthTick] = useState(0)
  const controllersRef = useRef<Map<string, AbortController>>(new Map())
  const disabled = plugin.toolManager.cli.disabled

  useEffect(() => {
    const controllers = controllersRef.current
    const unsubscribe = plugin.toolManager.cli.gwscliAuth.subscribe(() => {
      setAuthTick((tick) => tick + 1)
    })
    return () => {
      unsubscribe()
      for (const controller of controllers.values()) {
        controller.abort()
      }
      controllers.clear()
    }
  }, [plugin])

  const saveConnections = (
    update: (connections: CliConnection[]) => CliConnection[],
  ) =>
    setSettings((current) => ({
      ...current,
      cli: { ...current.cli, connections: update(current.cli.connections) },
    }))
  const edit = (connection?: CliConnection) =>
    new ReactModal({
      app,
      Component: CliForm,
      props: { plugin, connection },
      options: { title: connection ? 'Edit CLI' : 'Add CLI' },
    }).open()
  const cancelTest = (cliId: string) => {
    const controller = controllersRef.current.get(cliId)
    controller?.abort()
    controllersRef.current.delete(cliId)
  }
  const test = async (connection: CliConnection) => {
    const signature = testSignature(connection)
    const finish = (result: CliTestResult) =>
      setStatus((s) =>
        s[connection.id]?.signature === signature
          ? { ...s, [connection.id]: { ...result, signature } }
          : s,
      )
    const clearStatus = () =>
      setStatus((s) => {
        if (s[connection.id]?.signature !== signature) return s
        return Object.fromEntries(
          Object.entries(s).filter(([id]) => id !== connection.id),
        )
      })
    setStatus((s) => ({
      ...s,
      [connection.id]: { state: 'testing', signature },
    }))

    if (connection.preset === 'gwscli') {
      const controller = new AbortController()
      controllersRef.current.get(connection.id)?.abort()
      controllersRef.current.set(connection.id, controller)
      try {
        await plugin.toolManager.cli.testGwscliConnection(
          connection.id,
          controller.signal,
        )
        finish({ state: 'passed' })
      } catch (error) {
        if (isGwscliCallbackCancelledError(error)) {
          clearStatus()
        } else {
          finish({
            state: 'error',
            message: error instanceof Error ? error.message : String(error),
          })
        }
      } finally {
        if (controllersRef.current.get(connection.id) === controller) {
          controllersRef.current.delete(connection.id)
        }
      }
      return
    }

    try {
      const requests =
        connection.preset === 'obsidian'
          ? [['version'], ['help'], ['vault', 'info=path']]
          : [['--help']]
      for (const args of requests) {
        const request = { cliId: connection.id, args }
        const response = await plugin.toolManager.cli.execute(
          uuidv4(),
          request,
          undefined,
          undefined,
          true,
        )
        if (response.status !== ToolCallResponseStatus.Success) {
          throw new Error(
            response.status === ToolCallResponseStatus.Error
              ? response.error
              : response.status,
          )
        }
        const result = JSON.parse(response.data.text) as { stdout: string }
        if (connection.preset === 'obsidian' && !result.stdout.trim()) {
          throw new Error('Obsidian CLI returned no output.')
        }
        if (args[0] === 'vault') {
          if (!(app.vault.adapter instanceof FileSystemAdapter)) {
            throw new Error('CLI requires a local vault.')
          }
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const { win32 } = require('path') as typeof import('path')
          const vaultPath = app.vault.adapter.getBasePath()
          if (
            win32.normalize(result.stdout.trim()).toLowerCase() !==
            win32.normalize(vaultPath).toLowerCase()
          ) {
            throw new Error('CLI selected a different vault.')
          }
        }
      }
      finish({ state: 'passed' })
    } catch (error) {
      finish({
        state: 'error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  if (disabled) return null
  return (
    <div className="smtcmp-settings-section">
      <div className="smtcmp-settings-header">CLI</div>
      <div className="smtcmp-settings-sub-header">CLI Connections</div>
      <div className="smtcmp-settings-desc-container">
        <div className="smtcmp-settings-desc">
          Command-line tools that chat can run
        </div>
        <div className="smtcmp-settings-actions">
          {CLI_PRESETS.map((preset) =>
            settings.cli.connections.some(
              (c) => c.preset === preset.preset,
            ) ? null : (
              <ObsidianButton
                key={preset.preset}
                text={`Add ${preset.name} Preset`}
                onClick={() => {
                  void saveConnections((connections) =>
                    connections.some((c) => c.preset === preset.preset)
                      ? connections
                      : [
                          ...connections,
                          {
                            ...preset,
                            args: [],
                            gwscliWriteServices: [],
                            id: uuidv4(),
                          },
                        ],
                  )
                }}
              />
            ),
          )}
          <ObsidianButton text="Add CLI" onClick={() => edit()} />
        </div>
      </div>

      <div className="smtcmp-mcp-servers-container">
        <div className="smtcmp-mcp-servers-header">
          <div>CLI</div>
          <div>Status</div>
          <div>Enabled</div>
          <div>Actions</div>
        </div>
        {settings.cli.connections.length > 0 ? (
          settings.cli.connections.map((connection) => {
            const entry = status[connection.id]
            const result =
              entry?.signature === testSignature(connection) ? entry : undefined
            const isGwscli = connection.preset === 'gwscli'
            const sessionConnected = isGwscli
              ? plugin.toolManager.cli.gwscliAuth.isConnected(connection)
              : false
            return (
              <div key={connection.id} className="smtcmp-mcp-server">
                <div className="smtcmp-mcp-server-row">
                  <div className="smtcmp-mcp-server-name">
                    {connection.name}
                  </div>
                  <div className="smtcmp-mcp-server-status">
                    <CliTestStatusBadge
                      result={result}
                      preset={connection.preset}
                      sessionConnected={sessionConnected}
                    />
                  </div>
                  <div className="smtcmp-mcp-server-toggle">
                    <ObsidianToggle
                      value={connection.enabled}
                      onChange={(enabled) => {
                        void saveConnections((connections) =>
                          connections.map((c) =>
                            c.id === connection.id ? { ...c, enabled } : c,
                          ),
                        )
                      }}
                    />
                  </div>
                  <div className="smtcmp-mcp-server-actions">
                    {isGwscli && result?.state === 'testing' ? (
                      <button
                        onClick={() => cancelTest(connection.id)}
                        className="clickable-icon"
                        aria-label="Cancel connection"
                      >
                        <X size={16} />
                      </button>
                    ) : (
                      <button
                        onClick={() => {
                          if (result?.state !== 'testing') void test(connection)
                        }}
                        className="clickable-icon"
                        aria-label={isGwscli ? 'Connect and test' : 'Test'}
                      >
                        <Play size={16} />
                      </button>
                    )}
                    {isGwscli && sessionConnected && (
                      <button
                        onClick={() => {
                          void plugin.toolManager.cli
                            .disconnectGwscli(connection.id)
                            .then(() => {
                              setStatus((s) =>
                                Object.fromEntries(
                                  Object.entries(s).filter(
                                    ([id]) => id !== connection.id,
                                  ),
                                ),
                              )
                              new Notice(
                                'Google Workspace session disconnected.',
                              )
                            })
                        }}
                        className="clickable-icon"
                        aria-label="Disconnect"
                      >
                        <LogOut size={16} />
                      </button>
                    )}
                    <button
                      onClick={() => edit(connection)}
                      className="clickable-icon"
                      aria-label="Edit"
                    >
                      <Edit size={16} />
                    </button>
                    <button
                      onClick={() => {
                        new ConfirmModal(
                          app,
                          buildDeleteCliConfirmOptions(connection, async () => {
                            if (isGwscli) {
                              cancelTest(connection.id)
                              await plugin.toolManager.cli.disconnectGwscli(
                                connection.id,
                              )
                            }
                            await saveConnections((connections) =>
                              connections.filter((c) => c.id !== connection.id),
                            )
                          }),
                        ).open()
                      }}
                      className="clickable-icon"
                      aria-label="Delete"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
                {result?.state === 'error' && (
                  <div className="smtcmp-server-expanded-info">
                    <div className="smtcmp-server-expanded-info-header">
                      Error
                    </div>
                    <div className="smtcmp-server-error-message">
                      {result.message}
                    </div>
                  </div>
                )}
              </div>
            )
          })
        ) : (
          <div className="smtcmp-mcp-servers-empty">
            No CLI connections found
          </div>
        )}
      </div>
    </div>
  )
}

function CliTestStatusBadge({
  result,
  preset,
  sessionConnected,
}: {
  result?: CliTestResult
  preset?: CliConnection['preset']
  sessionConnected?: boolean
}) {
  if (preset === 'gwscli') {
    const gwsStatus =
      result?.state === 'testing'
        ? {
            icon: <Loader2 size={16} className="spinner" />,
            label: 'Connecting...',
            statusClass: 'smtcmp-mcp-server-status-badge--connecting',
          }
        : result?.state === 'error'
          ? {
              icon: <X size={16} />,
              label: 'Error',
              statusClass: 'smtcmp-mcp-server-status-badge--error',
            }
          : sessionConnected
            ? {
                icon: <Check size={16} />,
                label: 'Connected (session)',
                statusClass: 'smtcmp-mcp-server-status-badge--connected',
              }
            : {
                icon: <CircleMinus size={14} />,
                label: 'Not connected',
                statusClass: 'smtcmp-mcp-server-status-badge--disconnected',
              }
    return (
      <div
        className={`smtcmp-mcp-server-status-badge ${gwsStatus.statusClass}`}
      >
        {gwsStatus.icon}
        <div className="smtcmp-mcp-server-status-badge-label">
          {gwsStatus.label}
        </div>
      </div>
    )
  }

  const statusConfig = {
    testing: {
      icon: <Loader2 size={16} className="spinner" />,
      label: 'Testing...',
      statusClass: 'smtcmp-mcp-server-status-badge--connecting',
    },
    passed: {
      icon: <Check size={16} />,
      label: 'Test passed',
      statusClass: 'smtcmp-mcp-server-status-badge--connected',
    },
    error: {
      icon: <X size={16} />,
      label: 'Error',
      statusClass: 'smtcmp-mcp-server-status-badge--error',
    },
    untested: {
      icon: <CircleMinus size={14} />,
      label: 'Not tested',
      statusClass: 'smtcmp-mcp-server-status-badge--disconnected',
    },
  }

  const { icon, label, statusClass } = statusConfig[result?.state ?? 'untested']

  return (
    <div className={`smtcmp-mcp-server-status-badge ${statusClass}`}>
      {icon}
      <div className="smtcmp-mcp-server-status-badge-label">{label}</div>
    </div>
  )
}

export const GWSCLI_DOCS_URL =
  'https://developers.google.com/workspace/guides/workspace-cli'

export const GWSCLI_SETUP_STEPS = [
  {
    label: 'Install or update Google Workspace CLI in Windows PowerShell:',
    commands: [
      {
        command:
          "iex ((New-Object Net.WebClient).DownloadString('https://dl.google.com/workspace-cli/install.ps1'))",
      },
    ],
  },
  {
    label:
      'Create a Desktop app OAuth client in Google Cloud (Personal mode quick setup with "Use this client for an AI-powered agent" enabled) and download the client JSON file.',
    commands: [],
  },
  {
    label:
      'Import or paste the OAuth client JSON below (stored in Obsidian Keychain only; delete the downloaded file afterward), click Save, then click Connect & Test to sign in for this session.',
    commands: [],
  },
] as const

export function GoogleWorkspaceSetupGuide() {
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null)
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current)
    }
  }, [])

  const copyCommand = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command)
      setCopiedCommand(command)
      new Notice('Command copied to clipboard')
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current)
      resetTimerRef.current = setTimeout(() => {
        setCopiedCommand((current) => (current === command ? null : current))
      }, 1500)
    } catch {
      new Notice('Failed to copy command')
    }
  }

  return (
    <div className="smtcmp-plan-connect-steps smtcmp-cli-setup-steps">
      <div className="smtcmp-cli-setup-header">
        <div className="smtcmp-plan-connect-steps-title">
          Setup (Session-only authentication)
        </div>
        <a href={GWSCLI_DOCS_URL} target="_blank" rel="noreferrer">
          Official guide
        </a>
      </div>
      <ol>
        {GWSCLI_SETUP_STEPS.map((step) => (
          <li key={step.label}>
            <div>{step.label}</div>
            {step.commands.map((item) => (
              <div key={item.command}>
                <div className="smtcmp-cli-setup-command">
                  <code>{item.command}</code>
                  <button
                    type="button"
                    className="clickable-icon"
                    aria-label={`Copy command: ${item.command}`}
                    onClick={() => {
                      void copyCommand(item.command)
                    }}
                  >
                    {copiedCommand === item.command ? (
                      <Check size={14} />
                    ) : (
                      <Copy size={14} />
                    )}
                  </button>
                </div>
              </div>
            ))}
          </li>
        ))}
      </ol>
      <div className="smtcmp-gwscli-note">
        Tokens stay in memory only and are cleared when disconnected or when
        Obsidian closes (without revoking your Google Cloud project grant on
        other devices). If you previously signed in via terminal, run{' '}
        <code>gwscli auth reset</code> once to remove old files in{' '}
        <code>%APPDATA%\gwscli</code>.
      </div>
    </div>
  )
}

export function CliForm({
  plugin,
  connection,
  onClose,
}: {
  plugin: SmartComposerPlugin
  connection?: CliConnection
  onClose: () => void
}) {
  const [draft, setDraft] = useState<CliConnection>(
    connection ?? {
      ...DEFAULT_OBSIDIAN_CLI,
      id: uuidv4(),
      name: '',
      command: '',
      instructions: '',
      preset: 'custom',
      batchArgumentMode: 'forwarded',
      enabled: false,
      gwscliWriteServices: [],
    },
  )
  const [args, setArgs] = useState(JSON.stringify(draft.args))
  const [rawClientJson, setRawClientJson] = useState('')
  const [jsonError, setJsonError] = useState('')
  const [replacingClient, setReplacingClient] = useState(
    !draft.gwscliOAuthClient,
  )
  const [, setAuthTick] = useState(0)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const gwscliAuth = plugin.toolManager?.cli?.gwscliAuth
  const hasKeychain = plugin.hasKeychain !== false
  const isGwscli = draft.preset === 'gwscli'
  const sessionInfo =
    isGwscli && gwscliAuth && connection
      ? gwscliAuth.getSessionInfo(connection)
      : null

  useEffect(() => {
    if (!isGwscli || !gwscliAuth) return
    return gwscliAuth.subscribe(() => setAuthTick((tick) => tick + 1))
  }, [isGwscli, gwscliAuth])

  const applyClientJson = (raw: string) => {
    setRawClientJson(raw)
    if (!raw.trim()) {
      setJsonError('')
      return
    }
    try {
      const parsedClient = parseGoogleOAuthClientJson(raw)
      setDraft((current) => ({ ...current, gwscliOAuthClient: parsedClient }))
      setJsonError('')
      setReplacingClient(false)
      setRawClientJson('')
      new Notice(
        'Google OAuth client JSON loaded. Click Save to store in Keychain.',
      )
    } catch (error) {
      setJsonError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    void file
      .text()
      .then((text) => applyClientJson(text))
      .catch(() => {
        setJsonError('Could not read the selected JSON file.')
      })
  }

  const toggleWriteService = (service: GwscliWriteService) => {
    setDraft((current) => {
      const currentServices = current.gwscliWriteServices ?? []
      const nextServices = currentServices.includes(service)
        ? currentServices.filter((s) => s !== service)
        : [...currentServices, service]
      return { ...current, gwscliWriteServices: nextServices }
    })
  }

  const save = async () => {
    let parsedArgs: unknown = []
    if (args.trim()) {
      try {
        parsedArgs = JSON.parse(args)
      } catch {
        new Notice('Fixed arguments must be a JSON array.')
        return
      }
    }

    let nextDraft = draft
    if (isGwscli && rawClientJson.trim()) {
      try {
        const parsedClient = parseGoogleOAuthClientJson(rawClientJson)
        nextDraft = { ...draft, gwscliOAuthClient: parsedClient }
        setJsonError('')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        setJsonError(message)
        new Notice(message)
        return
      }
    }

    if (isGwscli && nextDraft.gwscliOAuthClient && !hasKeychain) {
      new Notice(
        'Obsidian Keychain is unavailable. Cannot save Google OAuth client JSON.',
      )
      return
    }

    const validationResult = cliConnectionSchema.safeParse({
      ...nextDraft,
      args: parsedArgs,
    })
    if (!validationResult.success) {
      new Notice(validationResult.error.issues.map((v) => v.message).join('\n'))
      return
    }
    const parsed = validationResult.data
    try {
      if (parsed.preset !== 'custom' && parsed.args.length) {
        throw new Error(`${parsed.name} uses no fixed arguments.`)
      }
      const authConfigChanged =
        isGwscli &&
        !!connection &&
        (JSON.stringify(parsed.gwscliOAuthClient ?? null) !==
          JSON.stringify(connection.gwscliOAuthClient ?? null) ||
          !sameServices(
            parsed.gwscliWriteServices,
            connection.gwscliWriteServices,
          ))
      await plugin.setSettings((current) => ({
        ...current,
        cli: {
          ...current.cli,
          connections: connection
            ? current.cli.connections.map((c) =>
                c.id === connection.id ? parsed : c,
              )
            : [...current.cli.connections, parsed],
        },
      }))
      if (authConfigChanged) {
        await plugin.toolManager?.cli?.disconnectGwscli(parsed.id)
      }
      onClose()
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error))
    }
  }
  return (
    <>
      {isGwscli && <GoogleWorkspaceSetupGuide />}
      {isGwscli && (
        <>
          <div className="smtcmp-gwscli-oauth-card">
            <div className="smtcmp-plan-connect-steps-title">
              Google OAuth Client JSON (Obsidian Keychain)
            </div>
            {!hasKeychain && (
              <div className="smtcmp-plan-connect-error">
                Obsidian Keychain is unavailable on this device. OAuth client
                credentials cannot be saved.
              </div>
            )}
            {draft.gwscliOAuthClient && !replacingClient ? (
              <div className="smtcmp-gwscli-oauth-summary">
                <div>
                  <strong>Client ID:</strong>{' '}
                  <code>{maskClientId(draft.gwscliOAuthClient.clientId)}</code>
                </div>
                {draft.gwscliOAuthClient.projectId && (
                  <div>
                    <strong>Project:</strong>{' '}
                    <code>{draft.gwscliOAuthClient.projectId}</code>
                  </div>
                )}
                {draft.credentialsSecretId && (
                  <div>
                    <strong>Keychain ID:</strong>{' '}
                    <code>{draft.credentialsSecretId}</code>
                  </div>
                )}
                <div className="smtcmp-gwscli-oauth-actions">
                  <ObsidianButton
                    text="Replace"
                    onClick={() => {
                      setReplacingClient(true)
                      setRawClientJson('')
                      setJsonError('')
                    }}
                  />
                  <ObsidianButton
                    text="Remove"
                    warning
                    onClick={() => {
                      setDraft((current) => ({
                        ...current,
                        gwscliOAuthClient: undefined,
                        credentialsSecretId: undefined,
                      }))
                      setReplacingClient(true)
                      setRawClientJson('')
                      setJsonError('')
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className="smtcmp-gwscli-oauth-input">
                {draft.credentialsSecretId && !draft.gwscliOAuthClient && (
                  <div className="smtcmp-gwscli-note">
                    Keychain entry <code>{draft.credentialsSecretId}</code> is
                    not present on this device. Import the OAuth client JSON to
                    configure it locally.
                  </div>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="smtcmp-gwscli-file-input"
                  onChange={handleFileChange}
                />
                <div className="smtcmp-gwscli-oauth-actions">
                  <ObsidianButton
                    text="Choose JSON file"
                    disabled={!hasKeychain}
                    onClick={() => fileInputRef.current?.click()}
                  />
                  {draft.gwscliOAuthClient && (
                    <ObsidianButton
                      text="Cancel replace"
                      onClick={() => {
                        setReplacingClient(false)
                        setRawClientJson('')
                        setJsonError('')
                      }}
                    />
                  )}
                </div>
                <ObsidianSetting
                  name="Paste OAuth client JSON"
                  desc='Desktop app ("installed") JSON downloaded from Google Cloud.'
                  className="smtcmp-settings-textarea-header"
                />
                <ObsidianSetting className="smtcmp-settings-textarea">
                  <ObsidianTextArea
                    value={rawClientJson}
                    placeholder='{"installed":{"client_id":"...","client_secret":"..."}}'
                    onChange={(value) => {
                      setRawClientJson(value)
                      if (!value.trim()) {
                        setJsonError('')
                        return
                      }
                      try {
                        parseGoogleOAuthClientJson(value)
                        setJsonError('')
                      } catch (error) {
                        setJsonError(
                          error instanceof Error
                            ? error.message
                            : String(error),
                        )
                      }
                    }}
                  />
                </ObsidianSetting>
                {jsonError && (
                  <div className="smtcmp-plan-connect-error">{jsonError}</div>
                )}
              </div>
            )}
          </div>

          <ObsidianSetting
            name="Authorized Scopes"
            desc="Read-only access across all Google Workspace services is always included. Optionally allow write access for specific services:"
          />
          <div className="smtcmp-gwscli-write-services">
            {GWSCLI_WRITE_SERVICES.map((service) => (
              <label key={service} className="smtcmp-gwscli-service-checkbox">
                <input
                  type="checkbox"
                  checked={(draft.gwscliWriteServices ?? []).includes(service)}
                  onChange={() => toggleWriteService(service)}
                />
                <span>{GWSCLI_WRITE_SERVICE_LABELS[service]}</span>
              </label>
            ))}
          </div>

          {sessionInfo && (
            <ObsidianSetting
              name="Session"
              desc={`Connected for this session (${sessionInfo.grantedScopes.length} scopes granted).`}
            >
              <ObsidianButton
                text="Disconnect"
                onClick={() => {
                  if (!connection) return
                  void plugin.toolManager?.cli
                    ?.disconnectGwscli(connection.id)
                    .then(() => {
                      new Notice('Google Workspace session disconnected.')
                    })
                }}
              />
            </ObsidianSetting>
          )}
        </>
      )}
      <ObsidianSetting name="Name" required>
        <ObsidianTextInput
          value={draft.name}
          onChange={(name) => setDraft({ ...draft, name })}
        />
      </ObsidianSetting>
      <ObsidianSetting name="Executable" required>
        <ObsidianTextInput
          value={draft.command}
          onChange={(command) => setDraft({ ...draft, command })}
        />
      </ObsidianSetting>
      {draft.preset === 'custom' && (
        <>
          <ObsidianSetting name="Fixed arguments">
            <ObsidianTextInput value={args} onChange={setArgs} />
          </ObsidianSetting>
          <ObsidianSetting name="Batch file arguments">
            <ObsidianDropdown
              value={draft.batchArgumentMode}
              options={{
                direct: 'Direct',
                forwarded: 'Forwarded',
              }}
              onChange={(value) => {
                if (value === 'direct' || value === 'forwarded') {
                  setDraft({ ...draft, batchArgumentMode: value })
                }
              }}
            />
          </ObsidianSetting>
          <ObsidianSetting name="Working folder">
            <ObsidianTextInput
              value={draft.cwd}
              onChange={(cwd) => setDraft({ ...draft, cwd })}
            />
          </ObsidianSetting>
        </>
      )}
      <ObsidianSetting name="Timeout (seconds)">
        <ObsidianTextInput
          type="number"
          value={String(draft.timeoutSeconds)}
          onChange={(value) =>
            setDraft({ ...draft, timeoutSeconds: Number(value) })
          }
        />
      </ObsidianSetting>
      <ObsidianSetting
        name="Instructions for the assistant"
        className="smtcmp-settings-textarea-header"
      />
      <ObsidianSetting className="smtcmp-settings-textarea">
        <ObsidianTextArea
          value={draft.instructions}
          onChange={(instructions) => setDraft({ ...draft, instructions })}
        />
      </ObsidianSetting>
      <ObsidianSetting>
        <ObsidianButton
          text="Save"
          cta
          onClick={() => {
            void save()
          }}
        />
        <ObsidianButton text="Cancel" onClick={onClose} />
      </ObsidianSetting>
    </>
  )
}
