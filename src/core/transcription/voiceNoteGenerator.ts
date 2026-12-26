import {
  SettingsSetter,
  SmartComposerSettings,
} from '../../settings/schema/setting.types'
import { neutralizeExecutableCodeBlocks } from '../../utils/markdown/neutralizeExecutableCodeBlocks'
import { getChatModelClient } from '../llm/manager'

const NOTE_GENERATION_PROMPT = [
  'You turn voice transcripts into clean, well-organized Obsidian Markdown notes.',
  'The transcript may be anything from a short personal memo to a long meeting. Fit the structure and length of the note to it.',
  'Write everything, including the headings, in the same language as the transcript.',
  'Output ONLY the Markdown body (do NOT include YAML frontmatter or a top-level # H1 title, as this is inserted inside an existing note).',
  'Use these `##` sections in this order, and leave out every optional section that does not apply:',
  '1. Summary: always.',
  '2. Key points: only when the transcript is long or covers several topics, and only with details the summary does not already give.',
  '3. Decisions: only when something was actually decided.',
  '4. Action items: only when tasks were mentioned. Use `- [ ]` task checkboxes, with owners and deadlines if mentioned.',
  'End with a `##` heading for the transcript itself and write nothing below it. The original transcript is appended there.',
  'Keep every fact faithful to the transcript without inventing details.',
].join('\n')

// 'length' (OpenAI format), 'max_tokens' (Anthropic), 'MAX_TOKENS' (Gemini)
const CUT_OFF_PATTERN = /^(length|max_tokens)$/i

/** Turns a transcript into Markdown ready to be inserted into a note. */
export class VoiceNoteGenerator {
  constructor(
    private readonly getSettings: () => SmartComposerSettings,
    private readonly setSettings: SettingsSetter,
  ) {}

  async generate(transcript: string, signal: AbortSignal): Promise<string> {
    const settings = this.getSettings()
    const { providerClient, model } = getChatModelClient({
      modelId: settings.chatModelId,
      settings,
      setSettings: this.setSettings,
    })
    const response = await providerClient.generateResponse(
      model,
      {
        model: model.model,
        messages: [
          { role: 'system', content: NOTE_GENERATION_PROMPT },
          { role: 'user', content: `Transcript:\n\n${transcript}` },
        ],
        stream: false,
      },
      { signal },
    )
    const [choice] = response.choices
    if (CUT_OFF_PATTERN.test(choice.finish_reason ?? '')) {
      throw new Error('The formatted note was cut off.')
    }
    const note = choice.message.content?.trim()
    if (!note) throw new Error('Failed to format the voice note')

    const endsWithHeading = /(^|\n)## [^\n]+$/.test(note)
    const combined = endsWithHeading
      ? `${note}\n${transcript}`
      : `${note}\n\n## Transcript\n${transcript}`
    return neutralizeExecutableCodeBlocks(combined)
  }
}
