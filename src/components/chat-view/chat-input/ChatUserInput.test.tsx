import { Notice, TFile } from 'obsidian'
import { DragEvent, act } from 'react'
import { createRoot } from 'react-dom/client'

import { Mentionable, MentionableImage } from '../../../types/mentionable'
import { resolveVaultDrop } from '../../../utils/chat/drag-drop'
import {
  filesToMentionableImages,
  vaultFilesToMentionableImages,
} from '../../../utils/llm/image'

import ChatUserInput from './ChatUserInput'

jest.mock('../../../contexts/app-context', () => {
  const app = {}
  return { useApp: () => app }
})

jest.mock('../../../utils/chat/drag-drop', () => ({
  hasDraggableVaultItems: jest.fn(() => false),
  isPotentialVaultDrag: jest.fn(() => false),
  resolveVaultDrop: jest.fn(),
}))

jest.mock('../../../utils/llm/image', () => ({
  filesToMentionableImages: jest.fn(),
  vaultFilesToMentionableImages: jest.fn(),
}))

let capturedImageUploadHandler: ((images: File[]) => void) | null = null

jest.mock('./ImageUploadButton', () => ({
  ImageUploadButton: ({ onUpload }: { onUpload: (images: File[]) => void }) => {
    capturedImageUploadHandler = onUpload
    return null
  },
}))

jest.mock('./LexicalContentEditable', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./LiveVoiceButton', () => ({
  LiveVoiceButton: () => null,
}))

jest.mock('./MentionableBadge', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./MentionableContentPreview', () => ({
  MentionableContentPreview: () => null,
}))

jest.mock('./ModelSelect', () => ({
  ModelSelect: () => null,
}))

jest.mock('./SubmitButton', () => ({
  SubmitButton: () => null,
}))

jest.mock('./ToolBadge', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('./VaultChatButton', () => ({
  VaultChatButton: () => null,
}))

// Minimal DOM shim so React 18 createRoot can run in Jest's node environment.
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
  className = ''
  _listeners: Record<string, ((...args: unknown[]) => void)[]> = {}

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

  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v))
  }

  removeAttribute(k: string) {
    this.attributes.delete(k)
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void) {
    ;(this._listeners[type] ||= []).push(fn)
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }
}

class DocumentShim extends NodeShim {
  body: NodeShim
  activeElement: NodeShim | null = null
  defaultView: unknown

  constructor() {
    super(9, '#document')
    this.body = this.createElement('body')
    this.defaultView = globalThis
  }

  createElement(tag: string) {
    const el = new NodeShim(1, tag.toUpperCase())
    el.tagName = tag.toUpperCase()
    el.ownerDocument = this
    return el
  }

  createTextNode(text: string) {
    const el = new NodeShim(3, '#text')
    el.nodeValue = text
    el.ownerDocument = this
    return el
  }
}

function installDomShim() {
  const doc = new DocumentShim()
  const g = globalThis as Record<string, unknown>
  g.window = g
  g.document = doc
  g.Node = NodeShim
  g.Element = NodeShim
  g.HTMLElement = NodeShim
  g.HTMLIFrameElement = class HTMLIFrameElement {}
  g.IS_REACT_ACT_ENVIRONMENT = true
  return doc
}

