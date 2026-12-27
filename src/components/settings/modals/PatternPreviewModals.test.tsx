import { App, TFile } from 'obsidian'
import { act } from 'react'
import { Root, createRoot } from 'react-dom/client'

import {
  ExcludedFilesModal,
  ExcludedFilesModalComponent,
  getExcludedFilesModalTitle,
} from './ExcludedFilesModal'
import {
  IncludedFilesModal,
  IncludedFilesModalComponent,
  getIncludedFilesModalTitle,
} from './IncludedFilesModal'
import {
  DEFAULT_FILE_LIST_PAGE_SIZE,
  PatternMatchedFileList,
} from './PatternMatchedFileList'

const capturedModalOptions: Array<{ title?: string }> = []

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class MockReactModal {
    constructor(config: { options?: { title?: string } }) {
      capturedModalOptions.push(config.options ?? {})
    }
  },
}))

class NodeShim {
  nodeType: number
  nodeName: string
  tagName?: string
  nodeValue: string | null = null
  childNodes: NodeShim[] = []
  parentNode: NodeShim | null = null
  ownerDocument: DocumentShim | null = null
  style: Record<string, string> = {}
  attributes = new Map<string, string>()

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

  set textContent(value: string) {
    this.childNodes = []
    if (value !== '') {
      const textNode = new NodeShim(3, '#text')
      textNode.nodeValue = String(value)
      textNode.parentNode = this
      textNode.ownerDocument = this.ownerDocument
      this.childNodes.push(textNode)
    }
  }

