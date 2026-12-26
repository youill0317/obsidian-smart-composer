import { App, Notice } from 'obsidian'
import { useState } from 'react'

import {
  DEEPSEEK_REASONING_EFFORTS,
  GEMINI_THINKING_LEVELS,
  MANUAL_CONTEXT_WINDOW_PROVIDERS,
  REASONING_EFFORTS,
  XAI_REASONING_EFFORTS,
} from '../../../../core/llm/modelCompatibility'
import SmartComposerPlugin from '../../../../main'
import { ChatModel, chatModelSchema } from '../../../../types/chat-model.types'
import { ObsidianButton } from '../../../common/ObsidianButton'
import { ObsidianDropdown } from '../../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../../common/ObsidianSetting'
import { ObsidianTextInput } from '../../../common/ObsidianTextInput'
import { ReactModal } from '../../../common/ReactModal'
import {
  SamplingSettingsInput,
  parseSamplingSettings,
} from '../../modals/modelFormHelpers'

import {
  ContextWindowSetting,
  parseContextWindow,
} from './ContextWindowSetting'

type SettingsComponentProps = {
  model: ChatModel
  plugin: SmartComposerPlugin
  onClose: () => void
}

export class ChatModelSettingsModal extends ReactModal<SettingsComponentProps> {
  constructor(model: ChatModel, app: App, plugin: SmartComposerPlugin) {
    const modelSettings = getModelSettings(model)
    super({
      app: app,
      Component: modelSettings
        ? modelSettings.SettingsComponent
        : SamplingOnlySettingsForm,
      props: { model, plugin },
      options: {
        title: `Edit Chat Model: ${model.id}`,
      },
    })
  }
}

type SaveChatModelSettingsParams = {
  modelId: string
  updatedModel: ChatModel
  plugin: SmartComposerPlugin
  onClose: () => void
}

async function saveChatModelSettings({
  modelId,
  updatedModel,
  plugin,
  onClose,
}: SaveChatModelSettingsParams): Promise<void> {
  const validationResult = chatModelSchema.safeParse(updatedModel)
  if (!validationResult.success) {
    new Notice(validationResult.error.issues.map((v) => v.message).join('\n'))
    return
  }

  await plugin.setSettings((current) => ({
    ...current,
    chatModels: current.chatModels.map((m) =>
      m.id === modelId ? validationResult.data : m,
    ),
  }))
  onClose()
}

type SettingsFormActionsProps = {
  onSave: () => void
  onCancel: () => void
}

function SettingsFormActions({ onSave, onCancel }: SettingsFormActionsProps) {
  return (
    <ObsidianSetting>
      <ObsidianButton text="Save" onClick={onSave} cta />
      <ObsidianButton text="Cancel" onClick={onCancel} />
    </ObsidianSetting>
  )
}

function getInitialSamplingInput(model: ChatModel): SamplingSettingsInput {
  return {
    temperature:
      model.temperature !== undefined ? String(model.temperature) : '',
    top_p: model.top_p !== undefined ? String(model.top_p) : '',
    max_tokens: model.max_tokens !== undefined ? String(model.max_tokens) : '',
  }
}

type SamplingSettingsFieldsProps = {
  values: SamplingSettingsInput
  onChange: (next: SamplingSettingsInput) => void
}

function SamplingSettingsFields({
  values,
  onChange,
}: SamplingSettingsFieldsProps) {
  return (
    <>
      <ObsidianSetting
        name="Temperature"
        desc="Optional (0 to 2). Controls randomness. Leave blank to use the provider default."
      >
        <ObsidianTextInput
          type="number"
          value={values.temperature}
          placeholder="Provider default"
          onChange={(temperature: string) =>
            onChange({ ...values, temperature })
          }
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Top P"
        desc="Optional (greater than 0, up to 1). Nucleus sampling threshold. Leave blank to use the provider default."
      >
        <ObsidianTextInput
          type="number"
          value={values.top_p}
          placeholder="Provider default"
          onChange={(top_p: string) => onChange({ ...values, top_p })}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Max Tokens"
        desc="Optional (positive integer). Maximum tokens to generate. Leave blank to use the provider default."
      >
        <ObsidianTextInput
          type="number"
          value={values.max_tokens}
          placeholder="Provider default"
          onChange={(max_tokens: string) => onChange({ ...values, max_tokens })}
        />
      </ObsidianSetting>
    </>
  )
}

function SamplingOnlySettingsForm({
  model,
  plugin,
  onClose,
}: SettingsComponentProps) {
  const [sampling, setSampling] = useState<SamplingSettingsInput>(() =>
    getInitialSamplingInput(model),
  )

  const handleSubmit = async () => {
    const parsedSampling = parseSamplingSettings(sampling)
    if (!parsedSampling.success) {
      new Notice(parsedSampling.error)
      return
    }

    await saveChatModelSettings({
      modelId: model.id,
      updatedModel: {
        ...model,
        ...parsedSampling.data,
      },
      plugin,
      onClose,
    })
  }

  return (
    <>
      <SamplingSettingsFields values={sampling} onChange={setSampling} />
      <SettingsFormActions onSave={handleSubmit} onCancel={onClose} />
    </>
  )
}

