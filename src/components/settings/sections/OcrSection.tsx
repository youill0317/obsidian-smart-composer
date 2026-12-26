import { useSettings } from '../../../contexts/settings-context'
import { LLMProvider } from '../../../types/provider.types'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianToggle } from '../../common/ObsidianToggle'

const toOptions = (ids: readonly string[]) =>
  Object.fromEntries(ids.map((id) => [id, id]))

type OcrProviderSettingProps = {
  providers: LLMProvider[]
  providerId: string
  onChange: (providerId: string) => void
}

function OcrProviderSetting({
  providers,
  providerId,
  onChange,
}: OcrProviderSettingProps) {
  if (providers.length === 0) {
    return (
      <ObsidianSetting
        name="Mistral provider"
        desc="No Mistral provider is configured. Add one in Settings > Providers."
      />
    )
  }

  // Nothing to choose, unless the selected provider is not one of them.
  if (providers.every((p) => p.id === providerId)) return null

  return (
    <ObsidianSetting
      name="Mistral provider"
      desc="Choose which Mistral provider to use for PDF OCR."
    >
      <ObsidianDropdown
        value={providerId}
        options={toOptions(providers.map((p) => p.id))}
        onChange={onChange}
      />
    </ObsidianSetting>
  )
}

export function OcrSection() {
  const { settings, setSettings } = useSettings()
  const mistralProviders = settings.providers.filter(
    (p) => p.type === 'mistral',
  )

  return (
    <div className="smtcmp-settings-section">
      <div className="smtcmp-settings-header">Document OCR</div>

      <ObsidianSetting
        name="Mistral OCR"
        desc="Convert PDFs to Markdown from the File Explorer menu or command palette. Requires a Mistral API key in Settings > Providers."
      >
        <ObsidianToggle
          value={settings.ocr.enabled}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              ocr: { ...current.ocr, enabled: value },
            }))
          }}
        />
      </ObsidianSetting>

      {settings.ocr.enabled && (
        <>
          <OcrProviderSetting
            providers={mistralProviders}
            providerId={settings.ocr.providerId}
            onChange={async (providerId) => {
              await setSettings((current) => ({
                ...current,
                ocr: { ...current.ocr, providerId },
              }))
            }}
          />

          <ObsidianSetting
            name="Move original PDF to assets folder"
            desc="Move the source PDF into an assets/ subfolder next to the converted Markdown note. Turn off to keep the original PDF in place."
          >
            <ObsidianToggle
              value={settings.ocr.moveOriginalPdf}
              onChange={async (value) => {
                await setSettings((current) => ({
                  ...current,
                  ocr: { ...current.ocr, moveOriginalPdf: value },
                }))
              }}
            />
          </ObsidianSetting>
        </>
      )}
    </div>
  )
}
