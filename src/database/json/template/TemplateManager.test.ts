import { App } from 'obsidian'

import { TemplateManager } from './TemplateManager'
import { TEMPLATE_SCHEMA_VERSION } from './types'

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
