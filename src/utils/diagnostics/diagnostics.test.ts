import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'

import {
  DiagnosticsBuffer,
  buildDiagnosticsReport,
  collectKnownSecrets,
  redactText,
} from './diagnostics'

describe('DiagnosticsBuffer', () => {
  it('caps recorded entries at 50 and keeps the most recent errors', () => {
    const buffer = new DiagnosticsBuffer(50)
    for (let i = 1; i <= 60; i++) {
      buffer.recordError({
        source: 'chat',
        category: 'network_or_server',
        providerType: 'openai',
        modelId: 'gpt-4o',
        message: `Error #${i}`,
      })
    }

    const entries = buffer.getEntries()
    expect(entries).toHaveLength(50)
    expect(entries[0].message).toBe('Error #11')
    expect(entries[49].message).toBe('Error #60')
  })

  it('redacts secrets and file paths when recording errors', () => {
    const buffer = new DiagnosticsBuffer(10)
    const entry = buffer.recordError(
      {
        source: 'vector',
        category: 'auth',
        providerType: 'openai',
        modelId: 'text-embedding-3-small',
        message:
          'Failed reading /Users/alice/Vault/SecretNote.md with Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret',
      },
      ['my-configured-secret-key'],
    )

    expect(entry.message).not.toContain('/Users/alice')
    expect(entry.message).not.toContain('SecretNote.md')
    expect(entry.message).not.toContain('eyJhbGciOiJIUzI1NiJ9.secret')
    expect(entry.message).toContain('[REDACTED_PATH]')
    expect(entry.message).toContain('[REDACTED]')
  })
})

describe('redactText and buildDiagnosticsReport', () => {
  it('redacts API keys, bearer tokens, custom headers, MCP env values, and OS paths', () => {
    const input = [
      'key=sk-proj-abc1234567890XYZ',
      'Authorization: Bearer live_token_987654321',
      'x-api-key: custom-header-secret-value',
      'unix=/home/bob/notes/private.md',
      'win=C:\\Users\\bob\\Documents\\Vault\\diary.md',
      'mcpEnv=super_secret_mcp_token_value',
    ].join('\n')

    const redacted = redactText(input, ['super_secret_mcp_token_value'])

    expect(redacted).not.toContain('sk-proj-abc1234567890XYZ')
    expect(redacted).not.toContain('live_token_987654321')
    expect(redacted).not.toContain('custom-header-secret-value')
    expect(redacted).not.toContain('/home/bob/notes/private.md')
    expect(redacted).not.toContain('C:\\Users\\bob\\Documents\\Vault\\diary.md')
    expect(redacted).not.toContain('super_secret_mcp_token_value')
    expect(redacted).toContain('[REDACTED]')
    expect(redacted).toContain('[REDACTED_PATH]')
  })

  it('produces a formatted report with versions, active models, and recent errors with zero leaked secrets or note content', () => {
    const baseSettings = smartComposerSettingsSchema.parse({})
    const settings = {
      ...baseSettings,
      systemPrompt: 'PRIVATE_SYSTEM_PROMPT_CONTENT_DO_NOT_LEAK',
      providers: baseSettings.providers.map((provider, index) =>
        index === 0
          ? {
              ...provider,
              apiKey: 'provider-secret-api-key-99999',
              baseUrl: 'https://internal.proxy.example/v1',
            }
          : provider,
      ),
      mcp: {
        servers: [
          {
            id: 'github-mcp',
            enabled: true,
            parameters: {
              command: '/Users/alice/.local/bin/mcp-server',
              args: ['--token', 'arg-token-hidden'],
              env: {
                GITHUB_TOKEN: 'mcp-env-secret-token-12345',
              },
            },
            toolOptions: {},
          },
        ],
      },
    }

    const secrets = collectKnownSecrets(settings)
    expect(secrets).toContain('provider-secret-api-key-99999')
    expect(secrets).toContain('mcp-env-secret-token-12345')

    const report = buildDiagnosticsReport({
      pluginVersion: '1.3.2',
      obsidianVersion: '1.11.4',
      settings,
      generatedAt: '2026-12-24T12:00:00.000Z',
      recentErrors: [
        {
          timestamp: '2026-12-24T11:59:00.000Z',
          source: 'chat',
          category: 'cors',
          providerType: 'openai-compatible',
          modelId: 'custom-model',
          message:
            'Blocked by CORS using provider-secret-api-key-99999 and mcp-env-secret-token-12345 at /Users/alice/vault/note.md',
        },
      ],
    })

    expect(report).toContain('Plugin version: 1.3.2')
    expect(report).toContain('Obsidian version: 1.11.4')
    expect(report).toContain(`Chat model: ${settings.chatModelId}`)
    expect(report).toContain(`Apply model: ${settings.applyModelId}`)
    expect(report).toContain('[chat] [cors]')
    expect(report).not.toContain('provider-secret-api-key-99999')
    expect(report).not.toContain('mcp-env-secret-token-12345')
    expect(report).not.toContain('PRIVATE_SYSTEM_PROMPT_CONTENT_DO_NOT_LEAK')
    expect(report).not.toContain('/Users/alice')
    expect(report).not.toContain('arg-token-hidden')
  })

  it('redacts remote MCP header secrets and reports transport type and header count', () => {
    const baseSettings = smartComposerSettingsSchema.parse({})
    const settings = {
      ...baseSettings,
      mcp: {
        servers: [
          {
            id: 'local-stdio',
            enabled: true,
            parameters: {
              command: 'npx',
              env: {
                LOCAL_TOKEN: 'local-env-secret-999',
              },
            },
            toolOptions: {},
          },
          {
            id: 'zapier-http',
            enabled: true,
            parameters: {
              transport: 'streamable-http' as const,
              url: 'https://mcp.zapier.com/api/mcp/s/private-path',
              headers: {
                Authorization: 'Bearer zapier-super-secret-token-42',
                'X-Workspace-Key': 'workspace-secret-key-9876',
              },
            },
            toolOptions: {},
          },
          {
            id: 'legacy-sse',
            enabled: false,
            parameters: {
              transport: 'sse' as const,
              url: 'https://nas.example.com/sse',
            },
            toolOptions: {},
          },
        ],
      },
    }

    const secrets = collectKnownSecrets(settings)
    expect(secrets).toContain('local-env-secret-999')
    expect(secrets).toContain('Bearer zapier-super-secret-token-42')
    expect(secrets).toContain('workspace-secret-key-9876')

    const report = buildDiagnosticsReport({
      pluginVersion: '1.3.51',
      obsidianVersion: '1.11.4',
      settings,
      generatedAt: '2026-12-25T12:00:00.000Z',
      recentErrors: [
        {
          timestamp: '2026-12-25T11:59:00.000Z',
          source: 'chat',
          category: 'auth',
          message:
            'MCP request failed with workspace-secret-key-9876 and Bearer zapier-super-secret-token-42',
        },
      ],
    })

    expect(report).toContain(
      '- local-stdio (enabled: yes, transport: stdio, envVars: 1)',
    )
    expect(report).toContain(
      '- zapier-http (enabled: yes, transport: streamable-http, headers: 2)',
    )
    expect(report).toContain(
      '- legacy-sse (enabled: no, transport: sse, headers: 0)',
    )
    expect(report).not.toContain('zapier-super-secret-token-42')
    expect(report).not.toContain('workspace-secret-key-9876')
    expect(report).not.toContain(
      'https://mcp.zapier.com/api/mcp/s/private-path',
    )
    expect(report).not.toContain('https://nas.example.com/sse')
  })
})
