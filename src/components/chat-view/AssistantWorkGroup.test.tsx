import { renderToStaticMarkup } from 'react-dom/server'

import { CLI_TOOL_NAME } from '../../types/cli.types'
import {
  ToolCallRequest,
  ToolCallResponse,
  ToolCallResponseStatus,
} from '../../types/tool-call.types'

import AssistantWorkGroup, { WorkEntry } from './AssistantWorkGroup'

jest.mock('clsx', () => {
  const actual = jest.requireActual<typeof import('clsx')>('clsx')
  return {
    __esModule: true,
    default: actual.clsx,
    clsx: actual.clsx,
  }
})

jest.mock('../../contexts/settings-context', () => ({
  useSettings: jest.fn(() => ({
    settings: { mcp: { servers: [] } },
    setSettings: jest.fn(),
  })),
}))

jest.mock('../../contexts/tools-context', () => ({
  useTools: jest.fn(() => ({
    callTool: jest.fn(),
    allowToolForConversation: jest.fn(),
    abortToolCall: jest.fn(),
  })),
}))

jest.mock('./ObsidianMarkdown', () => ({
  ObsidianCodeBlock: () => null,
}))

jest.mock('./AssistantMessageReasoning', () => ({
  __esModule: true,
  default: ({ reasoning }: { reasoning: string }) => (
    <div data-testid="reasoning">{reasoning}</div>
  ),
}))

const createReasoningEntry = (id: string, reasoning: string): WorkEntry => ({
  type: 'reasoning',
  message: {
    role: 'assistant',
    id,
    content: '',
    reasoning,
  },
})

const createToolEntry = (
  id: string,
  toolCalls: { request: ToolCallRequest; response: ToolCallResponse }[],
): WorkEntry => ({
  type: 'tool',
  message: {
    role: 'tool',
    id,
    toolCalls,
  },
})

const renderGroup = (entries: WorkEntry[]) =>
  renderToStaticMarkup(
    <AssistantWorkGroup
      entries={entries}
      conversationId="conv-1"
      onToolCallUpdate={jest.fn()}
      isActive={true}
    />,
  )

