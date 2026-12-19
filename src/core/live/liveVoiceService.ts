import { SmartComposerSettings } from '../../settings/schema/setting.types'
import { ChatMessage } from '../../types/chat'
import {
  buildDelegatingLiveInstructions,
  toLiveHistory,
} from '../../utils/chat/liveVoiceInstructions'
import { getVoiceProvider } from '../../utils/llm/voice-provider'
import { LLMAPIKeyNotSetException } from '../llm/exception'

import { GeminiLiveSession } from './geminiLiveSession'
import {
  LiveVoiceCallbacks,
  LiveVoiceNote,
  LiveVoiceSession,
  getLiveVoiceModelInfo,
} from './liveVoiceTypes'
import { OpenAILiveSession } from './openaiLiveSession'
import { XaiRealtimeSession } from './xaiRealtimeSession'

export async function createLiveVoiceSession({
  settings,
  messages,
  readCurrentNote,
  callbacks,
}: {
  settings: SmartComposerSettings
  messages: ChatMessage[]
  // For the models that read the open note themselves
  readCurrentNote: () => Promise<LiveVoiceNote | undefined>
  callbacks: LiveVoiceCallbacks
}): Promise<LiveVoiceSession> {
  const { model, voice, providerId } = settings.liveVoice
  const modelInfo = getLiveVoiceModelInfo(model)
  if (!modelInfo) {
    throw new Error(`Live voice model ${model} not found`)
  }
  const provider = getVoiceProvider(
    settings.providers,
    providerId,
    modelInfo.providerType,
  )
  if (!provider.apiKey) {
    throw new LLMAPIKeyNotSetException(
      `Provider ${provider.id} API key is missing.`,
    )
  }
  const config = {
    apiKey: provider.apiKey,
    baseUrl: provider.baseUrl,
    providerId: provider.id,
    model,
    voice,
  }
  const history = toLiveHistory(messages)

  switch (provider.type) {
    case 'gemini':
      return new GeminiLiveSession(
        {
          ...config,
          systemPrompt: settings.systemPrompt,
          note: await readCurrentNote(),
          history,
        },
        callbacks,
      )
    case 'openai':
      return new OpenAILiveSession(
        {
          ...config,
          instructions: buildDelegatingLiveInstructions(settings.systemPrompt),
          history,
        },
        callbacks,
      )
    case 'xai':
      return new XaiRealtimeSession(
        {
          ...config,
          systemPrompt: settings.systemPrompt,
          note: await readCurrentNote(),
          history,
        },
        callbacks,
      )
  }
}