  get textContent(): string {
    if (this.nodeType === 3) {
      return this.nodeValue ?? ''
    }
    return this.childNodes.map((child) => child.textContent).join('')
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value))
  }

  removeAttribute(name: string) {
    this.attributes.delete(name)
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

function getTextContent(node: NodeShim): string {
  if (node.nodeType === 3) {
    return node.nodeValue ?? ''
  }
  return node.childNodes.map(getTextContent).join('')
}

function findAllByTag(node: NodeShim, tagName: string): NodeShim[] {
  const results: NodeShim[] = []
  const target = tagName.toUpperCase()
  const walk = (current: NodeShim) => {
    if (current.tagName === target) {
      results.push(current)
    }
    for (const child of current.childNodes) {
      walk(child)
    }
  }
  walk(node)
  return results
}

function clickNode(node: NodeShim) {
  const record = node as unknown as Record<string, unknown>
  const reactPropsKey = Object.keys(record).find((key) =>
    key.startsWith('__reactProps$'),
  )
  const props = reactPropsKey
    ? (record[reactPropsKey] as { onClick?: () => void })
    : undefined
  if (!props?.onClick) {
    throw new Error(`No React onClick handler found on <${node.tagName}>`)
  }
  props.onClick()
}

function makeFiles(count: number): TFile[] {
  return Array.from({ length: count }, (_, index) => ({
    path: `notes/note-${index + 1}.md`,
  })) as TFile[]
}

describe('Pattern preview modal titles', () => {
  beforeEach(() => {
    capturedModalOptions.length = 0
  })

  it('titles IncludedFilesModal "All Files Included" when patterns is empty', () => {
    expect(getIncludedFilesModalTitle(0, [])).toBe('All Files Included')
    expect(getIncludedFilesModalTitle(12, [])).toBe('All Files Included')

    new IncludedFilesModal({} as App, [], [])
    expect(capturedModalOptions[0]?.title).toBe('All Files Included')
  })

  it('uses singular and plural count titles for IncludedFilesModal when patterns are specified', () => {
    expect(getIncludedFilesModalTitle(0, ['notes/**'])).toBe('0 Files Included')
    expect(getIncludedFilesModalTitle(1, ['notes/**'])).toBe('1 File Included')
    expect(getIncludedFilesModalTitle(3, ['notes/**'])).toBe('3 Files Included')

    new IncludedFilesModal({} as App, makeFiles(1), ['notes/**'])
    new IncludedFilesModal({} as App, makeFiles(5), ['notes/**'])
    expect(capturedModalOptions[0]?.title).toBe('1 File Included')
    expect(capturedModalOptions[1]?.title).toBe('5 Files Included')
  })

  it('uses singular and plural count titles for ExcludedFilesModal', () => {
    expect(getExcludedFilesModalTitle(0)).toBe('0 Files Excluded')
    expect(getExcludedFilesModalTitle(1)).toBe('1 File Excluded')
    expect(getExcludedFilesModalTitle(4)).toBe('4 Files Excluded')

    new ExcludedFilesModal({} as App, makeFiles(1))
    new ExcludedFilesModal({} as App, makeFiles(2))
    expect(capturedModalOptions[0]?.title).toBe('1 File Excluded')
    expect(capturedModalOptions[1]?.title).toBe('2 Files Excluded')
  })
})

describe('PatternMatchedFileList and preview modal components', () => {
  let doc: DocumentShim
  let container: NodeShim
  let root: Root

  beforeEach(() => {
    doc = new DocumentShim()
    const g = globalThis as Record<string, unknown>
    g.window = globalThis
    g.document = doc
    g.HTMLElement = NodeShim
    g.Element = NodeShim
    g.Node = NodeShim
    g.HTMLIFrameElement = class HTMLIFrameElement extends NodeShim {}
    g.IS_REACT_ACT_ENVIRONMENT = true

    container = doc.createElement('div')
    root = createRoot(container as unknown as HTMLElement)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
  })

  it('caps initial rendered items to 200 and reveals additional items via Show more', () => {
    const files = makeFiles(1000)

    act(() => {
      root.render(<PatternMatchedFileList files={files} />)
    })

    expect(findAllByTag(container, 'li')).toHaveLength(
      DEFAULT_FILE_LIST_PAGE_SIZE,
    )
    expect(getTextContent(container)).toContain('Showing 200 of 1000 files')

    const showMoreButton = findAllByTag(container, 'button').find(
      (btn) => getTextContent(btn) === 'Show more',
    )
    expect(showMoreButton).toBeDefined()
    if (!showMoreButton) throw new Error('Expected Show more button')

    act(() => {
      clickNode(showMoreButton)
    })

    expect(findAllByTag(container, 'li')).toHaveLength(400)
    expect(getTextContent(container)).toContain('Showing 400 of 1000 files')
  })

  it('hides Show more once all matched files are displayed', () => {
    const files = makeFiles(5)

    act(() => {
      root.render(<PatternMatchedFileList files={files} pageSize={3} />)
    })

    expect(findAllByTag(container, 'li')).toHaveLength(3)
    const showMoreButton = findAllByTag(container, 'button').find(
      (btn) => getTextContent(btn) === 'Show more',
    )
    expect(showMoreButton).toBeDefined()
    if (!showMoreButton) throw new Error('Expected Show more button')

    act(() => {
      clickNode(showMoreButton)
    })

    expect(findAllByTag(container, 'li')).toHaveLength(5)
    expect(findAllByTag(container, 'button')).toHaveLength(0)
  })

  it('renders explanatory copy for empty include patterns and bounded list for non-empty files', () => {
    act(() => {
      root.render(<IncludedFilesModalComponent files={[]} patterns={[]} />)
    })
    expect(getTextContent(container)).toContain(
      'No inclusion patterns specified - all files will be included',
    )

    const files = makeFiles(250)
    act(() => {
      root.render(
        <IncludedFilesModalComponent files={files} patterns={['notes/**']} />,
      )
    })
    expect(findAllByTag(container, 'li')).toHaveLength(
      DEFAULT_FILE_LIST_PAGE_SIZE,
    )
    expect(findAllByTag(container, 'button')).toHaveLength(1)
  })

  it('renders bounded list for ExcludedFilesModalComponent', () => {
    const files = makeFiles(250)

    act(() => {
      root.render(<ExcludedFilesModalComponent files={files} />)
    })

    expect(findAllByTag(container, 'li')).toHaveLength(
      DEFAULT_FILE_LIST_PAGE_SIZE,
    )
    expect(getTextContent(container)).toContain('Showing 200 of 250 files')
  })
})
