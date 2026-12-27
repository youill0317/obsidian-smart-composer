import { App } from 'obsidian'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

import { useSettings } from '../../../contexts/settings-context'
import SmartComposerPlugin from '../../../main'
import { smartComposerSettingsSchema } from '../../../settings/schema/setting.types'
import {
  CliConnection,
  DEFAULT_GWSCLI,
  DEFAULT_OBSIDIAN_CLI,
} from '../../../types/cli.types'
import {
  ToolCallResponse,
  ToolCallResponseStatus,
} from '../../../types/tool-call.types'
import { ConfirmModalOptions } from '../../modals/ConfirmModal'

import {
  CliForm,
  CliSection,
  GWSCLI_DOCS_URL,
  GWSCLI_SETUP_STEPS,
  buildDeleteCliConfirmOptions,
  formatCliTestError,
} from './CliSection'

const openedConfirmModals: ConfirmModalOptions[] = []

jest.mock('obsidian', () => ({
  FileSystemAdapter: class {},
  Notice: jest.fn(),
}))
jest.mock('../../common/ReactModal', () => ({
  ReactModal: class ReactModal {},
}))
jest.mock('../../modals/ConfirmModal', () => ({
  ConfirmModal: class ConfirmModal {
    constructor(
      _app: unknown,
      private options: ConfirmModalOptions,
    ) {}
    open() {
      openedConfirmModals.push(this.options)
    }
  },
}))
jest.mock('../../../contexts/settings-context', () => ({
  useSettings: jest.fn(),
}))
jest.mock('../../common/ObsidianSetting', () => ({
  ObsidianSetting: ({
    name,
    children,
  }: {
    name?: string
    children?: React.ReactNode
  }) => createElement('div', { 'data-setting-name': name }, children),
}))
jest.mock('../../common/ObsidianTextInput', () => ({
  ObsidianTextInput: ({ value }: { value: string }) =>
    createElement('input', { value, readOnly: true }),
}))
jest.mock('../../common/ObsidianTextArea', () => ({
  ObsidianTextArea: ({ value }: { value: string }) =>
    createElement('textarea', { value, readOnly: true }),
}))
jest.mock('../../common/ObsidianDropdown', () => ({
  ObsidianDropdown: ({ value }: { value: string }) =>
    createElement('select', { value, readOnly: true }),
}))
jest.mock('../../common/ObsidianButton', () => ({
  ObsidianButton: ({ text }: { text: string }) =>
    createElement('button', { type: 'button' }, text),
}))
jest.mock('../../common/ObsidianToggle', () => ({
  ObsidianToggle: ({ value }: { value: boolean }) =>
    createElement('input', {
      type: 'checkbox',
      checked: value,
      readOnly: true,
    }),
}))

const mockUseSettings = jest.mocked(useSettings)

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
  _listeners: Record<string, ((event: unknown) => void)[]> = {}

  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }

  get firstChild() {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): NodeShim | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[idx + 1] ?? null
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? ''
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this.childNodes = []
    if (value) {
      const text = new NodeShim(3, '#text')
      text.nodeValue = value
      text.ownerDocument = this.ownerDocument
      this.appendChild(text)
    }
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
    if (k === 'class') this.className = String(v)
  }

  getAttribute(k: string) {
    return this.attributes.get(k) ?? null
  }

  removeAttribute(k: string) {
    this.attributes.delete(k)
  }

  addEventListener(type: string, fn: (event: unknown) => void) {
    ;(this._listeners[type] ||= []).push(fn)
  }

  removeEventListener(type: string, fn: (event: unknown) => void) {
    if (!this._listeners[type]) return
    this._listeners[type] = this._listeners[type].filter((f) => f !== fn)
  }

  findAll(predicate: (node: NodeShim) => boolean): NodeShim[] {
    const matches: NodeShim[] = []
    if (predicate(this)) matches.push(this)
    for (const child of this.childNodes) {
      matches.push(...child.findAll(predicate))
    }
    return matches
  }

  click() {
    const reactPropsKey = Object.keys(this).find((key) =>
      key.startsWith('__reactProps$'),
    )
    const props = reactPropsKey
      ? (this as unknown as Record<string, Record<string, unknown>>)[
          reactPropsKey
        ]
      : undefined
    const onClick = props?.onClick
    if (typeof onClick === 'function') {
      ;(onClick as () => void)()
    }
  }
}

