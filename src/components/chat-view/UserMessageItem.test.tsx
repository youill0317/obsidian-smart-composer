import { App, TFile } from 'obsidian'
import { renderToStaticMarkup } from 'react-dom/server'

import { ChatUserMessage } from '../../types/chat'

import { plainTextToEditorState } from './chat-input/utils/plain-text-to-editor-state'
import UserMessageItem from './UserMessageItem'

const mockApp = {
  vault: {
    cachedRead: jest.fn(),
  },
  workspace: {
    getActiveFile: () => null,
  },
} as unknown as App

jest.mock('clsx', () => ({
  __esModule: true,
  default: (...args: unknown[]) => args.filter(Boolean).join(' '),
  clsx: (...args: unknown[]) => args.filter(Boolean).join(' '),
}))

jest.mock('../../contexts/app-context', () => ({
  useApp: () => mockApp,
}))

jest.mock('../../contexts/settings-context', () => ({
  useSettings: () => ({
    settings: {
      chatOptions: {
        includeCurrentFileContent: true,
      },
    },
    setSettings: jest.fn(),
  }),
}))

jest.mock('./chat-input/LexicalContentEditable', () => ({
  __esModule: true,
  default: () => <div data-testid="mock-lexical-editor" />,
}))

jest.mock('./chat-input/MentionableContentPreview', () => ({
  MentionableContentPreview: () => null,
}))

const mockFile = { path: 'notes/sample.md', name: 'sample.md' } as TFile

describe('UserMessageItem attachment-only rendering and editing', () => {
  it('hides the empty text body container in read-only bubble when attachments exist without text', () => {
    const message: ChatUserMessage = {
      role: 'user',
      id: 'msg-img-only',
      content: plainTextToEditorState(''),
      promptContent: null,
      mentionables: [
        {
          type: 'image',
          name: 'diagram.png',
          mimeType: 'image/png',
          data: 'data:image/png;base64,AAAA',
        },
      ],
    }

    const html = renderToStaticMarkup(
      <UserMessageItem
        message={message}
        isEditing={false}
        hasLaterMessages={false}
        onEditStart={() => {}}
        onEditCancel={() => {}}
        onEditSave={() => {}}
      />,
    )

    expect(html).toContain('smtcmp-user-message-bubble-header')
    expect(html).toContain('diagram.png')
    expect(html).not.toContain('smtcmp-user-message-bubble-body')
  })

  it('keeps Save enabled in inline editor when text is empty but an explicit attachment is present', () => {
    const message: ChatUserMessage = {
      role: 'user',
      id: 'msg-edit-img',
      content: plainTextToEditorState(''),
      promptContent: null,
      mentionables: [
        {
          type: 'image',
          name: 'diagram.png',
          mimeType: 'image/png',
          data: 'data:image/png;base64,AAAA',
        },
      ],
    }

    const html = renderToStaticMarkup(
      <UserMessageItem
        message={message}
        isEditing={true}
        hasLaterMessages={false}
        onEditStart={() => {}}
        onEditCancel={() => {}}
        onEditSave={() => {}}
      />,
    )

    expect(html).toContain('smtcmp-user-message-edit-save')
    expect(html).not.toContain('disabled=""')
  })

  it('disables Save in inline editor when text is empty and only current-file is present', () => {
    const message: ChatUserMessage = {
      role: 'user',
      id: 'msg-edit-current-file',
      content: plainTextToEditorState(''),
      promptContent: null,
      mentionables: [{ type: 'current-file', file: mockFile }],
    }

    const html = renderToStaticMarkup(
      <UserMessageItem
        message={message}
        isEditing={true}
        hasLaterMessages={false}
        onEditStart={() => {}}
        onEditCancel={() => {}}
        onEditSave={() => {}}
      />,
    )

    expect(html).toContain('smtcmp-user-message-edit-save')
    expect(html).toContain('disabled=""')
  })
})
