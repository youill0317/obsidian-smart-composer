import {
  Check,
  CircleMinus,
  CircleStop,
  Copy,
  Edit,
  Loader2,
  Play,
  Trash2,
  X,
} from 'lucide-react'
import { App, FileSystemAdapter, Notice } from 'obsidian'
import { useEffect, useRef, useState } from 'react'
import { v4 as uuidv4 } from 'uuid'

import { useSettings } from '../../../contexts/settings-context'
import type { CliResult } from '../../../core/cli/runner'
import SmartComposerPlugin from '../../../main'
import {
  CLI_PRESETS,
  CliConnection,
  DEFAULT_OBSIDIAN_CLI,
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

type ActiveCliTest = {
  controller: AbortController
  executionId: string
}

function isCliResultPayload(value: unknown): value is CliResult {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const record = value as Record<string, unknown>
  return (
    typeof record.stdout === 'string' &&
    typeof record.stderr === 'string' &&
    (record.exitCode === null || typeof record.exitCode === 'number') &&
    (record.signal === null || typeof record.signal === 'string') &&
    typeof record.truncated === 'boolean' &&
    (record.error === undefined || typeof record.error === 'string')
  )
}

export function formatCliTestError(raw: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return raw
  }
  if (!isCliResultPayload(parsed)) {
    return raw
  }

  const lines: string[] = []
  const errorMessage = parsed.error?.trim()
  if (errorMessage) {
    lines.push(errorMessage)
  }
  if (typeof parsed.exitCode === 'number' && parsed.exitCode !== 0) {
    lines.push(`Exited with code ${parsed.exitCode}.`)
  } else if (parsed.signal) {
    lines.push(`Terminated by signal ${parsed.signal}.`)
  }
  const output = parsed.stderr.trim() || parsed.stdout.trim()
  if (output) {
    lines.push(output)
  }
  if (parsed.truncated) {
    lines.push('(output truncated)')
  }
  return lines.length > 0 ? lines.join('\n') : raw
}

type CliTestResult =
  | { state: 'testing' }
  | { state: 'passed' }
  | { state: 'error'; message: string }