class DocumentShim extends NodeShim {
  documentElement: NodeShim
  body: NodeShim
  activeElement: NodeShim
  defaultView: unknown

  constructor() {
    super(9, '#document')
    this.documentElement = this.createElement('html')
    this.body = this.createElement('body')
    this.activeElement = this.body
    this.documentElement.appendChild(this.body)
    this.appendChild(this.documentElement)
  }

  createElement(tag: string) {
    const el = new NodeShim(1, tag.toUpperCase())
    el.tagName = tag.toUpperCase()
    el.ownerDocument = this
    return el
  }

  createElementNS(_ns: string, tag: string) {
    return this.createElement(tag)
  }

  createTextNode(text: string) {
    const node = new NodeShim(3, '#text')
    node.nodeValue = text
    node.ownerDocument = this
    return node
  }
}

function createDomEnv() {
  const doc = new DocumentShim()
  const win = {
    document: doc,
    Node: NodeShim,
    Element: NodeShim,
    HTMLElement: NodeShim,
    HTMLIFrameElement: class {},
    SVGElement: NodeShim,
    navigator: { userAgent: 'node' },
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  }
  doc.defaultView = win
  const prevWindow = (globalThis as Record<string, unknown>).window
  const prevDocument = (globalThis as Record<string, unknown>).document
  const prevActEnv = (globalThis as Record<string, unknown>)
    .IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as Record<string, unknown>).window = win
  ;(globalThis as Record<string, unknown>).document = doc
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  const container = doc.createElement('div')
  doc.body.appendChild(container)
  return {
    container,
    restore() {
      ;(globalThis as Record<string, unknown>).window = prevWindow
      ;(globalThis as Record<string, unknown>).document = prevDocument
      ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT =
        prevActEnv
    },
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('formatCliTestError', () => {
  it('formats timeout errors from CliResult JSON', () => {
    const raw = JSON.stringify({
      stdout: '',
      stderr: '',
      exitCode: null,
      signal: null,
      truncated: false,
      error: 'CLI timed out.',
    })
    expect(formatCliTestError(raw)).toBe('CLI timed out.')
  })

  it('formats stderr and non-zero exit code from CliResult JSON', () => {
    const raw = JSON.stringify({
      stdout: 'ignored stdout',
      stderr: '  Error: unknown flag --help\n',
      exitCode: 2,
      signal: null,
      truncated: false,
    })
    expect(formatCliTestError(raw)).toBe(
      'Exited with code 2.\nError: unknown flag --help',
    )
  })

  it('falls back to trimmed stdout when stderr is empty', () => {
    const raw = JSON.stringify({
      stdout: 'Usage: tool [options]\n',
      stderr: '   \n',
      exitCode: 1,
      signal: null,
      truncated: false,
    })
    expect(formatCliTestError(raw)).toBe(
      'Exited with code 1.\nUsage: tool [options]',
    )
  })

  it('includes signal and truncation note when present', () => {
    const raw = JSON.stringify({
      stdout: '',
      stderr: 'partial output\n',
      exitCode: null,
      signal: 'SIGKILL',
      truncated: true,
    })
    expect(formatCliTestError(raw)).toBe(
      'Terminated by signal SIGKILL.\npartial output\n(output truncated)',
    )
  })

  it('returns plain-text and non-CliResult strings unchanged', () => {
    expect(formatCliTestError('CLI selected a different vault.')).toBe(
      'CLI selected a different vault.',
    )
    expect(formatCliTestError('{"foo":"bar"}')).toBe('{"foo":"bar"}')
    expect(formatCliTestError('[1,2,3]')).toBe('[1,2,3]')
  })
})

describe('CliSection test cancellation and cleanup', () => {
  beforeEach(() => {
    openedConfirmModals.length = 0
  })

  function mountCliSection(
    connections: CliConnection[] = [DEFAULT_OBSIDIAN_CLI],
  ) {
    const env = createDomEnv()
    const settings = {
      ...smartComposerSettingsSchema.parse({}),
      cli: { connections },
    }
    const setSettings = jest.fn(
      async (
        updater:
          | typeof settings
          | ((current: typeof settings) => typeof settings),
      ) => {
        if (typeof updater === 'function') updater(settings)
      },
    )
    mockUseSettings.mockReturnValue({
      settings,
      setSettings,
      addSettingsChangeListener: jest.fn(),
    } as unknown as ReturnType<typeof useSettings>)

    const execute = jest.fn()
    const abortToolCall = jest.fn().mockReturnValue(true)
    const plugin = {
      toolManager: {
        cli: {
          disabled: false,
          execute,
          abortToolCall,
        },
      },
    } as unknown as SmartComposerPlugin
    const app = {} as App

    const root = createRoot(env.container as unknown as Element)
    act(() => {
      root.render(createElement(CliSection, { app, plugin }))
    })

    const findButton = (ariaLabel: string) =>
      env.container.findAll(
        (node) =>
          node.tagName === 'BUTTON' &&
          node.getAttribute('aria-label') === ariaLabel,
      )[0]

    return {
      env,
      root,
      execute,
      abortToolCall,
      setSettings,
      findButton,
      unmount: () => {
        act(() => {
          root.unmount()
        })
        env.restore()
      },
    }
  }

  it('swaps Play to Cancel while testing, aborts multi-step obsidian test, and clears status', async () => {
    const firstStep = createDeferred<ToolCallResponse>()
    const { env, execute, abortToolCall, findButton, unmount } =
      mountCliSection([DEFAULT_OBSIDIAN_CLI])
    execute.mockReturnValueOnce(firstStep.promise)

    try {
      const testButton = findButton('Test')
      expect(testButton).toBeDefined()

      act(() => {
        testButton.click()
      })

      expect(execute).toHaveBeenCalledTimes(1)
      const [executionId, request, approved, signal, testing] = execute.mock
        .calls[0] as [
        string,
        { cliId: string; args: string[] },
        undefined,
        AbortSignal,
        boolean,
      ]
      expect(typeof executionId).toBe('string')
      expect(request).toEqual({ cliId: 'obsidian', args: ['version'] })
      expect(approved).toBeUndefined()
      expect(signal).toBeInstanceOf(AbortSignal)
      expect(signal.aborted).toBe(false)
      expect(testing).toBe(true)

      const cancelButton = findButton('Cancel test')
      expect(cancelButton).toBeDefined()
      expect(findButton('Test')).toBeUndefined()
      expect(env.container.textContent).toContain('Testing...')

      act(() => {
        cancelButton.click()
      })

      expect(signal.aborted).toBe(true)
      expect(abortToolCall).toHaveBeenCalledWith(executionId)
      expect(findButton('Test')).toBeDefined()
      expect(findButton('Cancel test')).toBeUndefined()
      expect(env.container.textContent).toContain('Not tested')

      await act(async () => {
        firstStep.resolve({ status: ToolCallResponseStatus.Aborted })
        await Promise.resolve()
      })

      // Later obsidian test steps ('help', 'vault info=path') must not run.
      expect(execute).toHaveBeenCalledTimes(1)
      expect(env.container.textContent).not.toContain('Error')
    } finally {
      unmount()
    }
  })

  it('aborts active tests when CliSection unmounts', () => {
    const pending = createDeferred<ToolCallResponse>()
    const { execute, abortToolCall, findButton, unmount } = mountCliSection([
      DEFAULT_GWSCLI,
    ])
    execute.mockReturnValueOnce(pending.promise)

    act(() => {
      findButton('Test').click()
    })

    const [executionId, , , signal] = execute.mock.calls[0] as [
      string,
      unknown,
      unknown,
      AbortSignal,
    ]
    expect(signal.aborted).toBe(false)

    unmount()

    expect(signal.aborted).toBe(true)
    expect(abortToolCall).toHaveBeenCalledWith(executionId)
  })

  it('aborts active test before deleting a CLI connection', async () => {
    const pending = createDeferred<ToolCallResponse>()
    const { execute, abortToolCall, setSettings, findButton, unmount } =
      mountCliSection([DEFAULT_GWSCLI])
    execute.mockReturnValueOnce(pending.promise)

    try {
      act(() => {
        findButton('Test').click()
      })

      const [executionId, , , signal] = execute.mock.calls[0] as [
        string,
        unknown,
        unknown,
        AbortSignal,
      ]

      act(() => {
        findButton('Delete').click()
      })
      expect(openedConfirmModals).toHaveLength(1)

      await act(async () => {
        openedConfirmModals[0].onConfirm()
        await Promise.resolve()
      })

      expect(signal.aborted).toBe(true)
      expect(abortToolCall).toHaveBeenCalledWith(executionId)
      expect(setSettings).toHaveBeenCalledTimes(1)
    } finally {
      unmount()
    }
  })

  it('ignores late settlements from cancelled tests and displays formatted CLI errors', async () => {
    const firstRun = createDeferred<ToolCallResponse>()
    const secondRun = createDeferred<ToolCallResponse>()
    const { env, execute, findButton, unmount } = mountCliSection([
      DEFAULT_GWSCLI,
    ])
    execute
      .mockReturnValueOnce(firstRun.promise)
      .mockReturnValueOnce(secondRun.promise)

    try {
      act(() => {
        findButton('Test').click()
      })
      act(() => {
        findButton('Cancel test').click()
      })
      act(() => {
        findButton('Test').click()
      })

      // Late error from the cancelled first test must not clobber the restarted test.
      await act(async () => {
        firstRun.resolve({
          status: ToolCallResponseStatus.Error,
          error: 'late error from cancelled test',
        })
        await Promise.resolve()
      })
      expect(env.container.textContent).toContain('Testing...')
      expect(env.container.textContent).not.toContain(
        'late error from cancelled test',
      )

      await act(async () => {
        secondRun.resolve({
          status: ToolCallResponseStatus.Error,
          error: JSON.stringify({
            stdout: '',
            stderr: 'bad flag\n',
            exitCode: 2,
            signal: null,
            truncated: false,
          }),
        })
        await Promise.resolve()
      })

      const errorEl = env.container.findAll((node) =>
        node.className.includes('smtcmp-server-error-message'),
      )[0]
      expect(errorEl?.textContent).toBe('Exited with code 2.\nbad flag')
    } finally {
      unmount()
    }
  })
})

describe('CliSection confirmation options', () => {
  it('names the CLI connection and runs onConfirm only when confirmed', () => {
    const onConfirm = jest.fn()
    const options = buildDeleteCliConfirmOptions(
      { name: 'Obsidian CLI' },
      onConfirm,
    )

    expect(options.title).toBe('Delete CLI Connection')
    expect(options.ctaText).toBe('Delete')
    expect(options.message).toBe(
      'Are you sure you want to delete CLI connection "Obsidian CLI"?',
    )
    expect(onConfirm).not.toHaveBeenCalled()

    options.onConfirm()
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})

describe('CliForm Google Workspace setup guide', () => {
  const plugin = {} as SmartComposerPlugin

  it('renders PowerShell setup guide, docs link, commands, and copy buttons for gwscli', () => {
    const html = renderToStaticMarkup(
      createElement(CliForm, {
        plugin,
        connection: DEFAULT_GWSCLI,
        onClose: jest.fn(),
      }),
    )

    const escapeHtml = (value: string) =>
      value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/'/g, '&#x27;')

    expect(html).toContain('Setup (Windows PowerShell)')
    expect(html).toContain(GWSCLI_DOCS_URL)
    for (const step of GWSCLI_SETUP_STEPS) {
      for (const item of step.commands) {
        const escapedCommand = escapeHtml(item.command)
        expect(html).toContain(escapedCommand)
        expect(html).toContain(`aria-label="Copy command: ${escapedCommand}"`)
      }
    }
    expect(html).toContain('gwscli auth login --bundle=readonly')
    expect(html).toContain('gwscli auth login &lt;service&gt;')
    expect(html).toContain('gwscli auth status')
    expect(html).not.toContain('Fixed arguments')
    expect(html).not.toContain('Working folder')
  })

  it('does not render Google Workspace setup guide for obsidian or custom connections', () => {
    const obsidianHtml = renderToStaticMarkup(
      createElement(CliForm, {
        plugin,
        connection: DEFAULT_OBSIDIAN_CLI,
        onClose: jest.fn(),
      }),
    )
    const customHtml = renderToStaticMarkup(
      createElement(CliForm, {
        plugin,
        connection: {
          ...DEFAULT_OBSIDIAN_CLI,
          id: 'custom-cli',
          name: 'Custom CLI',
          preset: 'custom',
          command: 'mytool.exe',
          batchArgumentMode: 'forwarded',
        },
        onClose: jest.fn(),
      }),
    )

    expect(obsidianHtml).not.toContain('Setup (Windows PowerShell)')
    expect(obsidianHtml).not.toContain('install.ps1')
    expect(customHtml).not.toContain('Setup (Windows PowerShell)')
    expect(customHtml).not.toContain('install.ps1')
  })
})
