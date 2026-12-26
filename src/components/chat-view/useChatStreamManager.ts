import { UseMutationResult, useMutation } from '@tanstack/react-query'
import { Notice } from 'obsidian'
import {
  MutableRefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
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
import { ResponseGenerator } from '../../utils/chat/responseGenerator'
import {
  getToolCallExecutionId,
  getToolMessageState,
} from '../../utils/chat/tool-calls'
import {
  collectKnownSecrets,
  diagnosticsBuffer,
} from '../../utils/diagnostics/diagnostics'
import {
  ClassifiedError,
  classifyError,
  isAuthConfigException,
} from '../../utils/diagnostics/error-classifier'
import { ErrorModal } from '../modals/ErrorModal'

export const STREAM_UPDATE_THROTTLE_MS = 60

export type StreamUpdateCoalescer<T> = {
  schedule: (value: T) => void
  flush: () => void
  cancel: () => void
}

type StreamUpdateCoalescerOptions<T> = {
  throttleMs?: number
  onFlush: (value: T) => void
  shouldFlushImmediately?: (value: T) => boolean
  scheduleFrame?: (callback: () => void) => number
  cancelFrame?: (handle: number) => void
}

export function shouldFlushStreamUpdateImmediately(
  responseMessages: ChatMessage[],
): boolean {
  const lastMessage = responseMessages[responseMessages.length - 1]
  if (!lastMessage) return false
  if (lastMessage.role === 'tool') return true
  if (
    lastMessage.role === 'assistant' &&
    (lastMessage.toolCallRequests?.length ?? 0) > 0
  ) {
    return true
  }
  return false
}

export function createStreamUpdateCoalescer<T>({
  throttleMs = STREAM_UPDATE_THROTTLE_MS,
  onFlush,
  shouldFlushImmediately,
  scheduleFrame,
  cancelFrame,
}: StreamUpdateCoalescerOptions<T>): StreamUpdateCoalescer<T> {
  let pendingValue: T | null = null
  let hasPendingValue = false
  let timeoutId: ReturnType<typeof setTimeout> | null = null
  let frameId: number | null = null

  const requestFrame =
    scheduleFrame ??
    (typeof globalThis.requestAnimationFrame === 'function'
      ? (callback: () => void) => globalThis.requestAnimationFrame(callback)
      : null)
  const cancelScheduledFrame =
    cancelFrame ??
    (typeof globalThis.cancelAnimationFrame === 'function'
      ? (handle: number) => globalThis.cancelAnimationFrame(handle)
      : null)

  const clearScheduled = () => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId)
      timeoutId = null
    }
    if (frameId !== null) {
      cancelScheduledFrame?.(frameId)
      frameId = null
    }
  }

  const flush = () => {
    clearScheduled()
    if (!hasPendingValue) return
    const valueToFlush = pendingValue as T
    pendingValue = null
    hasPendingValue = false
    onFlush(valueToFlush)
  }

  const cancel = () => {
    clearScheduled()
    pendingValue = null
    hasPendingValue = false
  }

  const schedule = (value: T) => {
    pendingValue = value
    hasPendingValue = true

    if (shouldFlushImmediately?.(value)) {
      flush()
      return
    }

    if (timeoutId !== null || frameId !== null) {
      return
    }

    timeoutId = setTimeout(() => {
      timeoutId = null
      if (!hasPendingValue) return
      if (requestFrame) {
        frameId = requestFrame(() => {
          frameId = null
          flush()
        })
      } else {
        flush()
      }
    }, throttleMs)
  }

  return {
    schedule,
    flush,
    cancel,
  }
}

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
}

type AbortOptions = {
  // Also takes back approvals nobody has answered yet
  withdrawApprovals?: boolean
}

export type UseChatStreamManager = {
  /** Returns the generation of the request that takes over. */
  abortActiveStreams: (options?: AbortOptions) => number
  stopActiveStreams: () => void
  isRequestCurrent: (requestGeneration: number) => boolean
  /** Whether the current request is still answered. */
  isResponding: () => boolean
  submitChatMutation: UseMutationResult<
    ChatMessage[],
    Error,
    SubmitChatVariables
  >
}

export function useChatStreamManager({
  setChatMessages,
  latestChatMessagesRef,
  autoScrollToBottom,
  promptGenerator,
  onStreamError,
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

  const submitChatMutation = useMutation({
    mutationFn: async ({
      chatMessages,
      conversationId,
    }: SubmitChatVariables): Promise<ChatMessage[]> => {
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
            maxAutoIterations: settings.chatOptions.maxAutoIterations,
            promptGenerator,
            toolManager,
            abortSignal: abortController.signal,
          })

          let response: ChatMessage[] = []
          const applyResponseMessages = (responseMessages: ChatMessage[]) => {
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
          }
          const streamUpdateCoalescer = createStreamUpdateCoalescer<
            ChatMessage[]
          >({
            onFlush: applyResponseMessages,
            shouldFlushImmediately: shouldFlushStreamUpdateImmediately,
          })
          const handleAbort = () => {
            if (isRequestCurrent(requestGeneration)) {
              streamUpdateCoalescer.flush()
            } else {
              streamUpdateCoalescer.cancel()
            }
          }
          abortController.signal.addEventListener('abort', handleAbort, {
            once: true,
          })
          const unsubscribeResponseGenerator = responseGenerator.subscribe(
            (responseMessages) => {
              response = responseMessages
              if (!isRequestCurrent(requestGeneration)) return
              streamUpdateCoalescer.schedule(responseMessages)
            },
          )
          try {
            await responseGenerator.run()
          } finally {
            unsubscribeResponseGenerator()
            abortController.signal.removeEventListener('abort', handleAbort)
            if (isRequestCurrent(requestGeneration)) {
              streamUpdateCoalescer.flush()
            } else {
              streamUpdateCoalescer.cancel()
            }
          }
          if (abortController.signal.aborted) return []

          // The user can answer the approvals of the last tool calls before
          // the other calls end. The response goes on from them then.
          const toolMessage = response.at(-1)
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
        if (respondingGenerationRef.current === requestGeneration) {
          respondingGenerationRef.current = null
        }
        activeStreamAbortControllersRef.current =
          activeStreamAbortControllersRef.current.filter(
            (controller) => controller !== abortController,
          )
      }
    },
    onError: (error, variables) => {
      const classified = classifyError(error)
      diagnosticsBuffer.recordError(
        {
          source: 'chat',
          category: classified.category,
          providerType: model.providerType,
          modelId: model.id,
          message: error.message,
        },
        collectKnownSecrets(settings),
      )
      if (isAuthConfigException(error)) {
        new ErrorModal(
          app,
          'Error',
          error.message,
          'rawError' in error && error.rawError instanceof Error
            ? error.rawError.message
            : undefined,
          {
            showSettingsButton: true,
          },
        ).open()
      } else {
        console.error('Failed to generate response', error)
        if (onStreamError) {
          onStreamError(classified, variables)
        } else {
          new Notice(error.message)
        }
      }
    },
  })

  return {
    abortActiveStreams,
    stopActiveStreams,
    isRequestCurrent,
    isResponding,
    submitChatMutation,
  }
}