const testSignature = ({
  enabled: _enabled,
  name: _name,
  ...connection
}: CliConnection) => JSON.stringify(connection)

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
  const activeTestsRef = useRef(new Map<string, ActiveCliTest>())
  const disabled = plugin.toolManager.cli.disabled

  useEffect(() => {
    const activeTests = activeTestsRef.current
    return () => {
      for (const active of activeTests.values()) {
        active.controller.abort()
        if (active.executionId) {
          plugin.toolManager.cli.abortToolCall(active.executionId)
        }
      }
      activeTests.clear()
    }
  }, [plugin])

  const cancelTest = (connectionId: string) => {
    const active = activeTestsRef.current.get(connectionId)
    if (active) {
      activeTestsRef.current.delete(connectionId)
      active.controller.abort()
      if (active.executionId) {
        plugin.toolManager.cli.abortToolCall(active.executionId)
      }
    }
    setStatus((s) => {
      if (!(connectionId in s)) return s
      const { [connectionId]: _removed, ...rest } = s
      return rest
    })
  }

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
  const test = async (connection: CliConnection) => {
    const existing = activeTestsRef.current.get(connection.id)
    if (existing) {
      activeTestsRef.current.delete(connection.id)
      existing.controller.abort()
      if (existing.executionId) {
        plugin.toolManager.cli.abortToolCall(existing.executionId)
      }
    }

    const signature = testSignature(connection)
    const controller = new AbortController()
    const activeTest: ActiveCliTest = { controller, executionId: '' }
    activeTestsRef.current.set(connection.id, activeTest)

    const isActive = () =>
      activeTestsRef.current.get(connection.id) === activeTest
    const clearIfActive = () => {
      if (!isActive()) return
      setStatus((s) => {
        if (s[connection.id]?.signature !== signature) return s
        const { [connection.id]: _removed, ...rest } = s
        return rest
      })
    }
    const finish = (result: CliTestResult) => {
      if (!isActive()) return
      setStatus((s) =>
        s[connection.id]?.signature === signature
          ? { ...s, [connection.id]: { ...result, signature } }
          : s,
      )
    }
    setStatus((s) => ({
      ...s,
      [connection.id]: { state: 'testing', signature },
    }))
    try {
      const requests =
        connection.preset === 'obsidian'
          ? [['version'], ['help'], ['vault', 'info=path']]
          : connection.preset === 'gwscli'
            ? [['version']]
            : [['--help']]
      for (const args of requests) {
        if (controller.signal.aborted || !isActive()) {
          clearIfActive()
          return
        }
        const executionId = uuidv4()
        activeTest.executionId = executionId
        const request = { cliId: connection.id, args }
        const response = await plugin.toolManager.cli.execute(
          executionId,
          request,
          undefined,
          controller.signal,
          true,
        )
        if (
          controller.signal.aborted ||
          response.status === ToolCallResponseStatus.Aborted
        ) {
          clearIfActive()
          return
        }
        if (!isActive()) return
        if (response.status !== ToolCallResponseStatus.Success) {
          throw new Error(
            response.status === ToolCallResponseStatus.Error
              ? formatCliTestError(response.error)
              : response.status,
          )
        }
        const result = JSON.parse(response.data.text) as { stdout: string }
        if (connection.preset === 'obsidian' && !result.stdout.trim()) {
          throw new Error('Obsidian CLI returned no output.')
        }
        if (connection.preset === 'gwscli' && !result.stdout.trim()) {
          throw new Error('Google Workspace CLI returned no output.')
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
      if (controller.signal.aborted || !isActive()) {
        clearIfActive()
        return
      }
      finish({
        state: 'error',
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      if (isActive()) {
        activeTestsRef.current.delete(connection.id)
      }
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
                      : [...connections, { ...preset, args: [], id: uuidv4() }],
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
            return (
              <div key={connection.id} className="smtcmp-mcp-server">
                <div className="smtcmp-mcp-server-row">
                  <div className="smtcmp-mcp-server-name">
                    {connection.name}
                  </div>
                  <div className="smtcmp-mcp-server-status">
                    <CliTestStatusBadge result={result} />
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
                    {result?.state === 'testing' ? (
                      <button
                        onClick={() => cancelTest(connection.id)}
                        className="clickable-icon"
                        aria-label="Cancel test"
                      >
                        <CircleStop size={16} />
                      </button>
                    ) : (
                      <button
                        onClick={() => {
                          void test(connection)
                        }}
                        className="clickable-icon"
                        aria-label="Test"
                      >
                        <Play size={16} />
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
                            cancelTest(connection.id)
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

function CliTestStatusBadge({ result }: { result?: CliTestResult }) {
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
    label: 'Install Google Workspace CLI in PowerShell:',
    commands: [
      {
        command:
          "iex ((New-Object Net.WebClient).DownloadString('https://dl.google.com/workspace-cli/install.ps1'))",
      },
    ],
  },
  {
    label:
      'Create a Desktop OAuth client (Personal mode in Google Cloud) and register it in the same terminal:',
    commands: [{ command: 'gwscli auth setup' }],
  },
  {
    label:
      'Sign in and configure scopes (re-run anytime; newly granted scopes merge with existing ones):',
    commands: [
      {
        caption: 'Read-only across all services (recommended start):',
        command: 'gwscli auth login --bundle=readonly',
      },
      {
        caption:
          'Add write access for specific services (drive, gmail, calendar, docs, sheets, slides, tasks, chat) — or omit <service> for all:',
        command: 'gwscli auth login <service>',
      },
      {
        caption: 'Check granted scopes (revoke with gwscli auth logout):',
        command: 'gwscli auth status',
      },
    ],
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
          Setup (Windows PowerShell)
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
                {'caption' in item && item.caption && (
                  <div className="smtcmp-cli-setup-command-caption">
                    {item.caption}
                  </div>
                )}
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
        <li>
          Close this modal, click Test to verify the installation, then enable
          the preset. If you installed gwscli.exe to a custom location, restart
          Obsidian after updating PATH or set the executable path below.
        </li>
      </ol>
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
    },
  )
  const [args, setArgs] = useState(JSON.stringify(draft.args))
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
    const validationResult = cliConnectionSchema.safeParse({
      ...draft,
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
      onClose()
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error))
    }
  }
  return (
    <>
      {draft.preset === 'gwscli' && <GoogleWorkspaceSetupGuide />}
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
