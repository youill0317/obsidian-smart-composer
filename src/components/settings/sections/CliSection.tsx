import {
  Check,
  CircleMinus,
  Edit,
  Loader2,
  Play,
  Trash2,
  X,
} from 'lucide-react'
import { App, FileSystemAdapter, Notice } from 'obsidian'
import { useEffect, useState } from 'react'
import { v4 as uuidv4 } from 'uuid'

import { useSettings } from '../../../contexts/settings-context'
import { InstallAction, managedGwscli } from '../../../core/cli/gwscli-install'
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
import {
  ConfirmModal,
  ConfirmModalOptions,
  confirmAsync,
} from '../../modals/ConfirmModal'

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
  const disabled = plugin.toolManager.cli.disabled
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
    const signature = testSignature(connection)
    const finish = (result: CliTestResult) =>
      setStatus((s) =>
        s[connection.id]?.signature === signature
          ? { ...s, [connection.id]: { ...result, signature } }
          : s,
      )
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
                    <button
                      onClick={() => {
                        if (result?.state !== 'testing') void test(connection)
                      }}
                      className="clickable-icon"
                      aria-label="Test"
                    >
                      <Play size={16} />
                    </button>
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
                {connection.preset === 'gwscli' && (
                  <WorkspaceInstall
                    app={app}
                    plugin={plugin}
                    external={connection.command.toLowerCase() !== 'gwscli.exe'}
                    onChange={() =>
                      setStatus((current) => {
                        return Object.fromEntries(
                          Object.entries(current).filter(
                            ([id]) => id !== connection.id,
                          ),
                        )
                      })
                    }
                  />
                )}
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

function CliForm({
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

function WorkspaceInstall({
  app,
  plugin,
  external,
  onChange,
}: {
  app: App
  plugin: SmartComposerPlugin
  external: boolean
  onChange: () => void
}) {
  const [version, setVersion] = useState<string | null>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    void managedGwscli(app).then(
      (value) => {
        if (live) setVersion(value?.version ?? null)
      },
      () => {
        if (live)
          setError(
            'Cannot verify the managed CLI. Check local storage or use an external path.',
          )
      },
    )
    return () => {
      live = false
    }
  }, [app])
  const change = async (action: InstallAction) => {
    if (busy) return
    setBusy(true)
    try {
      if (
        action === 'uninstall' &&
        !(await confirmAsync(app, {
          title: 'Uninstall managed Google Workspace CLI?',
          message:
            'Remove only the Smart Composer copy of gwscli.exe for this vault on this PC. External installations and Google credentials are untouched. The default command will use PATH again.',
          ctaText: 'Uninstall',
        }))
      )
        return
      setError('')
      await plugin.toolManager.cli.changeWorkspaceCli(action)
      setVersion((await managedGwscli(app))?.version ?? null)
      onChange()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Managed CLI operation failed.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="smtcmp-settings-desc-container">
      <div className="smtcmp-settings-desc" role="status">
        {busy
          ? 'Working…'
          : version
            ? 'Managed ' + version
            : version === null
              ? 'No managed copy'
              : error
                ? 'Unavailable'
                : 'Checking managed CLI…'}
        {external ? ' · External path selected' : ''}
        {' · '}
        <a
          href="https://developers.google.com/workspace/guides/workspace-cli"
          target="_blank"
          rel="noreferrer"
        >
          Manual install
        </a>
        {error && <div>{error}</div>}
      </div>
      <div className="smtcmp-settings-actions">
        {version === null && !external && (
          <ObsidianButton
            text="Install"
            disabled={busy}
            onClick={() => void change('install')}
          />
        )}
        {version && (
          <>
            <ObsidianButton
              text="Update"
              disabled={busy}
              onClick={() => void change('update')}
            />
            <ObsidianButton
              text="Uninstall"
              disabled={busy}
              onClick={() => void change('uninstall')}
            />
          </>
        )}
      </div>
    </div>
  )
}
