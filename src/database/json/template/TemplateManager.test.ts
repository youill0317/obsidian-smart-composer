import { App } from 'obsidian'

import { TemplateChangeEvent, TemplateManager } from './TemplateManager'
import { TEMPLATE_SCHEMA_VERSION } from './types'

// Match the bundler's default import for this CommonJS module.
jest.mock('path-browserify', () => ({
  __esModule: true,
  default: jest.requireActual('path-browserify'),
}))

function createInMemoryAdapter() {
  const files = new Map<string, string>()
  return {
    files,
    exists: jest.fn(async (path: string) => files.has(path)),
    mkdir: jest.fn(async () => {}),
    write: jest.fn(async (path: string, content: string) => {
      files.set(path, content)
    }),
    read: jest.fn(async (path: string) => files.get(path) ?? ''),
    remove: jest.fn(async (path: string) => {
      files.delete(path)
    }),
    list: jest.fn(async (dir: string) => ({
      files: [...files.keys()].filter((p) => p.startsWith(`${dir}/`)),
      folders: [],
    })),
  }
}

it('refuses to write a template outside its own directory', async () => {
  const adapter = { exists: async () => true, write: jest.fn() }
  const manager = new TemplateManager({ vault: { adapter } } as unknown as App)
  await expect(
    manager.create({
      id: 'x/../../../.obsidian/plugins/smart-composer/_aa',
      name: 'Template',
      content: { nodes: [] },
      createdAt: 0,
      updatedAt: 0,
      schemaVersion: TEMPLATE_SCHEMA_VERSION,
    }),
  ).rejects.toThrow('Invalid file name')
  expect(adapter.write).not.toHaveBeenCalled()
})

it('loads legacy schemaVersion 1 templates without registerInCommandPalette', async () => {
  const adapter = createInMemoryAdapter()
  const app = { vault: { adapter } } as unknown as App
  const legacyId = '11111111-1111-1111-1111-111111111111'
  adapter.files.set(
    `.smtcmp_json_db/templates/v1_Legacy_${legacyId}.json`,
    JSON.stringify({
      id: legacyId,
      name: 'Legacy',
      content: { nodes: [] },
      createdAt: 100,
      updatedAt: 100,
      schemaVersion: 1,
    }),
  )

  const manager = new TemplateManager(app)
  const templates = await manager.listTemplates()
  expect(templates).toHaveLength(1)
  expect(templates[0].id).toBe(legacyId)
  expect(Boolean(templates[0].registerInCommandPalette)).toBe(false)
})

it('notifies listeners across TemplateManager instances on create, update, and delete', async () => {
  const adapter = createInMemoryAdapter()
  const app = { vault: { adapter } } as unknown as App
  const events: TemplateChangeEvent[] = []
  const unsubscribe = TemplateManager.addChangeListener(app, (event) => {
    events.push(event)
  })

  const writer = new TemplateManager(app)
  const created = await writer.createTemplate({
    name: 'Summarize',
    content: { nodes: [] },
    registerInCommandPalette: true,
  })
  const updated = await writer.updateTemplate(created.id, {
    name: 'Summarize Note',
    registerInCommandPalette: false,
  })
  await writer.deleteTemplate(created.id)
  unsubscribe()

  expect(events).toEqual([
    { type: 'created', template: created },
    { type: 'updated', template: updated },
    { type: 'deleted', id: created.id },
  ])
})