describe('AssistantWorkGroup', () => {
  it('shows CLI description in collapsed header and keeps running tool entry with Abort button visible', () => {
    const html = renderGroup([
      createReasoningEntry('r-1', 'Thinking about vault search'),
      createToolEntry('t-1', [
        {
          request: {
            id: 'call-1',
            name: CLI_TOOL_NAME,
            arguments: JSON.stringify({
              cliId: 'obsidian',
              args: ['search', 'query=roadmap'],
              description: 'Search vault notes for roadmap',
            }),
          },
          response: { status: ToolCallResponseStatus.Running },
        },
      ]),
    ])

    expect(html).toContain('Running Search vault notes for roadmap')
    expect(html).not.toContain(CLI_TOOL_NAME)
    // Panel is visible while a tool is running
    expect(html).toMatch(/<div id="[^"]+" class="smtcmp-work-group-content">/)
    // Reasoning entry stays hidden while collapsed
    expect(html).toContain(
      '<div hidden=""><div data-testid="reasoning">Thinking about vault search</div></div>',
    )
    // Running tool entry stays visible with Abort button
    expect(html).toContain('<div><div class="smtcmp-toolcall-container">')
    expect(html).toContain('<button>Abort</button>')
  })

  it.each([
    ['missing arguments', undefined],
    ['malformed JSON', '{bad-json'],
    [
      'blank description',
      JSON.stringify({ cliId: 'obsidian', args: [], description: '  ' }),
    ],
  ])(
    'falls back to CLI command in group and tool headers when CLI request has %s',
    (_label, args) => {
      const html = renderGroup([
        createReasoningEntry('r-1', 'Checking CLI'),
        createToolEntry('t-1', [
          {
            request: {
              id: 'call-1',
              name: CLI_TOOL_NAME,
              arguments: args,
            },
            response: { status: ToolCallResponseStatus.Running },
          },
        ]),
      ])

      expect(html).toContain('Running CLI command')
      expect(html).toContain('<span>CLI command</span>')
      expect(html).not.toContain(CLI_TOOL_NAME)
      expect(html).toContain('<button>Abort</button>')
    },
  )

  it('formats MCP running tool names as server:tool', () => {
    const html = renderGroup([
      createReasoningEntry('r-1', 'Reading note'),
      createToolEntry('t-1', [
        {
          request: {
            id: 'call-1',
            name: 'filesystem__read_file',
            arguments: '{"path":"README.md"}',
          },
          response: { status: ToolCallResponseStatus.Running },
        },
      ]),
    ])

    expect(html).toContain('Running filesystem:read_file')
    expect(html).toContain('<button>Abort</button>')
  })

  it('keeps a multi-call tool entry visible while any call is running and folds it back once finished or aborted', () => {
    const runningHtml = renderGroup([
      createToolEntry('t-1', [
        {
          request: {
            id: 'call-1',
            name: CLI_TOOL_NAME,
            arguments: JSON.stringify({ description: 'First step' }),
          },
          response: {
            status: ToolCallResponseStatus.Success,
            data: { type: 'text', text: 'ok' },
          },
        },
        {
          request: {
            id: 'call-2',
            name: CLI_TOOL_NAME,
            arguments: JSON.stringify({ description: 'Second step' }),
          },
          response: { status: ToolCallResponseStatus.Running },
        },
      ]),
    ])

    expect(runningHtml).toContain('Running Second step')
    expect(runningHtml).toMatch(
      /<div id="[^"]+" class="smtcmp-work-group-content">/,
    )
    expect(runningHtml).toContain(
      '<div><div class="smtcmp-toolcall-container">',
    )
    expect(runningHtml).toContain('<button>Abort</button>')

    const finishedResponses: ToolCallResponse[] = [
      {
        status: ToolCallResponseStatus.Success,
        data: { type: 'text', text: 'done' },
      },
      { status: ToolCallResponseStatus.Aborted },
      { status: ToolCallResponseStatus.Error, error: 'failed' },
      { status: ToolCallResponseStatus.Rejected },
    ]

    for (const finalResponse of finishedResponses) {
      const foldedHtml = renderGroup([
        createToolEntry('t-1', [
          {
            request: {
              id: 'call-1',
              name: CLI_TOOL_NAME,
              arguments: JSON.stringify({ description: 'First step' }),
            },
            response: {
              status: ToolCallResponseStatus.Success,
              data: { type: 'text', text: 'ok' },
            },
          },
          {
            request: {
              id: 'call-2',
              name: CLI_TOOL_NAME,
              arguments: JSON.stringify({ description: 'Second step' }),
            },
            response: finalResponse,
          },
        ]),
      ])

      expect(foldedHtml).toMatch(
        /<div id="[^"]+" class="smtcmp-work-group-content" hidden="">/,
      )
      expect(foldedHtml).toContain(
        '<div hidden=""><div class="smtcmp-toolcall-container">',
      )
      expect(foldedHtml).not.toContain('<button>Abort</button>')
    }
  })

  it('keeps PendingApproval entries visible while collapsed', () => {
    const html = renderGroup([
      createReasoningEntry('r-1', 'Preparing command'),
      createToolEntry('t-1', [
        {
          request: {
            id: 'call-1',
            name: CLI_TOOL_NAME,
            arguments: JSON.stringify({ description: 'Create daily note' }),
          },
          response: { status: ToolCallResponseStatus.PendingApproval },
        },
      ]),
    ])

    expect(html).toContain('Waiting for approval')
    expect(html).toMatch(/<div id="[^"]+" class="smtcmp-work-group-content">/)
    expect(html).toContain('<div><div class="smtcmp-toolcall-container">')
    expect(html).toContain('<button>Allow</button>')
    expect(html).toContain('<button>Reject</button>')
  })
})
