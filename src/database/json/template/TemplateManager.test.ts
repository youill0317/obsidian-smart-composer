import { $generateNodesFromSerializedNodes } from '@lexical/clipboard'
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $insertNodes,
  $parseSerializedNode,
  createEditor,
} from 'lexical'
import { App } from 'obsidian'

import { editorStateToPlainText } from '../../../components/chat-view/chat-input/utils/editor-state-to-plain-text'
import { userMessageToPlainText } from '../../../components/chat-view/user-message-content'
import {
  DEFAULT_TEMPLATES_SEEDED_MARKER,
  ROOT_DIR,
  TEMPLATE_DIR,
} from '../constants'

import {
  LLM_WIKI_TEMPLATE_CONTENT,
  LLM_WIKI_TEMPLATE_ID,
  LLM_WIKI_TEMPLATE_NAME,
  createDefaultTemplateNodes,
} from './defaultTemplates'
import { TemplateManager } from './TemplateManager'
import { TEMPLATE_SCHEMA_VERSION } from './types'

jest.mock('fuzzysort', () => ({
  __esModule: true,
  default: jest.requireActual<typeof import('fuzzysort')>('fuzzysort'),
}))

type MockVault = {
  app: App
  files: Map<string, string>
  dirs: Set<string>
}

function createMockVault(textFiles: Record<string, string> = {}): MockVault {
  const files = new Map<string, string>(Object.entries(textFiles))
  const dirs = new Set<string>()

  for (const filePath of files.keys()) {
    const parts = filePath.split('/')
    for (let i = 1; i < parts.length; i++) {
      dirs.add(parts.slice(0, i).join('/'))
    }
  }

  const adapter = {
    exists: jest.fn(async (p: string) => dirs.has(p) || files.has(p)),
    mkdir: jest.fn(async (p: string) => {
      dirs.add(p)
    }),
    write: jest.fn(async (p: string, content: string) => {
      const parent = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
      if (parent && !dirs.has(parent)) {
        throw new Error(`Parent directory does not exist: ${parent}`)
      }
      files.set(p, content)
    }),
    read: jest.fn(async (p: string) => {
      const content = files.get(p)
      if (content === undefined) {
        throw new Error(`File not found: ${p}`)
      }
      return content
    }),
    list: jest.fn(async (dir: string) => ({
      files: [...files.keys()].filter((p) => p.startsWith(`${dir}/`)),
      folders: [],
    })),
    remove: jest.fn(async (p: string) => {
      files.delete(p)
    }),
  }

  return {
    app: { vault: { adapter } } as unknown as App,
    files,
    dirs,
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

describe('TemplateManager default templates', () => {
  const markerPath = `${ROOT_DIR}/${DEFAULT_TEMPLATES_SEEDED_MARKER}`
  const templatesDir = `${ROOT_DIR}/${TEMPLATE_DIR}`

  it('seeds LLM Wiki on a fresh vault and exposes it through list and search', async () => {
    const vault = createMockVault()
    const manager = new TemplateManager(vault.app)

    const seeded = await manager.seedDefaultTemplates()
    expect(seeded).toHaveLength(1)
    expect(seeded[0].id).toBe(LLM_WIKI_TEMPLATE_ID)
    expect(seeded[0].name).toBe(LLM_WIKI_TEMPLATE_NAME)

    expect(vault.files.has(markerPath)).toBe(true)
    const marker = JSON.parse(vault.files.get(markerPath) ?? '{}') as {
      seededIds?: string[]
    }
    expect(marker.seededIds).toEqual([LLM_WIKI_TEMPLATE_ID])

    const list = await manager.listTemplates()
    expect(list.map((t) => ({ id: t.id, name: t.name }))).toEqual([
      { id: LLM_WIKI_TEMPLATE_ID, name: LLM_WIKI_TEMPLATE_NAME },
    ])

    const searchByWiki = await manager.searchTemplates('wiki')
    expect(searchByWiki.map((t) => t.name)).toEqual([LLM_WIKI_TEMPLATE_NAME])

    const searchAll = await manager.searchTemplates('')
    expect(searchAll.map((t) => t.name)).toEqual([LLM_WIKI_TEMPLATE_NAME])
  })

  it('is idempotent across repeated and concurrent seedDefaultTemplates calls', async () => {
    const vault = createMockVault()
    const manager1 = new TemplateManager(vault.app)
    const manager2 = new TemplateManager(vault.app)

    const [first, second] = await Promise.all([
      manager1.seedDefaultTemplates(),
      manager2.seedDefaultTemplates(),
    ])
    expect(first.length + second.length).toBe(1)

    const third = await manager1.seedDefaultTemplates()
    expect(third).toEqual([])

    const templateFiles = [...vault.files.keys()].filter((p) =>
      p.startsWith(`${templatesDir}/`),
    )
    expect(templateFiles).toHaveLength(1)
  })

  it('preserves user edits and renames across subsequent seed calls', async () => {
    const vault = createMockVault()
    const manager = new TemplateManager(vault.app)
    await manager.seedDefaultTemplates()

    const customNodes = createDefaultTemplateNodes('Customized wiki prompt')
    await manager.updateTemplate(LLM_WIKI_TEMPLATE_ID, {
      name: 'My Wiki Guide',
      content: { nodes: customNodes },
    })

    const reseeded = await manager.seedDefaultTemplates()
    expect(reseeded).toEqual([])

    const templates = await manager.listTemplates()
    expect(templates).toHaveLength(1)
    expect(templates[0].id).toBe(LLM_WIKI_TEMPLATE_ID)
    expect(templates[0].name).toBe('My Wiki Guide')

    const saved = await manager.findById(LLM_WIKI_TEMPLATE_ID)
    expect(
      editorStateToPlainText({
        root: {
          children: saved?.content.nodes ?? [],
          direction: 'ltr',
          format: '',
          indent: 0,
          type: 'root',
          version: 1,
        },
      }),
    ).toBe('Customized wiki prompt')
  })

  it('does not recreate a deleted default template when seeding again', async () => {
    const vault = createMockVault()
    const manager = new TemplateManager(vault.app)
    await manager.seedDefaultTemplates()

    const deleted = await manager.deleteTemplate(LLM_WIKI_TEMPLATE_ID)
    expect(deleted).toBe(true)

    const reseeded = await manager.seedDefaultTemplates()
    expect(reseeded).toEqual([])
    expect(await manager.listTemplates()).toEqual([])
  })

  it('does not overwrite an existing user template with the same name and marks the default id seeded', async () => {
    const existingId = '11111111-1111-1111-1111-111111111111'
    const existingPath = `${templatesDir}/v1_${encodeURIComponent(LLM_WIKI_TEMPLATE_NAME)}_${existingId}.json`
    const existingTemplate = {
      id: existingId,
      name: LLM_WIKI_TEMPLATE_NAME,
      content: { nodes: createDefaultTemplateNodes('User existing template') },
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      schemaVersion: TEMPLATE_SCHEMA_VERSION,
    }
    const vault = createMockVault({
      [existingPath]: JSON.stringify(existingTemplate, null, 2),
    })
    const manager = new TemplateManager(vault.app)

    const seeded = await manager.seedDefaultTemplates()
    expect(seeded).toEqual([])

    const templateFiles = [...vault.files.keys()].filter((p) =>
      p.startsWith(`${templatesDir}/`),
    )
    expect(templateFiles).toEqual([existingPath])
    expect(JSON.parse(vault.files.get(existingPath) ?? '{}')).toEqual(
      existingTemplate,
    )

    const marker = JSON.parse(vault.files.get(markerPath) ?? '{}') as {
      seededIds?: string[]
    }
    expect(marker.seededIds).toEqual([LLM_WIKI_TEMPLATE_ID])
  })

  it('restores a deleted default template and refuses to overwrite existing id or name', async () => {
    const vault = createMockVault()
    const manager = new TemplateManager(vault.app)
    await manager.seedDefaultTemplates()

    // Already exists by id
    expect(
      await manager.restoreDefaultTemplate(LLM_WIKI_TEMPLATE_ID),
    ).toBeNull()
    // Unknown id
    expect(await manager.restoreDefaultTemplate('nonexistent-id')).toBeNull()

    await manager.deleteTemplate(LLM_WIKI_TEMPLATE_ID)
    expect(await manager.listTemplates()).toEqual([])

    const restored = await manager.restoreDefaultTemplate(LLM_WIKI_TEMPLATE_ID)
    expect(restored).not.toBeNull()
    expect(restored?.id).toBe(LLM_WIKI_TEMPLATE_ID)
    expect(restored?.name).toBe(LLM_WIKI_TEMPLATE_NAME)
    expect(await manager.listTemplates()).toHaveLength(1)

    // Delete again and create a user template with the same name
    await manager.deleteTemplate(LLM_WIKI_TEMPLATE_ID)
    await manager.createTemplate({
      name: LLM_WIKI_TEMPLATE_NAME,
      content: { nodes: createDefaultTemplateNodes('User replacement') },
    })

    expect(
      await manager.restoreDefaultTemplate(LLM_WIKI_TEMPLATE_ID),
    ).toBeNull()
    const userTemplate = await manager.findByName(LLM_WIKI_TEMPLATE_NAME)
    expect(userTemplate?.id).not.toBe(LLM_WIKI_TEMPLATE_ID)
  })

  it('round-trips LLM_WIKI_TEMPLATE_CONTENT losslessly through TemplatePlugin and TemplateFormModal Lexical paths', () => {
    const nodes = createDefaultTemplateNodes(LLM_WIKI_TEMPLATE_CONTENT)

    // 1. TemplatePlugin insertion path: $parseSerializedNode + parent.splice + lastNode.selectEnd()
    const pluginEditor = createEditor({
      namespace: 'template-plugin-roundtrip',
      onError: (error) => {
        throw error
      },
    })
    pluginEditor.update(
      () => {
        const root = $getRoot()
        root.clear()
        const paragraph = $createParagraphNode()
        const triggerNode = $createTextNode('/wiki')
        paragraph.append(triggerNode)
        root.append(paragraph)

        const parsedNodes = nodes.map((node) => $parseSerializedNode(node))
        const parent = triggerNode.getParentOrThrow()
        parent.splice(triggerNode.getIndexWithinParent(), 1, parsedNodes)
        const lastNode = parsedNodes[parsedNodes.length - 1]
        lastNode.selectEnd()
      },
      { discrete: true },
    )
    const pluginState = pluginEditor.getEditorState().toJSON()
    expect(editorStateToPlainText(pluginState)).toBe(LLM_WIKI_TEMPLATE_CONTENT)
    expect(userMessageToPlainText(pluginState)).toBe(LLM_WIKI_TEMPLATE_CONTENT)

    // 2. TemplateFormModal load path: $generateNodesFromSerializedNodes + $insertNodes
    const modalEditor = createEditor({
      namespace: 'template-modal-roundtrip',
      onError: (error) => {
        throw error
      },
    })
    modalEditor.update(
      () => {
        const root = $getRoot()
        root.clear()
        const parsedNodes = $generateNodesFromSerializedNodes(nodes)
        $insertNodes(parsedNodes)
      },
      { discrete: true },
    )
    const modalState = modalEditor.getEditorState().toJSON()
    expect(editorStateToPlainText(modalState)).toBe(LLM_WIKI_TEMPLATE_CONTENT)
  })

  it('preserves key sections and directives in LLM_WIKI_TEMPLATE_CONTENT', () => {
    const expectedSnippets = [
      '## 0. 범위와 설정',
      '## 1. 모드 판별',
      '## 2. 공통 시작 절차',
      '## 3. 구조와 규약',
      '## 4. INGEST',
      '## 5. QUERY',
      '## 6. LINT',
      '## 7. 공통 종료 절차',
      '| 요청에 포함된 말 | 모드 |',
      '| # | 항목 | 기준 |',
      '```yaml',
      '_ingest/',
      'app.fileManager.renameFile',
      '## 상충하는 주장',
      '## 다른 주제와의 연결',
      '.smtcmp_*',
      '_ingest/assets/',
      '<원래 이름>_p*-img-*',
      'Obsidian CLI `move`',
      'syntheses/',
      '4장 2번 규칙대로',
      '1. **영향 범위 먼저 (수정 금지 단계)**',
      '2. **소스 저장 (승인 후)**',
    ]

    for (const snippet of expectedSnippets) {
      expect(LLM_WIKI_TEMPLATE_CONTENT).toContain(snippet)
    }
    expect(LLM_WIKI_TEMPLATE_CONTENT).not.toContain('옛 형식')
  })
})
