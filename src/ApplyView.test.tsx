import { TFile, WorkspaceLeaf } from 'obsidian'
import { ReactElement } from 'react'

import { ApplyView, ApplyViewState, isValidApplyViewState } from './ApplyView'
import { ApplyViewActions } from './components/apply-view/ApplyViewRoot'

const mockRootRender = jest.fn()
const mockRootUnmount = jest.fn()

jest.mock('react-dom/client', () => ({
  createRoot: jest.fn(() => ({
    render: mockRootRender,
    unmount: mockRootUnmount,
  })),
}))

jest.mock('./contexts/app-context', () => ({
  AppProvider: ({ children }: { children: unknown }) => children,
}))

jest.mock('./components/apply-view/ApplyViewRoot', () => ({
  __esModule: true,
  default: () => null,
}))

function createMockTFile(path: string, name: string): TFile {
  const file = new (TFile as unknown as new () => TFile)()
  Object.assign(file, { path, name })
  return file
}

function createMockLeaf() {
  const detach = jest.fn()
  const updateHeader = jest.fn()
  const leaf = {
    detach,
    updateHeader,
  } as unknown as WorkspaceLeaf
  return { leaf, detach, updateHeader }
}

type RegisteredShortcut = [
  modifiers: string[],
  key: string,
  handler: () => boolean | undefined,
]

function getRegisteredShortcut(
  view: ApplyView,
  key: string,
): (() => boolean | undefined) | undefined {
  const scope = view.scope as unknown as { register?: jest.Mock } | null
  const calls = (scope?.register?.mock.calls ?? []) as RegisteredShortcut[]
  const match = calls.find(([, registeredKey]) => registeredKey === key)
  return match?.[2]
}

describe('isValidApplyViewState', () => {
  it('accepts valid ApplyViewState including empty strings', () => {
    const file = createMockTFile('notes/test.md', 'test.md')
    expect(
      isValidApplyViewState({
        file,
        originalContent: '',
        newContent: '',
      }),
    ).toBe(true)
  })

  it.each([
    ['empty object', {}],
    ['null', null],
    ['undefined', undefined],
    [
      'plain object instead of TFile',
      {
        file: { path: 'notes/test.md', name: 'test.md' },
        originalContent: 'a',
        newContent: 'b',
      },
    ],
    [
      'non-string originalContent',
      {
        file: createMockTFile('notes/test.md', 'test.md'),
        originalContent: 123,
        newContent: 'b',
      },
    ],
    [
      'non-string newContent',
      {
        file: createMockTFile('notes/test.md', 'test.md'),
        originalContent: 'a',
        newContent: null,
      },
    ],
  ])('rejects invalid state (%s)', (_label, invalidState) => {
    expect(isValidApplyViewState(invalidState)).toBe(false)
  })
})

