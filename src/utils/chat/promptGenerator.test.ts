import { App, TFile } from 'obsidian'

import { plainTextToEditorState } from '../../components/chat-view/chat-input/utils/plain-text-to-editor-state'
import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { ChatMessage, ChatUserMessage } from '../../types/chat'

import { PromptGenerator } from './promptGenerator'

it('keeps the current file stable during a response and refreshes it on the next turn', async () => {
  let note = 'original note content'
  const app = {
    vault: { cachedRead: async () => note },
    workspace: { getLeavesOfType: () => [] },
  } as unknown as App
  const generator = new PromptGenerator(
    jest.fn(),
    app,
    smartComposerSettingsSchema.parse({}),
  )
  const messages: ChatMessage[] = []
  const send = async (text: string) => {
    const message: ChatUserMessage = {
      role: 'user',
      id: text,
      content: plainTextToEditorState(text),
      promptContent: null,
      mentionables: [
        { type: 'current-file', file: { path: 'note.md' } as TFile },
      ],
    }
    const compiled = await generator.compileUserMessage({
      message,
      previousMessages: messages,
    })
    messages.push({ ...message, ...compiled })
  }
  const request = async () =>
    (
      await generator.generateRequestMessages({
        messages,
        model: { providerType: 'openai-compatible', model: 'local' },
      })
    ).requestMessages

  await send('Summarize')
  const first = await request()
  expect(JSON.stringify(first)).toContain(note)

  note = 'revised note content'
  messages.push({ role: 'assistant', id: 'answer', content: 'Summary' })
  expect((await request()).slice(0, first.length)).toEqual(first)

  await send('What changed?')
  const next = JSON.stringify(await request())
  expect(next).toContain(note)
  expect(next).not.toContain('original note content')
})
