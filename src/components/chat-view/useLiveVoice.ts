import debounce from 'lodash.debounce'
import { Notice, TAbstractFile } from 'obsidian'
import {
  MutableRefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { v4 as uuidv4 } from 'uuid'

import { useApp } from '../../contexts/app-context'
import { useSettings } from '../../contexts/settings-context'
import { createLiveVoiceSession } from '../../core/live/liveVoiceService'
import {
  LiveVoiceDelegation,
  LiveVoiceNote,
  LiveVoiceSession,
  LiveVoiceStatus,
} from '../../core/live/liveVoiceTypes'
import {
  LLMAPIKeyInvalidException,
  LLMAPIKeyNotSetException,
  LLMBaseUrlNotSetException,
} from '../../core/llm/exception'
import { ChatSystemPromptConfig } from '../../database/json/chat/types'
import { ChatMessage, ChatToolMessage, ChatUserMessage } from '../../types/chat'
import { Mentionable } from '../../types/mentionable'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import {
  REQUEST_NOT_HEARD,
  getDelegatedRequestContext,
  getVoiceOutcome,
} from '../../utils/chat/liveVoiceInstructions'
import { PromptGenerator } from '../../utils/chat/promptGenerator'
import {
  getToolMessageState,
  isToolCallFinished,
} from '../../utils/chat/tool-calls'
import { readTFileContent } from '../../utils/obsidian'
import { ErrorModal } from '../modals/ErrorModal'

import { editorStateToPlainText } from './chat-input/utils/editor-state-to-plain-text'
import { plainTextToEditorState } from './chat-input/utils/plain-text-to-editor-state'
import { LiveVoicePanelRef } from './LiveVoicePanel'
import { QueryProgressState } from './QueryProgress'
import { UseChatStreamManager } from './useChatStreamManager'

// What the user said, by the id the session gives it
type UserUtterance = {
  messageId: string
  status: 'spoken' | 'answered' | 'delegated'
}

type LiveRun = {
  session?: LiveVoiceSession
  userUtterances: Map<string, UserUtterance>
  // What the voice says about a delegated request stays out of the chat, which
  // holds the answer of the chat model. An utterance keeps what applied when it
  // started, whatever comes in while it is spoken.
  isNextRelay: boolean
  // Kind of the utterance being spoken, undefined between utterances
  utterance?: 'answer' | 'relay'
}

// The request the chat model works on for Live voice
type LiveDelegation = {
  id: string | null // null once the session that asked is gone
  requestId: string
}

type UseLiveVoiceParams = {
  conversationId: string
  systemPromptConfig?: ChatSystemPromptConfig
  chatMessages: ChatMessage[]
  latestChatMessagesRef: MutableRefObject<ChatMessage[]>
  updateChatMessages: (
    updater: (messages: ChatMessage[]) => ChatMessage[],
  ) => void
  inputMentionables: Mentionable[]
  // Called with the input attachments a delegated request has sent
  onInputMentionablesSent: (mentionables: Mentionable[]) => void
  onQueryProgressChange: (queryProgress: QueryProgressState) => void
  promptGenerator: PromptGenerator
  submitChatMutation: UseChatStreamManager['submitChatMutation']
  abortActiveStreams: UseChatStreamManager['abortActiveStreams']
  isResponding: UseChatStreamManager['isResponding']
  autoScrollToBottom: () => void
}

const createUserMessage = (text: string): ChatUserMessage => ({
  role: 'user',
  id: uuidv4(),
  content: plainTextToEditorState(text),
  promptContent: text,
  mentionables: [],
})

const getMessagesAfter = (
  messages: ChatMessage[],
  id: string,
): ChatMessage[] => {
  const index = messages.findIndex((message) => message.id === id)
  return index === -1 ? [] : messages.slice(index + 1)
}

const describeToolCalls = (messages: ChatMessage[]): string =>
  messages
    .flatMap((message) => (message.role === 'tool' ? message.toolCalls : []))
    .map(
      ({ request, response }) =>
        `${request.name} ${(request.arguments ?? '').slice(0, 200)}: ${response.status}`,
    )
    .join('\n')

export function useLiveVoice(params: UseLiveVoiceParams) {
  const app = useApp()
  const { settings } = useSettings()
  const {
    chatMessages,
    latestChatMessagesRef,
    updateChatMessages,
    inputMentionables,
    autoScrollToBottom,
  } = params

  const [status, setStatus] = useState<LiveVoiceStatus>('idle')
  const [muted, setMuted] = useState(false)
  const [modelId, setModelId] = useState(settings.liveVoice.model)
  const [requestId, setRequestId] = useState<string | null>(null)
  const panelRef = useRef<LiveVoicePanelRef>(null)
  const runRef = useRef<LiveRun | null>(null)
  const delegationRef = useRef<LiveDelegation | null>(null)

  const readsCurrentFile =
    settings.chatOptions.includeCurrentFileContent &&
    inputMentionables.some((m) => m.type === 'current-file')
  // A session outlives the render it began in.
  const latestRef = useRef({ ...params, readsCurrentFile })
  latestRef.current = { ...params, readsCurrentFile }

  const addMessage = (message: ChatMessage) => {
    updateChatMessages((prev) => [...prev, message])
    requestAnimationFrame(autoScrollToBottom)
  }

  const setDelegation = useCallback((delegation: LiveDelegation | null) => {
    delegationRef.current = delegation
    setRequestId(delegation?.requestId ?? null)
    // The progress of reading the previous request's attachments no longer
    // applies.
    latestRef.current.onQueryProgressChange({ type: 'idle' })
  }, [])

  const closeRun = useCallback(() => {
    runRef.current = null
    if (delegationRef.current) delegationRef.current.id = null
    setStatus('idle')
    setMuted(false)
  }, [])

  /** Ends the session. The chat model still finishes a delegated request. */
  const stop = useCallback(() => {
    runRef.current?.session?.disconnect()
    closeRun()
  }, [closeRun])

  /** Ends the session and lets go of its request. */
  const end = useCallback(() => {
    stop()
    if (delegationRef.current) setDelegation(null)
  }, [stop, setDelegation])

  const report = (
    delegation: LiveDelegation,
    text: string,
    isFinal: boolean,
  ) => {
    if (isFinal) setDelegation(null)
    if (!runRef.current || delegation.id === null) return
    runRef.current.isNextRelay = true
    runRef.current.session?.answerDelegation(delegation.id, text, isFinal)
  }

  const reportStoppedTools = (delegation: LiveDelegation) =>
    report(
      delegation,
      `The request stopped because a tool call was not allowed or was stopped. Its tool calls:\n${describeToolCalls(
        getMessagesAfter(latestChatMessagesRef.current, delegation.requestId),
      )}`,
      true,
    )

  const generate = async (
    delegation: LiveDelegation,
    messages: ChatMessage[],
  ): Promise<void> => {
    const { submitChatMutation, conversationId, systemPromptConfig } =
      latestRef.current
    let response: ChatMessage[]
    try {
      response = await submitChatMutation.mutateAsync({
        chatMessages: messages,
        conversationId,
        systemPromptConfig,
      })
    } catch (error) {
      if (delegationRef.current !== delegation) return
      const reason = error instanceof Error ? error.message : String(error)
      report(delegation, `The request failed: ${reason}`, true)
      return
    }
    if (delegationRef.current !== delegation) return
    const last = response.at(-1)
    if (!last) {
      report(delegation, 'The user stopped the request.', true)
      return
    }
    if (last.role !== 'tool') {
      const outcome =
        last.role === 'assistant' ? getVoiceOutcome(last.content) : ''
      report(
        delegation,
        outcome ? outcome : 'The request ended without an answer.',
        true,
      )
      return
    }
    if (getToolMessageState(last) === 'complete') {
      report(
        delegation,
        'A tool call finished, but the request stopped at the auto-iteration limit before an answer. Ask whether to continue.',
        true,
      )
      return
    }

    // The other tool calls are answered in the chat.
    const current = latestChatMessagesRef.current.find(
      (message): message is ChatToolMessage =>
        message.id === last.id && message.role === 'tool',
    )
    if (!current) return
    switch (getToolMessageState(current)) {
      case 'pending':
        report(
          delegation,
          'The next step waits for the user to allow it in the chat.',
          false,
        )
        break
      case 'rejected':
        reportStoppedTools(delegation)
        break
      // An allowed call still runs, or the request went on from the calls.
    }
  }

  /**
   * Goes on with a delegated request after the user answered its approvals.
   * Returns whether the tool message belongs to it.
   */
  const handleToolMessage = (
    message: ChatToolMessage,
    continuation: ChatMessage[] | null,
  ): boolean => {
    const delegation = delegationRef.current
    if (
      !delegation ||
      !getMessagesAfter(
        latestChatMessagesRef.current,
        delegation.requestId,
      ).some((m) => m.id === message.id)
    ) {
      return false
    }
    if (continuation) {
      void generate(delegation, continuation)
    } else if (getToolMessageState(message) === 'rejected') {
      reportStoppedTools(delegation)
    }
    return true
  }

  const prepareDelegatedRequest = (
    run: LiveRun,
    { utteranceId, request: requestText }: LiveVoiceDelegation,
  ) => {
    const utterance = run.userUtterances.get(utteranceId)
    // Reuse the transcript unless it was already answered and the model
    // supplied a separate request.
    let spoken: ChatUserMessage | undefined
    if (
      utterance?.status === 'spoken' ||
      (utterance?.status === 'answered' && !requestText)
    ) {
      spoken = latestChatMessagesRef.current.find(
        (message): message is ChatUserMessage =>
          message.id === utterance.messageId && message.role === 'user',
      )
    }
    let text = requestText
    if (!text && spoken?.content) {
      text = editorStateToPlainText(spoken.content)
    }
    if (!text) return

    if (utterance && spoken) {
      const { liveVoice: _, ...request } = spoken
      utterance.status = 'delegated'
      updateChatMessages((prev) =>
        prev.map((message) => (message.id === request.id ? request : message)),
      )
      return { request, text }
    }

    const request = createUserMessage(text)
    // Its transcript can still come.
    if (!utterance) {
      run.userUtterances.set(utteranceId, {
        messageId: request.id,
        status: 'delegated',
      })
    }
    addMessage(request)
    return { request, text }
  }

  const delegate = async (run: LiveRun, call: LiveVoiceDelegation) => {
    run.isNextRelay = true
    // The voice may already be saying that it is on it.
    if (run.utterance === 'answer') run.utterance = 'relay'

    const prepared = prepareDelegatedRequest(run, call)
    if (!prepared) {
      run.session?.answerDelegation(call.id, REQUEST_NOT_HEARD, true)
      return
    }
    const { request, text } = prepared

    // The request takes over from what the chat model was doing, as a typed
    // message does.
    const interruptsRequest =
      delegationRef.current !== null ||
      latestRef.current.isResponding() ||
      latestChatMessagesRef.current.some(
        (message) =>
          message.role === 'tool' &&
          message.toolCalls.some(
            ({ response }) => !isToolCallFinished(response),
          ),
      )
    latestRef.current.abortActiveStreams({ withdrawApprovals: true })
    const delegation: LiveDelegation = { id: call.id, requestId: request.id }
    setDelegation(delegation)

    // The attachments in the chat input go with the request, as they would
    // with a typed message.
    const mentionables = latestRef.current.inputMentionables
    let compiled: Awaited<ReturnType<PromptGenerator['compileUserMessage']>>
    try {
      const messages = latestChatMessagesRef.current
      compiled = await latestRef.current.promptGenerator.compileUserMessage({
        message: {
          ...request,
          content: plainTextToEditorState(text),
          mentionables,
        },
        previousMessages: messages.slice(
          0,
          messages.findIndex((message) => message.id === request.id),
        ),
        onQueryProgressChange: (state) => {
          if (delegationRef.current === delegation) {
            latestRef.current.onQueryProgressChange(state)
          }
        },
      })
    } catch (error) {
      if (delegationRef.current !== delegation) return
      const reason = error instanceof Error ? error.message : String(error)
      report(delegation, `The request failed: ${reason}`, true)
      return
    }
    // Reading the mentioned content takes a moment, in which the user can send
    // a message or open another chat.
    if (delegationRef.current !== delegation) return
    latestRef.current.onInputMentionablesSent(mentionables)

    const context = getDelegatedRequestContext(interruptsRequest)
    const promptContent: ChatUserMessage['promptContent'] = Array.isArray(
      compiled.promptContent,
    )
      ? [...compiled.promptContent, { type: 'text', text: context }]
      : `${compiled.promptContent ?? ''}\n\n${context}`

    updateChatMessages((prev) =>
      prev.map((message) => {
        if (message.id !== request.id || message.role !== 'user') return message
        // Keep any edits made while the attachments were being read.
        return {
          ...message,
          ...compiled,
          promptContent,
          mentionables:
            message.mentionables === request.mentionables
              ? mentionables
              : message.mentionables,
        }
      }),
    )
    const messages = latestChatMessagesRef.current
    const index = messages.findIndex((message) => message.id === request.id)
    if (index === -1) return
    await generate(delegation, [
      ...messages.slice(0, index),
      { ...request, ...compiled, promptContent, mentionables },
    ])
  }

  const readCurrentNote = useCallback(async (): Promise<
    LiveVoiceNote | undefined
  > => {
    const file = app.workspace.getActiveFile()
    if (!latestRef.current.readsCurrentFile || file?.extension !== 'md') {
      return undefined
    }
    return { path: file.path, content: await readTFileContent(file, app) }
  }, [app])

  const handleUserTranscript = (
    run: LiveRun,
    utteranceId: string,
    text: string,
    isFinal: boolean,
  ) => {
    panelRef.current?.setCaption('user', isFinal ? '' : text)
    const utterance = run.userUtterances.get(utteranceId)
    if (!isFinal) {
      // The user goes on talking, so the voice answers next.
      if (utterance?.status !== 'delegated') run.isNextRelay = false
      return
    }

    if (!utterance) {
      const message: ChatUserMessage = {
        ...createUserMessage(text),
        liveVoice: true,
      }
      run.userUtterances.set(utteranceId, {
        messageId: message.id,
        status: 'spoken',
      })
      addMessage(message)
      return
    }

    // A late transcript updates the text shown in the chat. A delegated
    // request keeps the prompt that was already sent to the chat model.
    updateChatMessages((prev) =>
      prev.map((message) => {
        if (message.id !== utterance.messageId || message.role !== 'user') {
          return message
        }
        return {
          ...message,
          content: plainTextToEditorState(text),
          promptContent:
            utterance.status === 'delegated' ? message.promptContent : text,
        }
      }),
    )
  }

  const handleAssistantTranscript = (
    run: LiveRun,
    text: string,
    isFinal: boolean,
  ) => {
    panelRef.current?.setCaption('assistant', isFinal ? '' : text)
    if (!run.utterance) {
      run.utterance = run.isNextRelay ? 'relay' : 'answer'
    }
    if (!isFinal) return
    const utterance = run.utterance
    run.utterance = undefined
    if (utterance === 'relay' || !text) return
    run.userUtterances.forEach((userUtterance) => {
      if (userUtterance.status === 'spoken') {
        userUtterance.status = 'answered'
      }
    })
    addMessage({
      role: 'assistant',
      id: uuidv4(),
      content: text,
      liveVoice: true,
    })
  }

  const start = async () => {
    const run: LiveRun = { userUtterances: new Map(), isNextRelay: false }
    runRef.current = run
    setModelId(settings.liveVoice.model)
    setStatus('connecting')

    try {
      const session = await createLiveVoiceSession({
        settings,
        messages: latestChatMessagesRef.current,
        readCurrentNote,
        callbacks: {
          onStatusChange: setStatus,
          onUserTranscript: (utteranceId, text, isFinal) =>
            handleUserTranscript(run, utteranceId, text, isFinal),
          onAssistantTranscript: (text, isFinal) =>
            handleAssistantTranscript(run, text, isFinal),
          onDelegation: (delegation) => void delegate(run, delegation),
          onError: (error) => {
            console.error('Live voice session error:', error)
            new Notice(`Live voice error: ${error.message}`, 8000)
          },
          onClose: closeRun,
        },
      })
      // Stopped while the note was read
      if (runRef.current !== run) return
      run.session = session
      await session.connect()
    } catch (error) {
      // A request can still fail after the user stopped connecting.
      if (runRef.current !== run) return
      closeRun()
      if (
        error instanceof LLMAPIKeyNotSetException ||
        error instanceof LLMAPIKeyInvalidException ||
        error instanceof LLMBaseUrlNotSetException
      ) {
        new ErrorModal(app, 'Error', error.message, error.rawError?.message, {
          showSettingsButton: true,
        }).open()
        return
      }
      console.error('Failed to start Live voice', error)
      new Notice(
        `Failed to start Live voice: ${error instanceof Error ? error.message : String(error)}`,
        8000,
      )
    }
  }

  // Keeps the session on the open note while it is edited or another note is
  // opened.
  const isActive = status !== 'idle'
  useEffect(() => {
    if (!isActive) return
    const syncNote = debounce(async () => {
      const session = runRef.current?.session
      if (!session?.updateNote) return
      session.updateNote(await readCurrentNote())
    }, 500)
    void syncNote()
    if (!readsCurrentFile) return () => syncNote.cancel()
    const syncIfOpen = (file: TAbstractFile | null) => {
      if (file && file === app.workspace.getActiveFile()) void syncNote()
    }
    const workspaceRefs = [
      app.workspace.on('editor-change', (_editor, info) =>
        syncIfOpen(info.file),
      ),
      app.workspace.on('file-open', () => void syncNote()),
    ]
    const modifyRef = app.vault.on('modify', syncIfOpen)
    return () => {
      syncNote.cancel()
      workspaceRefs.forEach((ref) => app.workspace.offref(ref))
      app.vault.offref(modifyRef)
    }
  }, [app, isActive, readsCurrentFile, readCurrentNote])

  const activity = useMemo(() => {
    if (!requestId) return null
    return getMessagesAfter(chatMessages, requestId).some(
      (message) =>
        message.role === 'tool' &&
        message.toolCalls.some(
          ({ response }) =>
            response.status === ToolCallResponseStatus.PendingApproval,
        ),
    )
      ? 'approval'
      : 'working'
  }, [chatMessages, requestId])

  return {
    isActive,
    end,
    handleToolMessage,
    toggle: () => (runRef.current ? stop() : void start()),
    panelProps: {
      ref: panelRef,
      modelId,
      status,
      activity,
      muted,
      onToggleMute: () => {
        runRef.current?.session?.setMuted(!muted)
        setMuted(!muted)
      },
      onStop: stop,
    },
  } as const
}
