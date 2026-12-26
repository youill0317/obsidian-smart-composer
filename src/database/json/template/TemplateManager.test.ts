import { SerializedTextNode } from 'lexical'
import { App } from 'obsidian'

import { TemplateManager } from './TemplateManager'
import { TEMPLATE_SCHEMA_VERSION, Template } from './types'

jest.mock('fuzzysort', () => ({
  __esModule: true,
  default: jest.requireActual<typeof import('fuzzysort')>('fuzzysort'),
}))

jest.mock('path-browserify', () => ({
  __esModule: true,
  default:
    jest.requireActual<typeof import('path-browserify')>('path-browserify'),
}))

function createMockAdapter(files: Record<string, Template>) {
  const fileMap = new Map<string, string>()
  for (const [fileName, template] of Object.entries(files)) {
    fileMap.set(
      `.smtcmp_json_db/templates/${fileName}`,
      JSON.stringify(template),
    )
  }

  return {
    exists: jest.fn(async (filePath: string) => {
      if (filePath === '.smtcmp_json_db/templates') return true
      return fileMap.has(filePath)
    }),
    mkdir: jest.fn(async () => {}),
    list: jest.fn(async () => ({
      files: Array.from(fileMap.keys()),
      folders: [],
    })),
    read: jest.fn(async (filePath: string) => {
      const content = fileMap.get(filePath)
      if (content === undefined) {
        throw new Error(`File not found: ${filePath}`)
      }
      return content
    }),
    write: jest.fn(async () => {}),
    remove: jest.fn(async () => {}),
  }
}

function makeTemplate(id: string, name: string): Template {
  const textNode: SerializedTextNode = {
    detail: 0,
    format: 0,
    mode: 'normal',
    style: '',
    text: `Body for ${name}`,
    type: 'text',
    version: 1,
  }
  return {
    id,
    name,
    content: {
      nodes: [textNode],
    },
    createdAt: 0,
    updatedAt: 0,
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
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

it('parses template filenames with a precompiled RegExp without recompiling per call', async () => {
  const files: Record<string, Template> = {
    'v1_Meeting%20Notes_11111111-1111-1111-1111-111111111111.json':
      makeTemplate('11111111-1111-1111-1111-111111111111', 'Meeting Notes'),
    'v1_Daily%20Standup_22222222-2222-2222-2222-222222222222.json':
      makeTemplate('22222222-2222-2222-2222-222222222222', 'Daily Standup'),
  }
  const adapter = createMockAdapter(files)
  adapter.list.mockResolvedValue({
    files: [
      '.smtcmp_json_db/templates/v1_Meeting%20Notes_11111111-1111-1111-1111-111111111111.json',
      '.smtcmp_json_db/templates/v1_Daily%20Standup_22222222-2222-2222-2222-222222222222.json',
      '.smtcmp_json_db/templates/invalid-name.json',
      '.smtcmp_json_db/templates/readme.txt',
    ],
    folders: [],
  })

  const manager = new TemplateManager({ vault: { adapter } } as unknown as App)
  await Promise.resolve()

  const regExpSpy = jest.spyOn(globalThis, 'RegExp')
  try {
    const metadata = await manager.listMetadata()

    expect(regExpSpy).not.toHaveBeenCalled()
    expect(metadata).toEqual([
      {
        id: '11111111-1111-1111-1111-111111111111',
        name: 'Meeting Notes',
        schemaVersion: TEMPLATE_SCHEMA_VERSION,
        fileName:
          'v1_Meeting%20Notes_11111111-1111-1111-1111-111111111111.json',
      },
      {
        id: '22222222-2222-2222-2222-222222222222',
        name: 'Daily Standup',
        schemaVersion: TEMPLATE_SCHEMA_VERSION,
        fileName:
          'v1_Daily%20Standup_22222222-2222-2222-2222-222222222222.json',
      },
    ])
  } finally {
    regExpSpy.mockRestore()
  }
})

it('filters template metadata in memory with fuzzy matching, ordering, and limit of 20', async () => {
  const adapter = createMockAdapter({})
  const manager = new TemplateManager({ vault: { adapter } } as unknown as App)
  await Promise.resolve()
  jest.clearAllMocks()

  const metadata = Array.from({ length: 30 }, (_, index) => ({
    id: `00000000-0000-0000-0000-${String(index).padStart(12, '0')}`,
    name: index === 5 ? 'Meeting Summary' : `Template ${index}`,
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
    fileName: `v1_Template_${index}.json`,
  }))

  const allResults = manager.filterMetadata('', metadata)
  expect(allResults).toHaveLength(20)

  const filtered = manager.filterMetadata('meet', metadata)
  expect(filtered.map((item) => item.name)).toEqual(['Meeting Summary'])

  expect(adapter.list).not.toHaveBeenCalled()
  expect(adapter.exists).not.toHaveBeenCalled()
  expect(adapter.read).not.toHaveBeenCalled()
})

it('keeps searchTemplates compatible by reusing filterMetadata and reading matched files', async () => {
  const meetingFile =
    'v1_Meeting%20Notes_11111111-1111-1111-1111-111111111111.json'
  const standupFile =
    'v1_Daily%20Standup_22222222-2222-2222-2222-222222222222.json'
  const adapter = createMockAdapter({
    [meetingFile]: makeTemplate(
      '11111111-1111-1111-1111-111111111111',
      'Meeting Notes',
    ),
    [standupFile]: makeTemplate(
      '22222222-2222-2222-2222-222222222222',
      'Daily Standup',
    ),
  })
  const manager = new TemplateManager({ vault: { adapter } } as unknown as App)
  await Promise.resolve()
  jest.clearAllMocks()

  const filterSpy = jest.spyOn(manager, 'filterMetadata')
  const templates = await manager.searchTemplates('meet')

  expect(filterSpy).toHaveBeenCalledTimes(1)
  expect(templates.map((template) => template.name)).toEqual(['Meeting Notes'])
  expect(adapter.list).toHaveBeenCalledTimes(1)
  expect(adapter.read).toHaveBeenCalledTimes(1)
  expect(adapter.read).toHaveBeenCalledWith(
    `.smtcmp_json_db/templates/${meetingFile}`,
  )
})
