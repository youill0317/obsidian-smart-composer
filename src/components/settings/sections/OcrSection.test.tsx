import { renderToStaticMarkup } from 'react-dom/server'

import {
  SmartComposerSettings,
  smartComposerSettingsSchema,
} from '../../../settings/schema/setting.types'
import { LLMProvider } from '../../../types/provider.types'

import { OcrSection } from './OcrSection'

type CapturedSetting = {
  name?: string
  desc?: string
}

type CapturedToggle = {
  value: boolean
  onChange: (value: boolean) => void | Promise<void>
}

type CapturedDropdown = {
  value: string
  options: Record<string, string>
  onChange: (value: string) => void | Promise<void>
}

let mockSettings: SmartComposerSettings
const mockSetSettings = jest.fn()
const capturedSettings: CapturedSetting[] = []
const capturedToggles: CapturedToggle[] = []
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

jest.mock('../../common/ObsidianToggle', () => ({
  ObsidianToggle: (props: CapturedToggle) => {
    capturedToggles.push(props)
    return <input type="checkbox" defaultChecked={props.value} />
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

function renderOcrSection(overrides: Partial<SmartComposerSettings> = {}) {
  capturedSettings.length = 0
  capturedToggles.length = 0
  capturedDropdowns.length = 0
  mockSetSettings.mockReset()
  mockSettings = createSettings(overrides)
  return renderToStaticMarkup(<OcrSection />)
}

describe('OcrSection', () => {
  it('renders plain-language usage and API key guidance without raw model ID', () => {
    const html = renderOcrSection()

    expect(html).not.toContain('mistral-ocr-latest')
    const ocrSetting = capturedSettings.find((s) => s.name === 'Mistral OCR')
    expect(ocrSetting?.desc).toContain('File Explorer')
    expect(ocrSetting?.desc).toContain('command palette')
    expect(ocrSetting?.desc).toContain('Settings > Providers')
  })

  it('hides the provider selector when a single Mistral provider matches ocr.providerId', () => {
    renderOcrSection({
      providers: [{ id: 'mistral', type: 'mistral', apiKey: 'key' }],
      ocr: { enabled: true, providerId: 'mistral', moveOriginalPdf: true },
    })

    expect(capturedDropdowns).toHaveLength(0)
    expect(
      capturedSettings.find(
        (s) => s.name === 'Move original PDF to assets folder',
      ),
    ).toBeDefined()
  })

  it('shows the provider selector when multiple Mistral providers exist and updates ocr.providerId', async () => {
    const providers: LLMProvider[] = [
      { id: 'mistral', type: 'mistral', apiKey: 'k1' },
      { id: 'mistral-work', type: 'mistral', apiKey: 'k2' },
    ]
    renderOcrSection({
      providers,
      ocr: { enabled: true, providerId: 'mistral', moveOriginalPdf: true },
    })

    expect(capturedDropdowns).toHaveLength(1)
    expect(capturedDropdowns[0].value).toBe('mistral')
    expect(capturedDropdowns[0].options).toEqual({
      mistral: 'mistral',
      'mistral-work': 'mistral-work',
    })

    await capturedDropdowns[0].onChange('mistral-work')
    expect(mockSetSettings).toHaveBeenCalledTimes(1)
    const updater = mockSetSettings.mock.calls[0][0] as (
      current: SmartComposerSettings,
    ) => SmartComposerSettings
    const updated = updater(mockSettings)
    expect(updated.ocr.providerId).toBe('mistral-work')
  })

  it('shows the provider selector when ocr.providerId does not match the sole Mistral provider', () => {
    renderOcrSection({
      providers: [{ id: 'mistral-custom', type: 'mistral', apiKey: 'k1' }],
      ocr: { enabled: true, providerId: 'mistral', moveOriginalPdf: true },
    })

    expect(capturedDropdowns).toHaveLength(1)
    expect(capturedDropdowns[0].options).toEqual({
      'mistral-custom': 'mistral-custom',
    })
  })

  it('toggles moveOriginalPdf and hides secondary controls when OCR is disabled', async () => {
    renderOcrSection({
      providers: [
        { id: 'mistral', type: 'mistral', apiKey: 'k1' },
        { id: 'mistral-2', type: 'mistral', apiKey: 'k2' },
      ],
      ocr: { enabled: true, providerId: 'mistral', moveOriginalPdf: true },
    })

    expect(capturedToggles).toHaveLength(2)
    await capturedToggles[1].onChange(false)
    const updater = mockSetSettings.mock.calls[0][0] as (
      current: SmartComposerSettings,
    ) => SmartComposerSettings
    expect(updater(mockSettings).ocr.moveOriginalPdf).toBe(false)

    renderOcrSection({
      providers: [
        { id: 'mistral', type: 'mistral', apiKey: 'k1' },
        { id: 'mistral-2', type: 'mistral', apiKey: 'k2' },
      ],
      ocr: { enabled: false, providerId: 'mistral', moveOriginalPdf: true },
    })

    expect(capturedToggles).toHaveLength(1)
    expect(capturedDropdowns).toHaveLength(0)
  })

  it('renders an inline missing-provider message when zero Mistral providers exist', () => {
    renderOcrSection({
      providers: [{ id: 'openai', type: 'openai', apiKey: 'k1' }],
      ocr: { enabled: true, providerId: 'mistral', moveOriginalPdf: true },
    })

    expect(capturedDropdowns).toHaveLength(0)
    const providerSetting = capturedSettings.find(
      (s) => s.name === 'Mistral provider',
    )
    expect(providerSetting).toBeDefined()
    expect(providerSetting?.desc).toContain('Settings > Providers')
  })
})
