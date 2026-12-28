import { Notice } from 'obsidian'
import {
  MutableRefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { useApp } from '../../contexts/app-context'
import { useSettings } from '../../contexts/settings-context'
import { useTools } from '../../contexts/tools-context'
import { LLMModelNotFoundException } from '../../core/llm/exception'
import { getChatModelClient } from '../../core/llm/manager'
import { ChatMessage } from '../../types/chat'
import { ToolCallResponseStatus } from '../../types/tool-call.types'
import {
  getContinuation,
  mergeResponseMessages,
} from '../../utils/chat/merge-response-messages'
import { PromptGenerator } from '../../utils/chat/promptGenerator'
import {
  AutoCompactionProgress,
  ResponseGenerator,
} from '../../utils/chat/responseGenerator'
import {
  getToolCallExecutionId,
  getToolMessageState,
} from '../../utils/chat/tool-calls'
import { ClassifiedError } from '../../utils/diagnostics/error-classifier'

import { reportChatError } from './chatErrorReporting'

export type SubmitChatVariables = {
  chatMessages: ChatMessage[]
  conversationId: string
}

type UseChatStreamManagerParams = {
  setChatMessages: (updater: (messages: ChatMessage[]) => ChatMessage[]) => void
  latestChatMessagesRef: MutableRefObject<ChatMessage[]>
  autoScrollToBottom: () => void
  promptGenerator: PromptGenerator
  onStreamError?: (
    classified: ClassifiedError,
    variables: SubmitChatVariables,
  ) => void
  onAutoCompactionStateChange?: (state: AutoCompactionProgress | null) => void
  onAutoCompactionFallback?: (error: unknown) => void
}

type AbortOptions = {
  // Also takes back approvals nobody has answered yet
  withdrawApprovals?: boolean
}

export type SubmitChatMutation = {
  mutate: (variables: SubmitChatVariables) => void
  mutateAsync: (variables: SubmitChatVariables) => Promise<ChatMessage[]>
  isPending: boolean
  submittedAt: number
}

export type UseChatStreamManager = {
  /** Returns the generation of the request that takes over. */
  abortActiveStreams: (options?: AbortOptions) => number
  stopActiveStreams: () => void
  isRequestCurrent: (requestGeneration: number) => boolean
  /** Whether the current request is still answered. */
  isResponding: () => boolean
  submitChatMutation: SubmitChatMutation
}

export function useChatStreamManager({
  setChatMessages,
  latestChatMessagesRef,
  autoScrollToBottom,
  promptGenerator,
  onStreamError,
  onAutoCompactionStateChange,
  onAutoCompactionFallback,
}: UseChatStreamManagerParams): UseChatStreamManager {
  const app = useApp()
  const { settings, setSettings } = useSettings()
  const toolManager = useTools()

  const activeStreamAbortControllersRef = useRef<AbortController[]>([])
  // Bumped when streams are superseded (new request, conversation switch, Live
  // voice): updates from older streams and prompts still compiling are dropped.
  // Stop does not bump it, so a stopped stream still reports its last tools.
  const requestGenerationRef = useRef(0)
  // Generation of the request being answered, until its response ends
  const respondingGenerationRef = useRef<number | null>(null)

  const isRequestCurrent = useCallback(
    (requestGeneration: number) =>
      requestGeneration === requestGenerationRef.current,
    [],
  )

  const isResponding = useCallback(
    () => respondingGenerationRef.current === requestGenerationRef.current,
    [],
  )

  const abortStreams = useCallback(() => {
    for (const abortController of activeStreamAbortControllersRef.current) {
      abortController.abort()
    }
    activeStreamAbortControllersRef.current = []
  }, [])

  const abortToolCalls = useCallback(
    ({ withdrawApprovals }: AbortOptions = {}) => {
      const statuses = [
        ToolCallResponseStatus.Running,
        ...(withdrawApprovals ? [ToolCallResponseStatus.PendingApproval] : []),
      ]
      setChatMessages((messages) =>
        messages.map((message) => {
          if (
            message.role !== 'tool' ||
            !message.toolCalls.some((call) =>
              statuses.includes(call.response.status),
            )
          ) {
            return message
          }
          return {
            ...message,
            toolCalls: message.toolCalls.map((call) => {
              if (!statuses.includes(call.response.status)) return call
              void toolManager.abortToolCall(
                getToolCallExecutionId(message.id, call.request.id),
              )
              return {
                ...call,
                response: { status: ToolCallResponseStatus.Aborted },
              }
            }),
          }
        }),
      )
    },
    [setChatMessages, toolManager],
  )

  const stopActiveStreams = useCallback(() => {
    abortStreams()
    abortToolCalls()
  }, [abortStreams, abortToolCalls])

  const abortActiveStreams = useCallback(
    (options?: AbortOptions) => {
      abortStreams()
      abortToolCalls(options)
      return ++requestGenerationRef.current
    },
    [abortStreams, abortToolCalls],
  )

  useEffect(
    () => () => {
      abortActiveStreams()
    },
    [abortActiveStreams],
  )

  const { providerClient, model } = useMemo(() => {
    try {
      return getChatModelClient({
        modelId: settings.chatModelId,
        settings,
        setSettings,
      })
    } catch (error) {
      if (error instanceof LLMModelNotFoundException) {
        if (settings.chatModels.length === 0) {
          throw error
        }
        // Fallback to the first chat model if the selected chat model is not found
        const firstChatModel = settings.chatModels[0]
        setSettings((current) => ({
          ...current,
          chatModelId: firstChatModel.id,
          chatModels: current.chatModels.map((model) =>
            model.id === firstChatModel.id
              ? {
                  ...model,
                  enable: true,
                }
              : model,
          ),
        }))
        return getChatModelClient({
          modelId: firstChatModel.id,
          settings,
          setSettings,
        })
      }
      throw error
    }
  }, [settings, setSettings])

  const [isPending, setIsPending] = useState(false)
  const [submittedAt, setSubmittedAt] = useState(0)
  const submissionIdRef = useRef(0)
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const mutateAsync = useCallback(
    async (variables: SubmitChatVariables): Promise<ChatMessage[]> => {
      const { chatMessages, conversationId } = variables
      const submissionId = ++submissionIdRef.current
      if (isMountedRef.current) {
        setIsPending(true)
        setSubmittedAt(Date.now())
      }

      try {
        if (chatMessages.length === 0) return []

        abortStreams()
        const requestGeneration = ++requestGenerationRef.current
        respondingGenerationRef.current = requestGeneration
        const abortController = new AbortController()
        activeStreamAbortControllersRef.current.push(abortController)

        try {
          let messages = chatMessages
          for (;;) {
            const lastMessage = messages[messages.length - 1]
            const responseGenerator = new ResponseGenerator({
              providerClient,
              model,
              messages,
              conversationId,
              enableTools: settings.chatOptions.enableTools,
              enableAutoCompaction: settings.chatOptions.enableAutoCompaction,
              maxAutoIterations: settings.chatOptions.maxAutoIterations,
              promptGenerator,
              toolManager,
              abortSignal: abortController.signal,
              onCompactionStateChange: (state) => {
                if (isRequestCurrent(requestGeneration)) {
                  onAutoCompactionStateChange?.(state)
                }
              },
              onCompactionFallback: (error) => {
                if (isRequestCurrent(requestGeneration)) {
                  onAutoCompactionFallback?.(error)
                }
              },
            })

            let response: ChatMessage[] = []
            const unsubscribeResponseGenerator = responseGenerator.subscribe(
              (responseMessages) => {
                response = responseMessages
                if (!isRequestCurrent(requestGeneration)) return
                setChatMessages((prevChatMessages) => {
                  const nextChatMessages = mergeResponseMessages(
                    prevChatMessages,
                    lastMessage.id,
                    responseMessages,
                  )
                  if (!nextChatMessages) {
                    // The last message no longer exists in the chat history.
                    // This likely means a new message was submitted while this stream was running.
                    // Abort this stream and keep the current chat history.
                    abortController.abort()
                    return prevChatMessages
                  }
                  return nextChatMessages
                })
                autoScrollToBottom()
              },
            )
            try {
              await responseGenerator.run()
            } finally {
              unsubscribeResponseGenerator()
            }
            if (abortController.signal.aborted) return []

            // The user can answer the approvals of the last tool calls before
            // the other calls end. The response goes on from them then.
            const toolMessage = response[response.length - 1]
            const continuation =
              toolMessage?.role === 'tool' &&
              getToolMessageState(toolMessage) !== 'complete'
                ? getContinuation(latestChatMessagesRef.current, toolMessage.id)
                : null
            if (!continuation) return response
            messages = continuation
          }
        } catch (error) {
          // Ignore AbortError
          if (error instanceof Error && error.name === 'AbortError') {
            return []
          }
          throw error
        } finally {
          if (isRequestCurrent(requestGeneration)) {
            onAutoCompactionStateChange?.(null)
          }
          if (respondingGenerationRef.current === requestGeneration) {
            respondingGenerationRef.current = null
          }
          activeStreamAbortControllersRef.current =
            activeStreamAbortControllersRef.current.filter(
              (controller) => controller !== abortController,
            )
        }
      } catch (error) {
        reportChatError({
          app,
          settings,
          error,
          source: 'chat',
          modelId: model.id,
          providerType: model.providerType,
          logMessage: 'Failed to generate response',
          onNonAuthError: (classified) => {
            if (onStreamError) {
              onStreamError(classified, variables)
            } else {
              new Notice(error instanceof Error ? error.message : String(error))
            }
          },
        })
        throw error
      } finally {
        if (isMountedRef.current && submissionIdRef.current === submissionId) {
          setIsPending(false)
        }
      }
    },
    [
      abortStreams,
      app,
      autoScrollToBottom,
      isRequestCurrent,
      latestChatMessagesRef,
      model,
      onAutoCompactionFallback,
      onAutoCompactionStateChange,
      onStreamError,
      promptGenerator,
      providerClient,
      setChatMessages,
      settings,
      toolManager,
    ],
  )

  const mutate = useCallback(
    (variables: SubmitChatVariables) => {
      void mutateAsync(variables).catch(() => {
        // Errors are already reported via reportChatError in mutateAsync.
      })
    },
    [mutateAsync],
  )

  const submitChatMutation = useMemo<SubmitChatMutation>(
    () => ({
      mutate,
      mutateAsync,
      isPending,
      submittedAt,
    }),
    [mutate, mutateAsync, isPending, submittedAt],
  )

  return {
    abortActiveStreams,
    stopActiveStreams,
    isRequestCurrent,
    isResponding,
    submitChatMutation,
  }
}
