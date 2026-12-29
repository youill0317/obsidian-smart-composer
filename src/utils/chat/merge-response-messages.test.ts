import { plainTextToEditorState } from '../../components/chat-view/chat-input/utils/plain-text-to-editor-state'
import {
  ChatAssistantMessage,
  ChatMessage,
  ChatUserMessage,
} from '../../types/chat'
import {
  ToolCallResponseStatus as Status,
  ToolCallResponse,
} from '../../types/tool-call.types'

import {
  getContinuation,
  mergeCompiledMessages,
  mergeResponseMessages,
} from './merge-response-messages'

const assistant = (id: string, content = id): ChatAssistantMessage => ({
  role: 'assistant',
  id,
  content,
})

const spoken = (id: string): ChatMessage => ({
  role: 'user',
  id,
  content: null,
  promptContent: id,
  mentionables: [],
  liveVoice: true,
})

const tool = (...responses: ToolCallResponse[]): ChatMessage => ({
  role: 'tool',
  id: 'tool',
  toolCalls: responses.map((response, index) => ({
    request: { id: String(index), name: 'server__tool' },
    response,
  })),
})

const success: ToolCallResponse = {
  status: Status.Success,
  data: { type: 'text', text: 'done' },
}

it('keeps edits made while compiling a prompt out of the submitted request', () => {
  const submitted: ChatUserMessage = {
    role: 'user',
    id: 'question',
    content: plainTextToEditorState('Original'),
    mentionables: [{ type: 'vault' }],
    promptContent: null,
  }
  const edited = {
    ...submitted,
    content: plainTextToEditorState('Edited'),
    mentionables: [],
  }
  const compiled = {
    ...submitted,
    promptContent: 'Original with search results',
  }
  const result = mergeCompiledMessages([edited], [compiled])

  expect(result.chatMessages).toEqual([
    { ...edited, promptContent: compiled.promptContent },
  ])
  expect(result.requestMessages).toEqual([compiled])
})

it('keeps intervening voice turns when a chat response streams in', () => {
  const voice = spoken('voice')
  const request = assistant('request')
  const response = [assistant('r1', 'updated'), assistant('r2')]
  const merged = mergeResponseMessages(
    [request, assistant('r1', 'old'), voice],
    request.id,
    response,
  )
  expect(merged).toEqual([request, ...response, voice])
})

it('preserves approvals and cancellations when a stale tool update arrives', () => {
  const request = assistant('request')
  const current = tool({ status: Status.Running }, { status: Status.Aborted })
  const stale = tool({ status: Status.PendingApproval }, success)
  expect(
    mergeResponseMessages([request, current], request.id, [stale]),
  ).toEqual([request, current])
})

it('resumes only the current request after all tool approvals are resolved', () => {
  const done = tool(success)
  const pending = tool(success, { status: Status.PendingApproval })
  expect(getContinuation([done, spoken('voice')], done.id)).toEqual([done])
  expect(getContinuation([pending], pending.id)).toBeNull()
  expect(getContinuation([done, assistant('next')], done.id)).toBeNull()
})

it('updates a continued partial assistant in place across repeated continuations and splices subsequent tool and assistant messages after it', () => {
  const partial = assistant('a1', '<smtcmp_block>part1')
  const voice = spoken('voice')
  const continued = assistant('a1', '<smtcmp_block>part1part2')

  const afterFirstContinue = mergeResponseMessages(
    [partial, voice],
    partial.id,
    [continued],
  )
  expect(afterFirstContinue).toEqual([continued, voice])

  const finalized = assistant('a1', '<smtcmp_block>part1part2</smtcmp_block>')
  const toolMessage = tool(success)
  const followUp = assistant('a2', 'Done')

  const afterSecondContinue = mergeResponseMessages(
    afterFirstContinue ?? [],
    partial.id,
    [finalized, toolMessage, followUp],
  )
  expect(afterSecondContinue).toEqual([finalized, toolMessage, followUp, voice])
})
