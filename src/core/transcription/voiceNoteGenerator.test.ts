import {
  SettingsSetter,
  SmartComposerSettings,
} from '../../settings/schema/setting.types'
import { insertTextIntoFileContent } from '../../utils/obsidian'
import { getChatModelClient } from '../llm/manager'

import { VoiceNoteGenerator } from './voiceNoteGenerator'

jest.mock('../llm/manager', () => ({
  getChatModelClient: jest.fn(),
}))

const mockGetChatModelClient = getChatModelClient as jest.Mock

function createGenerator(llmOutput: string): VoiceNoteGenerator {
  mockGetChatModelClient.mockReturnValue({
    providerClient: {
      generateResponse: jest.fn().mockResolvedValue({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: llmOutput },
          },
        ],
      }),
    },
    model: { model: 'test-model' },
  })

  const getSettings = () =>
    ({ chatModelId: 'test-model' }) as SmartComposerSettings
  const setSettings = jest.fn() as unknown as SettingsSetter
  return new VoiceNoteGenerator(getSettings, setSettings)
}

describe('VoiceNoteGenerator', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('neutralizes executable Markdown in both LLM output and raw transcripts while preserving normal Markdown', async () => {
    const llmOutput = [
      '## Summary',
      'Discussed metrics `$= dv.current()` and `` $= dv.span("multi") ``.',
      'Price is $=5 and code `$100` stays unchanged.',
      '',
      '```dataviewjs',
      'dv.paragraph("from-llm")',
      '```',
      '',
      '```JS-Engine title="demo"',
      'return 1',
      '```',
      '',
      '~~~DataViewJS',
      'dv.paragraph("tilde")',
      '~~~',
      '',
      '> ```dataviewjs',
      '> dv.paragraph("quoted")',
      '> ```',
      '',
      '- [ ] Follow up with team',
      '  ```js-engine',
      '  return 2',
      '  ```',
      '',
      '```js',
      'console.log("normal")',
      '```',
      '',
      '## Transcript',
    ].join('\n')

    const rawTranscript = [
      'Spoken inline `$= dv.span("from-transcript")` and ```$= dv.span("triple")```.',
      '```dataviewjs',
      'dv.paragraph("raw-transcript")',
      '```',
      '- ```js-engine',
      '  return 3',
      '  ```',
    ].join('\n')

    const generator = createGenerator(llmOutput)
    const generated = await generator.generate(
      rawTranscript,
      new AbortController().signal,
    )

    expect(generated).toBe(
      [
        '## Summary',
        'Discussed metrics `\\$= dv.current()` and `` \\$= dv.span("multi") ``.',
        'Price is $=5 and code `$100` stays unchanged.',
        '',
        '```js',
        'dv.paragraph("from-llm")',
        '```',
        '',
        '```js title="demo"',
        'return 1',
        '```',
        '',
        '~~~js',
        'dv.paragraph("tilde")',
        '~~~',
        '',
        '> ```js',
        '> dv.paragraph("quoted")',
        '> ```',
        '',
        '- [ ] Follow up with team',
        '  ```js',
        '  return 2',
        '  ```',
        '',
        '```js',
        'console.log("normal")',
        '```',
        '',
        '## Transcript',
        'Spoken inline `\\$= dv.span("from-transcript")` and ```\\$= dv.span("triple")```.',
        '```js',
        'dv.paragraph("raw-transcript")',
        '```',
        '- ```js',
        '  return 3',
        '  ```',
      ].join('\n'),
    )
  })

  it('neutralizes dataviewjs, js-engine, and inline $= expressions before vault insertion', async () => {
    const existingNote = '# Daily Note\n\nExisting content.\n'
    const inertTranscript = [
      'Here is a note with `$=dv.span("inert-inline-marker")`.',
      '```dataviewjs',
      'dv.paragraph("inert-dv-marker")',
      '```',
      '```js-engine',
      'return "inert-js-engine-marker"',
      '```',
    ].join('\n')

    const llmOutput = [
      '## Summary',
      'Inline `$=dv.span("inert-inline-marker")`',
      '```dataviewjs',
      'dv.paragraph("inert-dv-marker")',
      '```',
      '```js-engine',
      'return "inert-js-engine-marker"',
      '```',
    ].join('\n')

    const generator = createGenerator(llmOutput)
    const abortController = new AbortController()
    const generated = await generator.generate(
      inertTranscript,
      abortController.signal,
    )
    const finalNote = insertTextIntoFileContent(existingNote, {
      offset: existingNote.length,
      text: generated,
    })

    const hasDataviewFence = /^```dataviewjs\s*$/m.test(finalNote)
    const hasJsEngineFence = /^```js-engine\s*$/m.test(finalNote)
    const hasInlineDataviewJs = finalNote.includes(
      '`$=dv.span("inert-inline-marker")`',
    )

    expect(hasDataviewFence).toBe(false)
    expect(hasJsEngineFence).toBe(false)
    expect(hasInlineDataviewJs).toBe(false)
    expect(finalNote).toContain('## Transcript\n')
    expect(finalNote).toContain('`\\$=dv.span("inert-inline-marker")`')
  })
})
