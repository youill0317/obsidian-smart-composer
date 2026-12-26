import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import {
  $createParagraphNode,
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  LexicalEditor,
  SerializedTextNode,
  TextNode,
  createEditor,
} from 'lexical'
import { App } from 'obsidian'
import { act } from 'react'
import { Root, createRoot } from 'react-dom/client'

import { TemplateManager } from '../../../../../database/json/template/TemplateManager'
import {
  TEMPLATE_SCHEMA_VERSION,
  Template,
} from '../../../../../database/json/template/types'
import { useTemplateManager } from '../../../../../hooks/useJsonManagers'

import TemplatePlugin, { TemplateTypeaheadOption } from './TemplatePlugin'

jest.mock('fuzzysort', () => ({
  __esModule: true,
  default: jest.requireActual<typeof import('fuzzysort')>('fuzzysort'),
}))

jest.mock('path-browserify', () => ({
  __esModule: true,
  default:
    jest.requireActual<typeof import('path-browserify')>('path-browserify'),
}))

jest.mock('@lexical/react/LexicalComposerContext', () => ({
  useLexicalComposerContext: jest.fn(),
}))

jest.mock('../../../../../hooks/useJsonManagers', () => ({
  useTemplateManager: jest.fn(),
}))

type CapturedTypeaheadProps = {
  onQueryChange: (query: string | null) => void
  onSelectOption: (
    option: TemplateTypeaheadOption,
    nodeToRemove: TextNode | null,
    closeMenu: () => void,
    matchingString: string,
  ) => void
  options: TemplateTypeaheadOption[]
}

let capturedProps: CapturedTypeaheadProps | null = null

function getCapturedProps(): CapturedTypeaheadProps {
  if (!capturedProps) {
    throw new Error('LexicalTypeaheadMenuPlugin props were not captured')
  }
  return capturedProps
}

function getOptionByName(
  byName: Map<string, TemplateTypeaheadOption>,
  name: string,
): TemplateTypeaheadOption {
  const option = byName.get(name)
  if (!option) {
    throw new Error(`Expected option "${name}" to exist`)
  }
  return option
}

jest.mock('../typeahead-menu/LexicalTypeaheadMenuPlugin', () => ({
  LexicalTypeaheadMenuPlugin: (props: CapturedTypeaheadProps) => {
    capturedProps = props
    return null
  },
  useBasicTypeaheadTriggerMatch: () => () => null,
}))

const mockUseLexicalComposerContext = useLexicalComposerContext as jest.Mock
const mockUseTemplateManager = useTemplateManager as jest.Mock

class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null
  style: Record<string, string> = {}

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  appendChild(child: NodeShim) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: NodeShim, before: NodeShim | null) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    const idx = before ? this.childNodes.indexOf(before) : -1
    if (idx === -1) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }

  removeChild(child: NodeShim) {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  addEventListener() {}
  removeEventListener() {}
}

class DocumentShim extends NodeShim {
  body: NodeShim
  activeElement: NodeShim
  defaultView: typeof globalThis

  constructor() {
    super(9, '#document')
    this.body = new NodeShim(1, 'BODY')
    this.body.ownerDocument = this
    this.activeElement = this.body
    this.defaultView = globalThis
  }

  createElement(tag: string) {
    const el = new NodeShim(1, tag.toUpperCase())
    el.ownerDocument = this
    el.tagName = tag.toUpperCase()
    return el
  }

  createTextNode(text: string) {
    const t = new NodeShim(3, '#text')
    t.nodeValue = String(text)
    t.ownerDocument = this
    return t
  }

  createComment(text: string) {
    const c = new NodeShim(8, '#comment')
    c.nodeValue = String(text)
    c.ownerDocument = this
    return c
  }
}

function installDomShim() {
  const doc = new DocumentShim()
  const g = globalThis as Record<string, unknown>
  g.window = globalThis
  g.document = doc
  g.HTMLElement = NodeShim
  g.Element = NodeShim
  g.Node = NodeShim
  g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
  g.IS_REACT_ACT_ENVIRONMENT = true
  return doc
}