function getReactProps(node: NodeShim): Record<string, unknown> | null {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  if (!key) return null
  return (node as unknown as Record<string, Record<string, unknown>>)[key]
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

const mockResolveVaultDrop = resolveVaultDrop as jest.Mock
const mockVaultFilesToMentionableImages =
  vaultFilesToMentionableImages as jest.Mock
const mockFilesToMentionableImages = filesToMentionableImages as jest.Mock

describe('ChatUserInput async image attachment guards', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    capturedImageUploadHandler = null
  })

  it('attaches dropped vault images when the input remains mounted', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const imageFile = {
      path: 'photo.png',
      name: 'photo.png',
      extension: 'png',
    } as TFile
    const mentionableImage: MentionableImage = {
      type: 'image',
      name: 'photo.png',
      mimeType: 'image/png',
      data: 'data:image/png;base64,AA==',
    }
    const deferred = createDeferred<MentionableImage[]>()
    mockResolveVaultDrop.mockReturnValue({
      mentionables: [],
      imageFiles: [imageFile],
      unsupportedFiles: [],
    })
    mockVaultFilesToMentionableImages.mockReturnValue(deferred.promise)

    let mentionables: Mentionable[] = []
    const setMentionables = jest.fn((updater) => {
      mentionables =
        typeof updater === 'function' ? updater(mentionables) : updater
    })

    act(() => {
      root.render(
        <ChatUserInput
          initialSerializedEditorState={null}
          onChange={jest.fn()}
          onSubmit={jest.fn()}
          mentionables={mentionables}
          setMentionables={setMentionables}
        />,
      )
    })

    const dropTarget = container.childNodes[0]
    const reactProps = getReactProps(dropTarget)
    const onDrop = reactProps?.onDrop as (e: DragEvent<HTMLDivElement>) => void

    act(() => {
      onDrop({
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
        dataTransfer: {} as DataTransfer,
      } as unknown as DragEvent<HTMLDivElement>)
    })

    await act(async () => {
      deferred.resolve([mentionableImage])
      await deferred.promise
    })

    expect(setMentionables).toHaveBeenCalledTimes(1)
    expect(mentionables).toEqual([mentionableImage])

    act(() => {
      root.unmount()
    })
  })

  it('does not attach dropped vault images if unmounted before the async read resolves', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const imageFile = {
      path: 'photo.png',
      name: 'photo.png',
      extension: 'png',
    } as TFile
    const mentionableImage: MentionableImage = {
      type: 'image',
      name: 'photo.png',
      mimeType: 'image/png',
      data: 'data:image/png;base64,AA==',
    }
    const deferred = createDeferred<MentionableImage[]>()
    mockResolveVaultDrop.mockReturnValue({
      mentionables: [],
      imageFiles: [imageFile],
      unsupportedFiles: [],
    })
    mockVaultFilesToMentionableImages.mockReturnValue(deferred.promise)

    const setMentionables = jest.fn()

    act(() => {
      root.render(
        <ChatUserInput
          initialSerializedEditorState={null}
          onChange={jest.fn()}
          onSubmit={jest.fn()}
          mentionables={[]}
          setMentionables={setMentionables}
        />,
      )
    })

    const dropTarget = container.childNodes[0]
    const reactProps = getReactProps(dropTarget)
    const onDrop = reactProps?.onDrop as (e: DragEvent<HTMLDivElement>) => void

    act(() => {
      onDrop({
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
        dataTransfer: {} as DataTransfer,
      } as unknown as DragEvent<HTMLDivElement>)
    })

    // Simulate sending a message or changing chats (which unmounts the old ChatUserInput)
    act(() => {
      root.unmount()
    })

    await act(async () => {
      deferred.resolve([mentionableImage])
      await deferred.promise
    })

    expect(setMentionables).not.toHaveBeenCalled()
  })

  it('does not show an error Notice if a dropped vault image read fails after unmount', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)
    const noticeSpy = jest.spyOn(Notice.prototype, 'constructor' as never)
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {})

    const imageFile = {
      path: 'broken.png',
      name: 'broken.png',
      extension: 'png',
    } as TFile
    const deferred = createDeferred<MentionableImage[]>()
    mockResolveVaultDrop.mockReturnValue({
      mentionables: [],
      imageFiles: [imageFile],
      unsupportedFiles: [],
    })
    mockVaultFilesToMentionableImages.mockReturnValue(deferred.promise)

    const setMentionables = jest.fn()

    act(() => {
      root.render(
        <ChatUserInput
          initialSerializedEditorState={null}
          onChange={jest.fn()}
          onSubmit={jest.fn()}
          mentionables={[]}
          setMentionables={setMentionables}
        />,
      )
    })

    const dropTarget = container.childNodes[0]
    const reactProps = getReactProps(dropTarget)
    const onDrop = reactProps?.onDrop as (e: DragEvent<HTMLDivElement>) => void

    act(() => {
      onDrop({
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
        dataTransfer: {} as DataTransfer,
      } as unknown as DragEvent<HTMLDivElement>)
    })

    act(() => {
      root.unmount()
    })

    await act(async () => {
      deferred.reject(new Error('read failed'))
      await deferred.promise.catch(() => {})
    })

    expect(setMentionables).not.toHaveBeenCalled()
    expect(consoleErrorSpy).not.toHaveBeenCalled()
    noticeSpy.mockRestore()
    consoleErrorSpy.mockRestore()
  })

  it('does not attach uploaded images if unmounted before the async read resolves', async () => {
    const doc = installDomShim()
    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    const mentionableImage: MentionableImage = {
      type: 'image',
      name: 'upload.png',
      mimeType: 'image/png',
      data: 'data:image/png;base64,CC==',
    }
    const deferred = createDeferred<MentionableImage[]>()
    mockFilesToMentionableImages.mockReturnValue(deferred.promise)

    const setMentionables = jest.fn()

    act(() => {
      root.render(
        <ChatUserInput
          initialSerializedEditorState={null}
          onChange={jest.fn()}
          onSubmit={jest.fn()}
          mentionables={[]}
          setMentionables={setMentionables}
        />,
      )
    })

    expect(capturedImageUploadHandler).not.toBeNull()
    act(() => {
      capturedImageUploadHandler?.([{} as File])
    })

    act(() => {
      root.unmount()
    })

    await act(async () => {
      deferred.resolve([mentionableImage])
      await deferred.promise
    })

    expect(setMentionables).not.toHaveBeenCalled()
  })
})
