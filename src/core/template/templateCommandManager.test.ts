import { Command } from 'obsidian'

import {
  TEMPLATE_SCHEMA_VERSION,
  Template,
} from '../../database/json/template/types'

import {
  TemplateCommandHost,
  TemplateCommandManager,
  getTemplateCommandId,
  getTemplateCommandName,
} from './templateCommandManager'

function makeTemplate(
  overrides: Partial<Template> & Pick<Template, 'id' | 'name'>,
): Template {
  return {
    content: { nodes: [] },
    registerInCommandPalette: false,
    createdAt: 0,
    updatedAt: 0,
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
    ...overrides,
  }
}

function createMockHost() {
  const commands = new Map<string, Command>()
  const host: TemplateCommandHost = {
    addCommand: jest.fn((command: Command) => {
      commands.set(command.id, command)
      return command
    }),
    removeCommand: jest.fn((commandId: string) => {
      commands.delete(commandId)
    }),
  }
  return { host, commands }
}

describe('TemplateCommandManager', () => {
  it('registers only enabled templates with stable IDs on syncAll', () => {
    const { host, commands } = createMockHost()
    const onRun = jest.fn()
    const manager = new TemplateCommandManager(host, onRun)

    const enabled = makeTemplate({
      id: 'uuid-1',
      name: 'Summarize Selection',
      registerInCommandPalette: true,
    })
    const disabled = makeTemplate({
      id: 'uuid-2',
      name: 'Slash Only',
      registerInCommandPalette: false,
    })
    const legacy = makeTemplate({
      id: 'uuid-3',
      name: 'Legacy v1',
      registerInCommandPalette: undefined,
    })

    manager.syncAll([enabled, disabled, legacy])

    expect(commands.size).toBe(1)
    const cmd = commands.get(getTemplateCommandId('uuid-1'))
    expect(cmd).toBeDefined()
    expect(cmd?.name).toBe(getTemplateCommandName('Summarize Selection'))

    cmd?.callback?.()
    expect(onRun).toHaveBeenCalledWith('uuid-1')
  })

  it('updates display name while preserving command ID when a template is renamed', () => {
    const { host, commands } = createMockHost()
    const manager = new TemplateCommandManager(host, jest.fn())

    manager.syncTemplate(
      makeTemplate({
        id: 'uuid-1',
        name: 'Old Name',
        registerInCommandPalette: true,
      }),
    )
    expect(commands.get('run-template-uuid-1')?.name).toBe(
      'Run template: Old Name',
    )

    manager.syncTemplate(
      makeTemplate({
        id: 'uuid-1',
        name: 'New Name',
        registerInCommandPalette: true,
      }),
    )
    expect(host.removeCommand).toHaveBeenCalledWith('run-template-uuid-1')
    expect(commands.get('run-template-uuid-1')?.name).toBe(
      'Run template: New Name',
    )
  })

  it('removes command immediately when disabled or deleted', () => {
    const { host, commands } = createMockHost()
    const manager = new TemplateCommandManager(host, jest.fn())

    const template = makeTemplate({
      id: 'uuid-1',
      name: 'Quick Rewrite',
      registerInCommandPalette: true,
    })
    manager.syncTemplate(template)
    expect(commands.has('run-template-uuid-1')).toBe(true)

    // Disabling removes command
    manager.syncTemplate({ ...template, registerInCommandPalette: false })
    expect(commands.has('run-template-uuid-1')).toBe(false)

    // Re-enabling then deleting removes command
    manager.syncTemplate({ ...template, registerInCommandPalette: true })
    expect(commands.has('run-template-uuid-1')).toBe(true)
    manager.removeTemplate('uuid-1')
    expect(commands.has('run-template-uuid-1')).toBe(false)
  })
})