function makeTemplate(
  id: string,
  name: string,
  texts: string[] = [`Inserted ${name}`],
): Template {
  const nodes: SerializedTextNode[] = texts.map((text) => ({
    detail: 0,
    format: 0,
    mode: 'normal',
    style: '',
    text,
    type: 'text',
    version: 1,
  }))
  return {
    id,
    name,
    content: {
      nodes,
    },
    createdAt: 0,
    updatedAt: 0,
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
  }
}

function makeFileName(template: Pick<Template, 'id' | 'name'>): string {
  return `v${TEMPLATE_SCHEMA_VERSION}_${encodeURIComponent(template.name)}_${template.id}.json`
}

function createVaultAdapter(initialTemplates: Template[]) {
  const files = new Map<string, string>()
  for (const template of initialTemplates) {
    files.set(
      `.smtcmp_json_db/templates/${makeFileName(template)}`,
      JSON.stringify(template),
    )
  }

  const adapter = {
    files,
    exists: jest.fn(async (filePath: string) => {
      if (filePath === '.smtcmp_json_db/templates') return true
      return files.has(filePath)
    }),
    mkdir: jest.fn(async () => {}),
    list: jest.fn(async () => ({
      files: Array.from(files.keys()),
      folders: [] as string[],
    })),
    read: jest.fn(async (filePath: string) => {
      const content = files.get(filePath)
      if (content === undefined) {
        throw new Error(`ENOENT: ${filePath}`)
      }
      return content
    }),
    write: jest.fn(async (filePath: string, content: string) => {
      files.set(filePath, content)
    }),
    remove: jest.fn(async (filePath: string) => {
      files.delete(filePath)
    }),
  }

  return adapter
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('TemplatePlugin', () => {
  let root: Root
  let editor: LexicalEditor

  beforeEach(() => {
    capturedProps = null
    const doc = installDomShim()
    const container = doc.createElement('div') as unknown as HTMLElement
    root = createRoot(container)
    editor = createEditor({
      namespace: 'template-plugin-test',
      onError: (error) => {
        throw error
      },
    })
    editor._headless = true
    mockUseLexicalComposerContext.mockReset()
    mockUseLexicalComposerContext.mockReturnValue([editor])
    mockUseTemplateManager.mockReset()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
  })

  it('lists metadata once while typing /meet across 50 templates and reads only the selected file on selection', async () => {
    const templates = Array.from({ length: 50 }, (_, index) => {
      const id = `00000000-0000-0000-0000-${String(index).padStart(12, '0')}`
      const name =
        index === 12
          ? 'Meeting Notes'
          : index === 25
            ? 'Weekly Meetup'
            : `Template ${index}`
      return makeTemplate(id, name, [`Hello `, `${name}!`])
    })

    const adapter = createVaultAdapter(templates)
    const manager = new TemplateManager({
      vault: { adapter },
    } as unknown as App)
    await flushMicrotasks()
    jest.clearAllMocks()

    mockUseTemplateManager.mockReturnValue(manager)

    act(() => {
      root.render(<TemplatePlugin />)
    })

    // Type "/", "m", "me", "mee", "meet"
    await act(async () => {
      getCapturedProps().onQueryChange('')
    })
    await flushMicrotasks()

    for (const query of ['m', 'me', 'mee', 'meet']) {
      await act(async () => {
        getCapturedProps().onQueryChange(query)
      })
    }

    expect(adapter.list).toHaveBeenCalledTimes(1)
    expect(adapter.exists).toHaveBeenCalledTimes(0)
    expect(adapter.read).toHaveBeenCalledTimes(0)

    const matchingOptions = getCapturedProps().options
    expect(matchingOptions.map((o) => o.name)).toEqual([
      'Meeting Notes',
      'Weekly Meetup',
    ])
    expect(matchingOptions[0]).toBeInstanceOf(TemplateTypeaheadOption)
    expect(matchingOptions[0].id).toBe('00000000-0000-0000-0000-000000000012')
    expect(matchingOptions[0].fileName).toBe(makeFileName(templates[12]))

    // Prepare Lexical editor with "Prefix /meet suffix" and split "/meet"
    // inside editor.update just like LexicalMenu.selectOptionAndCleanUp does.
    let fullTextNode!: TextNode
    editor.update(
      () => {
        const rootNode = $getRoot()
        rootNode.clear()
        const paragraph = $createParagraphNode()
        fullTextNode = $createTextNode('Prefix /meet suffix')
        paragraph.append(fullTextNode)
        rootNode.append(paragraph)
        fullTextNode.select(12, 12)
      },
      { discrete: true },
    )

    const closeMenu = jest.fn(() => {
      getCapturedProps().onQueryChange(null)
    })
    const jsonParseSpy = jest.spyOn(JSON, 'parse')

    try {
      await act(async () => {
        editor.update(
          () => {
            const [, queryNode] = fullTextNode.splitText(7, 12)
            getCapturedProps().onSelectOption(
              matchingOptions[0],
              queryNode,
              closeMenu,
              'meet',
            )
          },
          { discrete: true },
        )
      })

      // Menu closes synchronously before async read finishes
      expect(closeMenu).toHaveBeenCalledTimes(1)

      await flushMicrotasks()

      expect(adapter.list).toHaveBeenCalledTimes(1)
      expect(adapter.exists).toHaveBeenCalledTimes(1)
      expect(adapter.read).toHaveBeenCalledTimes(1)
      expect(jsonParseSpy).toHaveBeenCalledTimes(1)

      let textContent = ''
      let cursorOffset = -1
      let anchorText = ''
      editor.getEditorState().read(() => {
        textContent = $getRoot().getTextContent()
        const selection = $getSelection()
        if ($isRangeSelection(selection)) {
          cursorOffset = selection.anchor.offset
          anchorText = selection.anchor.getNode().getTextContent()
        }
      })

      expect(textContent).toBe('Prefix Hello Meeting Notes! suffix')
      expect(anchorText).toBe('Prefix Hello Meeting Notes! suffix')
      expect(cursorOffset).toBe('Prefix Hello Meeting Notes!'.length)
    } finally {
      jsonParseSpy.mockRestore()
    }
  })

  it('clears cached metadata on close and reloads fresh metadata on reopen', async () => {
    const initial = makeTemplate(
      '11111111-1111-1111-1111-111111111111',
      'Initial Template',
    )
    const adapter = createVaultAdapter([initial])
    const manager = new TemplateManager({
      vault: { adapter },
    } as unknown as App)
    await flushMicrotasks()
    jest.clearAllMocks()

    mockUseTemplateManager.mockReturnValue(manager)
    act(() => {
      root.render(<TemplatePlugin />)
    })

    // First session
    await act(async () => {
      getCapturedProps().onQueryChange('')
    })
    await flushMicrotasks()
    expect(getCapturedProps().options.map((o) => o.name)).toEqual([
      'Initial Template',
    ])
    expect(adapter.list).toHaveBeenCalledTimes(1)

    // Close menu
    await act(async () => {
      getCapturedProps().onQueryChange(null)
    })
    expect(getCapturedProps().options).toEqual([])

    // Simulate external template creation & deletion via settings
    const added = makeTemplate(
      '22222222-2222-2222-2222-222222222222',
      'Fresh Template',
    )
    adapter.files.clear()
    adapter.files.set(
      `.smtcmp_json_db/templates/${makeFileName(added)}`,
      JSON.stringify(added),
    )

    // Reopen menu
    await act(async () => {
      getCapturedProps().onQueryChange('')
    })
    await flushMicrotasks()

    expect(adapter.list).toHaveBeenCalledTimes(2)
    expect(getCapturedProps().options.map((o) => o.name)).toEqual([
      'Fresh Template',
    ])
  })

  it('ignores stale listMetadata responses after the menu closes or a newer session opens', async () => {
    const adapter = createVaultAdapter([])
    const manager = new TemplateManager({
      vault: { adapter },
    } as unknown as App)
    await flushMicrotasks()
    jest.clearAllMocks()

    const firstLoad = createDeferred<{ files: string[]; folders: string[] }>()
    const secondLoad = createDeferred<{ files: string[]; folders: string[] }>()
    adapter.list
      .mockReturnValueOnce(firstLoad.promise)
      .mockReturnValueOnce(secondLoad.promise)

    mockUseTemplateManager.mockReturnValue(manager)
    act(() => {
      root.render(<TemplatePlugin />)
    })

    // Open session 1, then close before it resolves
    await act(async () => {
      getCapturedProps().onQueryChange('')
    })
    await act(async () => {
      getCapturedProps().onQueryChange(null)
    })

    // Open session 2
    await act(async () => {
      getCapturedProps().onQueryChange('')
    })

    // Resolve session 2 first, then stale session 1
    const freshTemplate = makeTemplate(
      '22222222-2222-2222-2222-222222222222',
      'Newest Session Template',
    )
    const staleTemplate = makeTemplate(
      '11111111-1111-1111-1111-111111111111',
      'Stale Session Template',
    )

    secondLoad.resolve({
      files: [`.smtcmp_json_db/templates/${makeFileName(freshTemplate)}`],
      folders: [],
    })
    await flushMicrotasks()
    expect(getCapturedProps().options.map((o) => o.name)).toEqual([
      'Newest Session Template',
    ])

    firstLoad.resolve({
      files: [`.smtcmp_json_db/templates/${makeFileName(staleTemplate)}`],
      folders: [],
    })
    await flushMicrotasks()

    // Stale response must not overwrite session 2 results
    expect(getCapturedProps().options.map((o) => o.name)).toEqual([
      'Newest Session Template',
    ])
  })

  it('handles missing templates, empty content.nodes, and detached query nodes without throwing', async () => {
    const emptyTemplate = makeTemplate(
      '11111111-1111-1111-1111-111111111111',
      'Empty Template',
      [],
    )
    const deletedTemplate = makeTemplate(
      '22222222-2222-2222-2222-222222222222',
      'Deleted Template',
      ['Will be deleted'],
    )
    const validTemplate = makeTemplate(
      '33333333-3333-3333-3333-333333333333',
      'Valid Template',
      ['Valid body'],
    )

    const adapter = createVaultAdapter([
      emptyTemplate,
      deletedTemplate,
      validTemplate,
    ])
    const manager = new TemplateManager({
      vault: { adapter },
    } as unknown as App)
    await flushMicrotasks()
    jest.clearAllMocks()

    mockUseTemplateManager.mockReturnValue(manager)
    act(() => {
      root.render(<TemplatePlugin />)
    })

    await act(async () => {
      getCapturedProps().onQueryChange('')
    })
    await flushMicrotasks()

    const byName = new Map(
      getCapturedProps().options.map((option) => [option.name, option]),
    )

    // 1. Deleted template file (read returns null)
    adapter.files.delete(
      `.smtcmp_json_db/templates/${makeFileName(deletedTemplate)}`,
    )
    let queryNode!: TextNode
    editor.update(
      () => {
        const rootNode = $getRoot()
        rootNode.clear()
        const p = $createParagraphNode()
        queryNode = $createTextNode('/del')
        p.append(queryNode)
        rootNode.append(p)
      },
      { discrete: true },
    )

    await act(async () => {
      editor.update(() => {
        getCapturedProps().onSelectOption(
          getOptionByName(byName, 'Deleted Template'),
          queryNode,
          jest.fn(),
          'del',
        )
      })
    })
    await flushMicrotasks()
    editor.getEditorState().read(() => {
      expect($getRoot().getTextContent()).toBe('/del')
    })

    // 2. Empty content.nodes array
    await act(async () => {
      editor.update(() => {
        getCapturedProps().onSelectOption(
          getOptionByName(byName, 'Empty Template'),
          queryNode,
          jest.fn(),
          'emp',
        )
      })
    })
    await flushMicrotasks()
    editor.getEditorState().read(() => {
      expect($getRoot().getTextContent()).toBe('/del')
    })

    // 3. Query node removed while lazy read is in flight
    const deferredRead = createDeferred<string>()
    adapter.read.mockReturnValueOnce(deferredRead.promise)

    await act(async () => {
      editor.update(() => {
        getCapturedProps().onSelectOption(
          getOptionByName(byName, 'Valid Template'),
          queryNode,
          jest.fn(),
          'val',
        )
      })
    })

    // User clears the composer while read is in flight
    editor.update(
      () => {
        $getRoot().clear()
        const p = $createParagraphNode()
        p.append($createTextNode('User typed something else'))
        $getRoot().append(p)
      },
      { discrete: true },
    )

    deferredRead.resolve(JSON.stringify(validTemplate))
    await flushMicrotasks()

    editor.getEditorState().read(() => {
      expect($getRoot().getTextContent()).toBe('User typed something else')
    })
  })

  it('preserves caret when user moves elsewhere, continues typing, or blurs while template read is in flight', async () => {
    const meetingTemplate = makeTemplate(
      '11111111-1111-1111-1111-111111111111',
      'Meeting Notes',
      ['Hello ', 'Meeting Notes!'],
    )
    const adapter = createVaultAdapter([meetingTemplate])
    const manager = new TemplateManager({
      vault: { adapter },
    } as unknown as App)
    await flushMicrotasks()
    jest.clearAllMocks()

    mockUseTemplateManager.mockReturnValue(manager)
    act(() => {
      root.render(<TemplatePlugin />)
    })

    await act(async () => {
      getCapturedProps().onQueryChange('')
    })
    await flushMicrotasks()

    const option = getCapturedProps().options[0]

    // 1. User moves caret to another paragraph while read is in flight
    {
      const deferredRead = createDeferred<string>()
      adapter.read.mockReturnValueOnce(deferredRead.promise)

      let fullTextNode!: TextNode
      let secondLineNode!: TextNode
      editor.update(
        () => {
          const rootNode = $getRoot()
          rootNode.clear()
          const p1 = $createParagraphNode()
          fullTextNode = $createTextNode('Prefix /meet suffix')
          p1.append(fullTextNode)
          const p2 = $createParagraphNode()
          secondLineNode = $createTextNode('Second line')
          p2.append(secondLineNode)
          rootNode.append(p1, p2)
          fullTextNode.select(12, 12)
        },
        { discrete: true },
      )

      await act(async () => {
        editor.update(
          () => {
            const [, queryNode] = fullTextNode.splitText(7, 12)
            getCapturedProps().onSelectOption(
              option,
              queryNode,
              jest.fn(),
              'meet',
            )
          },
          { discrete: true },
        )
      })

      // User moves caret to second paragraph before template read resolves
      const secondLineKey = secondLineNode.getKey()
      editor.update(
        () => {
          const target = $getNodeByKey(secondLineKey)
          if (target instanceof TextNode) {
            target.select(6, 6)
          }
        },
        { discrete: true },
      )

      deferredRead.resolve(JSON.stringify(meetingTemplate))
      await flushMicrotasks()

      editor.getEditorState().read(() => {
        expect($getRoot().getTextContent()).toBe(
          'Prefix Hello Meeting Notes! suffix\n\nSecond line',
        )
        const selection = $getSelection()
        expect($isRangeSelection(selection)).toBe(true)
        if ($isRangeSelection(selection)) {
          expect(selection.anchor.key).toBe(secondLineKey)
          expect(selection.anchor.offset).toBe(6)
          expect(selection.focus.key).toBe(secondLineKey)
          expect(selection.focus.offset).toBe(6)
        }
      })
    }

    // 2. User continues typing right after the query token while read is in flight
    {
      const deferredRead = createDeferred<string>()
      adapter.read.mockReturnValueOnce(deferredRead.promise)

      let fullTextNode!: TextNode
      editor.update(
        () => {
          const rootNode = $getRoot()
          rootNode.clear()
          const p = $createParagraphNode()
          fullTextNode = $createTextNode('Prefix /meet')
          p.append(fullTextNode)
          rootNode.append(p)
          fullTextNode.select(12, 12)
        },
        { discrete: true },
      )

      await act(async () => {
        editor.update(
          () => {
            const [, queryNode] = fullTextNode.splitText(7, 12)
            getCapturedProps().onSelectOption(
              option,
              queryNode,
              jest.fn(),
              'meet',
            )
          },
          { discrete: true },
        )
      })

      // User keeps typing after selecting the template
      editor.update(
        () => {
          const selection = $getSelection()
          if ($isRangeSelection(selection)) {
            selection.insertText(' extra')
          }
        },
        { discrete: true },
      )

      deferredRead.resolve(JSON.stringify(meetingTemplate))
      await flushMicrotasks()

      editor.getEditorState().read(() => {
        const expected = 'Prefix Hello Meeting Notes! extra'
        expect($getRoot().getTextContent()).toBe(expected)
        const selection = $getSelection()
        expect($isRangeSelection(selection)).toBe(true)
        if ($isRangeSelection(selection)) {
          expect(selection.anchor.offset).toBe(expected.length)
          expect(selection.focus.offset).toBe(expected.length)
        }
      })
    }

    // 3. User moves caret into sibling text in the same paragraph while read is in flight
    {
      const deferredRead = createDeferred<string>()
      adapter.read.mockReturnValueOnce(deferredRead.promise)

      let fullTextNode!: TextNode
      let prefixKey = ''
      editor.update(
        () => {
          const rootNode = $getRoot()
          rootNode.clear()
          const p = $createParagraphNode()
          fullTextNode = $createTextNode('Prefix /meet suffix')
          p.append(fullTextNode)
          rootNode.append(p)
          fullTextNode.select(12, 12)
        },
        { discrete: true },
      )

      await act(async () => {
        editor.update(
          () => {
            const [prefixNode, queryNode] = fullTextNode.splitText(7, 12)
            prefixKey = prefixNode.getKey()
            getCapturedProps().onSelectOption(
              option,
              queryNode,
              jest.fn(),
              'meet',
            )
          },
          { discrete: true },
        )
      })

      // User moves caret to "Pre|fix "
      editor.update(
        () => {
          const prefixNode = $getNodeByKey(prefixKey)
          if (prefixNode instanceof TextNode) {
            prefixNode.select(3, 3)
          }
        },
        { discrete: true },
      )

      deferredRead.resolve(JSON.stringify(meetingTemplate))
      await flushMicrotasks()

      editor.getEditorState().read(() => {
        expect($getRoot().getTextContent()).toBe(
          'Prefix Hello Meeting Notes! suffix',
        )
        const selection = $getSelection()
        expect($isRangeSelection(selection)).toBe(true)
        if ($isRangeSelection(selection)) {
          expect(selection.anchor.offset).toBe(3)
          expect(selection.focus.offset).toBe(3)
        }
      })
    }

    // 4. Editor selection is cleared (blurred) while read is in flight
    {
      const deferredRead = createDeferred<string>()
      adapter.read.mockReturnValueOnce(deferredRead.promise)

      let fullTextNode!: TextNode
      editor.update(
        () => {
          const rootNode = $getRoot()
          rootNode.clear()
          const p = $createParagraphNode()
          fullTextNode = $createTextNode('Prefix /meet suffix')
          p.append(fullTextNode)
          rootNode.append(p)
          fullTextNode.select(12, 12)
        },
        { discrete: true },
      )

      await act(async () => {
        editor.update(
          () => {
            const [, queryNode] = fullTextNode.splitText(7, 12)
            getCapturedProps().onSelectOption(
              option,
              queryNode,
              jest.fn(),
              'meet',
            )
          },
          { discrete: true },
        )
      })

      editor.update(
        () => {
          $setSelection(null)
        },
        { discrete: true },
      )

      deferredRead.resolve(JSON.stringify(meetingTemplate))
      await flushMicrotasks()

      editor.getEditorState().read(() => {
        expect($getRoot().getTextContent()).toBe(
          'Prefix Hello Meeting Notes! suffix',
        )
        expect($getSelection()).toBeNull()
      })
    }
  })
})
