import { renderToStaticMarkup } from 'react-dom/server'

import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../../settings/schema/setting.types'
import { LLMProvider } from '../../../types/provider.types'

import { VoiceSection } from './VoiceSection'

type CapturedSetting = {
  name?: string
  desc?: string
}

type CapturedDropdown = {
  value: string
  options: Record<string, string>
  onChange: (value: string) => void | Promise<void>
}

let mockSettings: SmartComposerSettings
const mockSetSettings = jest.fn()
const capturedSettings: CapturedSetting[] = []
const capturedDropdowns: CapturedDropdown[] = []

jest.mock('../../../contexts/settings-context', () => ({
  useSettings: () => ({
    settings: mockSettings,
    setSettings: mockSetSettings,
  }),
}))

jest.mock('../../common/ObsidianSetting', () => ({
  ObsidianSetting: ({
    name,
    desc,
    children,
  }: {
    name?: string
    desc?: string
    children?: React.ReactNode
  }) => {
    capturedSettings.push({ name, desc })
    return (
      <div data-setting-name={name} data-setting-desc={desc}>
        {children}
      </div>
    )
  },
}))

jest.mock('../../common/ObsidianDropdown', () => ({
  ObsidianDropdown: (props: CapturedDropdown) => {
    capturedDropdowns.push(props)
    return <select defaultValue={props.value} />
  },
}))

function createSettings(
  overrides: Partial<SmartComposerSettings> = {},
): SmartComposerSettings {
  return {
    ...smartComposerSettingsSchema.parse({}),
    ...overrides,
  }
}

function renderVoiceSection(overrides: Partial<SmartComposerSettings> = {}) {
  capturedSettings.length = 0
  capturedDropdowns.length = 0
  mockSetSettings.mockReset()
  mockSettings = createSettings(overrides)
  return renderToStaticMarkup(<VoiceSection />)
}

describe('VoiceSection', () => {
  it('renders inline missing-provider messages when zero providers match the selected models', () => {
    renderVoiceSection({
      providers: [],
    })

    const transcriptionProvider = capturedSettings.find(
      (s) => s.name === 'Transcription provider',
    )
    expect(transcriptionProvider).toBeDefined()
    expect(transcriptionProvider?.desc).toContain('Settings > Providers')

    const liveVoiceProvider = capturedSettings.find(
      (s) => s.name === 'Live voice provider',
    )
    expect(liveVoiceProvider).toBeDefined()
    expect(liveVoiceProvider?.desc).toContain('Settings > Providers')
  })

  it('hides provider rows when a single matching provider matches providerId', () => {
    const defaults = smartComposerSettingsSchema.parse({})
    const providers: LLMProvider[] = [
      { id: defaults.transcription.providerId, type: 'openai', apiKey: 'k1' },
    ]

    renderVoiceSection({
      providers,
      transcription: {
        ...defaults.transcription,
        model: 'gpt-transcribe',
        providerId: defaults.transcription.providerId,
      },
      liveVoice: {
        ...defaults.liveVoice,
        model: 'gpt-live-1.2',
        providerId: defaults.transcription.providerId,
      },
    })

    expect(
      capturedSettings.find((s) => s.name === 'Transcription provider'),
    ).toBeUndefined()
    expect(
      capturedSettings.find((s) => s.name === 'Live voice provider'),
    ).toBeUndefined()
  })
})