type ProviderDropdownSettingsFormProps<T extends ChatModel> = {
  model: T
  plugin: SmartComposerPlugin
  onClose: () => void
  settingName: string
  settingDesc?: string
  defaultLabel: string
  allowedValues: readonly string[]
  getInitialValue: (model: T) => string | undefined
  buildUpdatedModel: (model: T, value: string) => T
}

function ProviderDropdownSettingsForm<T extends ChatModel>({
  model,
  plugin,
  onClose,
  settingName,
  settingDesc,
  defaultLabel,
  allowedValues,
  getInitialValue,
  buildUpdatedModel,
}: ProviderDropdownSettingsFormProps<T>) {
  const initialValue = getInitialValue(model) ?? ''
  const [value, setValue] = useState<string>(
    allowedValues.includes(initialValue) ? initialValue : '',
  )
  const [sampling, setSampling] = useState<SamplingSettingsInput>(() =>
    getInitialSamplingInput(model),
  )

  const handleSubmit = async () => {
    const parsedSampling = parseSamplingSettings(sampling)
    if (!parsedSampling.success) {
      new Notice(parsedSampling.error)
      return
    }

    await saveChatModelSettings({
      modelId: model.id,
      updatedModel: {
        ...buildUpdatedModel(model, value),
        ...parsedSampling.data,
      },
      plugin,
      onClose,
    })
  }

  return (
    <>
      <ObsidianSetting name={settingName} desc={settingDesc}>
        <ObsidianDropdown
          value={value}
          options={{
            '': defaultLabel,
            ...Object.fromEntries(allowedValues.map((v) => [v, v])),
          }}
          onChange={(nextValue: string) => setValue(nextValue)}
        />
      </ObsidianSetting>

      <SamplingSettingsFields values={sampling} onChange={setSampling} />

      <SettingsFormActions onSave={handleSubmit} onCancel={onClose} />
    </>
  )
}

type ReasoningChatModel = ChatModel & {
  providerType: 'openai' | 'openai-plan' | 'xai' | 'deepseek'
}

const getReasoningEffort = (model: ReasoningChatModel) =>
  model.reasoning?.reasoning_effort

const withReasoningEffort = <T extends ReasoningChatModel>(
  model: T,
  value: string,
): T => ({
  ...model,
  reasoning: value ? { reasoning_effort: value } : undefined,
})

type ModelSettingsRegistry = {
  check: (model: ChatModel) => boolean
  SettingsComponent: React.FC<SettingsComponentProps>
}

/**
 * Registry of available model settings.
 *
 * The check function is used to determine if the model settings should be displayed.
 * The SettingsComponent is the component that will be displayed when the model settings are opened.
 */
