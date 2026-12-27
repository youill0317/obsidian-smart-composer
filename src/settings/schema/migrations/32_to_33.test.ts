import { parseSmartComposerSettings } from '../settings'

import { migrateFrom32To33 } from './32_to_33'

import { SETTINGS_SCHEMA_VERSION } from './index'

describe('migrateFrom32To33', () => {
  const obsidianConnection = {
    id: 'obsidian',
    name: 'Obsidian',
    preset: 'obsidian',
    command: 'Obsidian.com',
    args: [],
    batchArgumentMode: 'direct',
    cwd: '',
    instructions: 'Obsidian instructions',
    enabled: true,
    timeoutSeconds: 60,
  }

  it('appends the disabled Google Workspace preset while preserving existing connections', () => {
    const result = migrateFrom32To33({
      version: 32,
      cli: {
        connections: [obsidianConnection],
      },
    })

    expect(result.version).toBe(33)
    const connections = (
      result.cli as { connections: Record<string, unknown>[] }
    ).connections
    expect(connections).toHaveLength(2)
    expect(connections[0]).toEqual(obsidianConnection)
    expect(connections[1]).toMatchObject({
      id: 'gwscli',
      name: 'Google Workspace',
      preset: 'gwscli',
      command: 'gwscli.exe',
      args: [],
      batchArgumentMode: 'direct',
      cwd: '',
      enabled: false,
      timeoutSeconds: 60,
    })
  })

  it('does not duplicate or overwrite an existing gwscli preset connection', () => {
    const existingGwscli = {
      id: 'custom-workspace-id',
      name: 'My Workspace',
      preset: 'gwscli',
      command: 'C:\\Tools\\gwscli.exe',
      args: [],
      batchArgumentMode: 'direct',
      cwd: '',
      instructions: 'Custom instructions',
      enabled: true,
      timeoutSeconds: 120,
    }

    const result = migrateFrom32To33({
      version: 32,
      cli: {
        connections: [obsidianConnection, existingGwscli],
      },
    })

    expect(result.version).toBe(33)
    expect(
      (result.cli as { connections: Record<string, unknown>[] }).connections,
    ).toEqual([obsidianConnection, existingGwscli])
  })

  it('avoids id collision when a custom connection already uses gwscli', () => {
    const customConnection = {
      id: 'gwscli',
      name: 'Custom Tool',
      preset: 'custom',
      command: 'mytool.exe',
      args: [],
      batchArgumentMode: 'forwarded',
      cwd: '',
      instructions: '',
      enabled: true,
      timeoutSeconds: 30,
    }

    const result = migrateFrom32To33({
      version: 32,
      cli: {
        connections: [customConnection],
      },
    })

    expect(result.version).toBe(33)
    const connections = (
      result.cli as { connections: Record<string, unknown>[] }
    ).connections
    expect(connections).toHaveLength(2)
    expect(connections[0]).toEqual(customConnection)
    expect(connections[1]).toMatchObject({
      id: 'gwscli-2',
      preset: 'gwscli',
      enabled: false,
    })
  })

  it('leaves cli untouched when cli or connections is missing so defaults apply', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    try {
      expect(migrateFrom32To33({ version: 32 })).toEqual({ version: 33 })
      expect(migrateFrom32To33({ version: 32, cli: {} })).toEqual({
        version: 33,
        cli: {},
      })

      const parsed = parseSmartComposerSettings({ version: 32 })
      expect(parsed.version).toBe(SETTINGS_SCHEMA_VERSION)
      expect(parsed.cli.connections.map((c) => c.preset)).toEqual([
        'obsidian',
        'gwscli',
      ])
    } finally {
      log.mockRestore()
    }
  })

  it('upgrades a v32 payload with only obsidian to v33 with both presets', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const parsed = parseSmartComposerSettings({
        version: 32,
        cli: {
          connections: [obsidianConnection],
        },
      })

      expect(parsed.version).toBe(SETTINGS_SCHEMA_VERSION)
      expect(parsed.cli.connections).toHaveLength(2)
      expect(parsed.cli.connections[0]).toMatchObject({
        id: 'obsidian',
        preset: 'obsidian',
        enabled: true,
      })
      expect(parsed.cli.connections[1]).toMatchObject({
        id: 'gwscli',
        preset: 'gwscli',
        command: 'gwscli.exe',
        enabled: false,
      })
    } finally {
      log.mockRestore()
    }
  })
})