describe('ApplyView', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('returns clean fallback display text when no file state is loaded', () => {
    const { leaf } = createMockLeaf()
    const view = new ApplyView(leaf)

    expect(view.getDisplayText()).toBe('Apply review')
    expect(view.getFilePath()).toBeNull()
  })

  it('does not throw, skips mounting ApplyViewRoot, and detaches leaf on empty or malformed setState', async () => {
    const { leaf, detach } = createMockLeaf()
    const view = new ApplyView(leaf)
    await view.onOpen()

    await expect(view.setState({})).resolves.toBeUndefined()
    expect(mockRootRender).not.toHaveBeenCalled()
    expect(detach).toHaveBeenCalledTimes(1)
    expect(view.getFilePath()).toBeNull()
    expect(view.getDisplayText()).toBe('Apply review')

    await expect(
      view.setState({
        file: { path: 'fake.md', name: 'fake.md' },
        originalContent: 'a',
        newContent: 'b',
      }),
    ).resolves.toBeUndefined()
    expect(mockRootRender).not.toHaveBeenCalled()
    expect(detach).toHaveBeenCalledTimes(2)
  })

  it('clears state and detaches leaf when invalid setState follows a valid state', async () => {
    const { leaf, detach } = createMockLeaf()
    const view = new ApplyView(leaf)
    await view.onOpen()

    const file = createMockTFile('notes/a.md', 'a.md')
    await view.setState({
      file,
      originalContent: 'old',
      newContent: 'new',
    } satisfies ApplyViewState)

    expect(mockRootRender).toHaveBeenCalledTimes(1)
    expect(view.getFilePath()).toBe('notes/a.md')
    expect(view.getDisplayText()).toBe('Applying: a.md')

    await view.setState({})

    expect(mockRootRender).toHaveBeenCalledTimes(1)
    expect(detach).toHaveBeenCalledTimes(1)
    expect(view.getFilePath()).toBeNull()
    expect(view.getDisplayText()).toBe('Apply review')
  })

  it('increments remount key when setState is called repeatedly with valid state', async () => {
    const { leaf } = createMockLeaf()
    const view = new ApplyView(leaf)
    await view.onOpen()

    const file = createMockTFile('notes/a.md', 'a.md')
    await view.setState({
      file,
      originalContent: 'v1',
      newContent: 'v2',
    } satisfies ApplyViewState)
    await view.setState({
      file,
      originalContent: 'v2',
      newContent: 'v3',
    } satisfies ApplyViewState)

    expect(mockRootRender).toHaveBeenCalledTimes(2)
    const firstElement = mockRootRender.mock.calls[0][0] as ReactElement<{
      children: ReactElement
    }>
    const secondElement = mockRootRender.mock.calls[1][0] as ReactElement<{
      children: ReactElement
    }>
    expect(firstElement.props.children.key).toBe('1')
    expect(secondElement.props.children.key).toBe('2')
  })

  it('detaches leaf on cancel() and Escape when actionsRef.current is null', () => {
    const { leaf, detach } = createMockLeaf()
    const view = new ApplyView(leaf)

    view.cancel()
    expect(detach).toHaveBeenCalledTimes(1)

    const escapeHandler = getRegisteredShortcut(view, 'Escape')
    expect(escapeHandler).toBeDefined()
    const result = escapeHandler?.()
    expect(result).toBe(false)
    expect(detach).toHaveBeenCalledTimes(2)
  })

  it('delegates cancel() and Escape to actionsRef.current when mounted', () => {
    const { leaf, detach } = createMockLeaf()
    const view = new ApplyView(leaf)
    const mockActions: ApplyViewActions = {
      prevDiff: jest.fn(),
      nextDiff: jest.fn(),
      acceptIncoming: jest.fn(),
      rejectIncoming: jest.fn(),
      undo: jest.fn(),
      acceptAll: jest.fn(),
      cancel: jest.fn(),
    }

    ;(
      view as unknown as { actionsRef: { current: ApplyViewActions | null } }
    ).actionsRef.current = mockActions

    view.cancel()
    expect(mockActions.cancel).toHaveBeenCalledTimes(1)
    expect(detach).not.toHaveBeenCalled()

    const escapeHandler = getRegisteredShortcut(view, 'Escape')
    expect(escapeHandler?.()).toBe(false)
    expect(mockActions.cancel).toHaveBeenCalledTimes(2)
    expect(detach).not.toHaveBeenCalled()
  })

  it('safely ignores other commands and shortcuts when actionsRef.current is null', () => {
    const { leaf, detach } = createMockLeaf()
    const view = new ApplyView(leaf)

    expect(() => {
      view.prevDiff()
      view.nextDiff()
      view.acceptIncoming()
      view.rejectIncoming()
      view.undo()
      view.acceptAll()
    }).not.toThrow()

    for (const key of ['ArrowUp', 'ArrowDown', 'y', 'n', 'z', 'Enter']) {
      const handler = getRegisteredShortcut(view, key)
      expect(handler).toBeDefined()
      expect(() => handler?.()).not.toThrow()
    }
    expect(detach).not.toHaveBeenCalled()
  })
})