const MODEL_SETTINGS_REGISTRY: ModelSettingsRegistry[] = [
  /**
   * OpenAI model settings
   */
  {
    check: (model) => model.providerType === 'openai',
    SettingsComponent: ({ model, plugin, onClose }: SettingsComponentProps) => (
      <ProviderDropdownSettingsForm
        model={model as ChatModel & { providerType: 'openai' }}
        plugin={plugin}
        onClose={onClose}
        settingName="Reasoning Effort"
        defaultLabel="Not set (OpenAI default)"
        allowedValues={REASONING_EFFORTS}
        getInitialValue={getReasoningEffort}
        buildUpdatedModel={withReasoningEffort}
      />
    ),
  },

  /**
   * OpenAI Codex model settings
   */
  {
    check: (model) => model.providerType === 'openai-plan',
    SettingsComponent: ({ model, plugin, onClose }: SettingsComponentProps) => (
      <ProviderDropdownSettingsForm
        model={model as ChatModel & { providerType: 'openai-plan' }}
        plugin={plugin}
        onClose={onClose}
        settingName="Reasoning Effort"
        settingDesc="Controls how much thinking the model does before responding."
        defaultLabel="Not set (OpenAI default)"
        allowedValues={REASONING_EFFORTS}
        getInitialValue={getReasoningEffort}
        buildUpdatedModel={withReasoningEffort}
      />
    ),
  },

  /**
   * Claude model settings
   *
   * For extended thinking, see:
   * @see https://docs.anthropic.com/en/docs/build-with-claude/extended-thinking
   */
  {
    check: (model) => model.providerType === 'anthropic',
    SettingsComponent: ({ model, plugin, onClose }: SettingsComponentProps) => (
      <ProviderDropdownSettingsForm
        model={model as ChatModel & { providerType: 'anthropic' }}
        plugin={plugin}
        onClose={onClose}
        settingName="Reasoning Effort"
        defaultLabel="Not set (Anthropic default)"
        allowedValues={REASONING_EFFORTS}
        getInitialValue={(m) => m.adaptive_thinking?.effort}
        buildUpdatedModel={(m, value) => ({
          ...m,
          adaptive_thinking: value ? { effort: value } : undefined,
        })}
      />
    ),
  },

  /**
   * Gemini model settings
   *
   * For thinking, see:
   * @see https://ai.google.dev/gemini-api/docs/thinking
   */
  {
    check: (model) => model.providerType === 'gemini',
    SettingsComponent: ({ model, plugin, onClose }: SettingsComponentProps) => (
      <ProviderDropdownSettingsForm
        model={model as ChatModel & { providerType: 'gemini' }}
        plugin={plugin}
        onClose={onClose}
        settingName="Thinking Level"
        defaultLabel="Not set (Gemini default)"
        allowedValues={GEMINI_THINKING_LEVELS}
        getInitialValue={(m) => m.thinking?.thinking_level}
        buildUpdatedModel={(m, value) => ({
          ...m,
          thinking: value ? { thinking_level: value } : undefined,
        })}
      />
    ),
  },

  /**
   * xAI and DeepSeek model settings
   */
  {
    check: (model) =>
      model.providerType === 'xai' || model.providerType === 'deepseek',
    SettingsComponent: ({ model, plugin, onClose }: SettingsComponentProps) => {
      const typedModel = model as ChatModel & {
        providerType: 'xai' | 'deepseek'
      }
      const [label, efforts]: [string, readonly string[]] =
        typedModel.providerType === 'xai'
          ? ['xAI', XAI_REASONING_EFFORTS]
          : ['DeepSeek', DEEPSEEK_REASONING_EFFORTS]

      return (
        <ProviderDropdownSettingsForm
          model={typedModel}
          plugin={plugin}
          onClose={onClose}
          settingName="Reasoning Effort"
          defaultLabel={`Not set (${label} default)`}
          allowedValues={efforts}
          getInitialValue={getReasoningEffort}
          buildUpdatedModel={withReasoningEffort}
        />
      )
    },
  },

  // Settings of providers whose API does not report a context window
  {
    check: (model) =>
      MANUAL_CONTEXT_WINDOW_PROVIDERS.includes(model.providerType),

    SettingsComponent: (props: SettingsComponentProps) => {
      const { model, plugin, onClose } = props
      const typedModel = model as ChatModel & {
        providerType:
          | 'perplexity'
          | 'ollama'
          | 'lm-studio'
          | 'azure-openai'
          | 'openai-compatible'
      }
      const hasSearchContext =
        typedModel.providerType === 'perplexity' &&
        [
          'sonar',
          'sonar-pro',
          'sonar-deep-research',
          'sonar-reasoning',
          'sonar-reasoning-pro',
        ].includes(typedModel.model)
      const [searchContextSize, setSearchContextSize] = useState(
        (typedModel.providerType === 'perplexity'
          ? typedModel.web_search_options?.search_context_size
          : undefined) ?? 'low',
      )
      const [contextWindow, setContextWindow] = useState(
        String(typedModel.contextWindow ?? ''),
      )
      const [sampling, setSampling] = useState<SamplingSettingsInput>(() =>
        getInitialSamplingInput(typedModel),
      )

      const handleSubmit = async () => {
        if (!['low', 'medium', 'high'].includes(searchContextSize)) {
          new Notice(
            'Search context size must be one of "low", "medium", "high"',
          )
          return
        }
        const parsedContextWindow = parseContextWindow(contextWindow)
        if (contextWindow !== '' && !parsedContextWindow) {
          new Notice('Context window must be a positive integer')
          return
        }
        const parsedSampling = parseSamplingSettings(sampling)
        if (!parsedSampling.success) {
          new Notice(parsedSampling.error)
          return
        }

        const updatedModel = {
          ...typedModel,
          ...(typedModel.providerType === 'perplexity' &&
            hasSearchContext && {
              web_search_options: {
                ...typedModel.web_search_options,
                search_context_size: searchContextSize,
              },
            }),
          contextWindow: parsedContextWindow,
          ...parsedSampling.data,
        }

        await saveChatModelSettings({
          modelId: model.id,
          updatedModel,
          plugin,
          onClose,
        })
      }

      return (
        <>
          {hasSearchContext && (
            <ObsidianSetting
              name="Search Context Size"
              desc={`Determines how much search context is retrieved for the model. Choose "low" for minimal context and lower costs, "medium" for a balanced approach, or "high" for maximum context at higher cost. Default is "low".`}
            >
              <ObsidianDropdown
                value={searchContextSize}
                options={{
                  low: 'low',
                  medium: 'medium',
                  high: 'high',
                }}
                onChange={(value: string) => setSearchContextSize(value)}
              />
            </ObsidianSetting>
          )}

          <ContextWindowSetting
            value={contextWindow}
            onChange={setContextWindow}
          />

          <SamplingSettingsFields values={sampling} onChange={setSampling} />

          <SettingsFormActions onSave={handleSubmit} onCancel={onClose} />
        </>
      )
    },
  },
]

function getModelSettings(model: ChatModel): ModelSettingsRegistry | undefined {
  return MODEL_SETTINGS_REGISTRY.find((registry) => registry.check(model))
}

export function hasChatModelSettings(_model: ChatModel): boolean {
  return true
}
