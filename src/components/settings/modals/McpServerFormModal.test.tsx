import { renderToStaticMarkup } from 'react-dom/server'

import SmartComposerPlugin from '../../../main'

import {
  McpServerFormComponent,
  serializeStructuredMcpParameters,
  validateRawMcpParameters,
} from './McpServerFormModal'

jest.mock('../../common/ReactModal', () => ({
  ReactModal: class {},
}))

jest.mock('../../common/ObsidianSetting', () => ({
  ObsidianSetting: ({
    name,
    children,
  }: {
    name?: string
    children?: React.ReactNode
  }) => (
    <div>
      {name && <label>{name}</label>}
      {children}
    </div>
  ),
}))

jest.mock('../../common/ObsidianTextInput', () => ({
  ObsidianTextInput: ({
    value,
    placeholder,
  }: {
    value: string
    placeholder?: string
  }) => <input value={value} placeholder={placeholder} readOnly />,
}))

jest.mock('../../common/ObsidianButton', () => ({
  ObsidianButton: ({ text }: { text: string }) => <button>{text}</button>,
}))

describe('McpServerFormModal', () => {
  it('shows no validation error on initial open and renders structured inputs', () => {
    const plugin = {
      settings: { mcp: { servers: [] } },
      setSettings: jest.fn(),
      getMcpManager: jest.fn(),
    } as unknown as SmartComposerPlugin

    const html = renderToStaticMarkup(
      <McpServerFormComponent plugin={plugin} onClose={jest.fn()} />,
    )

    expect(html).not.toContain('smtcmp-mcp-server-modal-validation--error')
    expect(html).not.toContain('Parameters are required')
    expect(html).not.toContain('Command is required')
    expect(html).toContain('Command')
    expect(html).toContain('Arguments')
    expect(html).toContain('Environment variables')
    expect(html).toContain('Edit raw JSON')
  })

  it('serializes structured command, args, and env to valid McpServerParameters', () => {
    expect(
      serializeStructuredMcpParameters({
        command: ' npx ',
        args: ['-y', ' @modelcontextprotocol/server-github ', ''],
        env: [
          { key: 'GITHUB_TOKEN', value: 'secret' },
          { key: '', value: '' },
        ],
      }),
    ).toEqual({
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_TOKEN: 'secret' },
    })
  })

  it('rejects empty command or missing env key in structured parameters', () => {
    expect(() =>
      serializeStructuredMcpParameters({ command: '   ', args: [], env: [] }),
    ).toThrow('Command is required')
    expect(() =>
      serializeStructuredMcpParameters({
        command: 'npx',
        args: [],
        env: [{ key: '  ', value: 'abc' }],
      }),
    ).toThrow('Environment variable name is required')
  })

  it('validates raw JSON parameters strictly', () => {
    expect(
      validateRawMcpParameters(
        JSON.stringify({ command: 'node', args: ['server.js'] }),
      ),
    ).toEqual({ command: 'node', args: ['server.js'] })
    expect(() => validateRawMcpParameters('')).toThrow(
      'Parameters are required',
    )
    expect(() => validateRawMcpParameters('{invalid')).toThrow(
      'Invalid JSON format',
    )
  })
})
