import { TFile, TFolder } from 'obsidian'

import { plainTextToEditorState } from '../../components/chat-view/chat-input/utils/plain-text-to-editor-state'
import { Mentionable } from '../../types/mentionable'

import {
  canSubmitChatMessage,
  canSubmitVaultChatMessage,
  hasExplicitAttachment,
  hasNonEmptyText,
} from './submit-readiness'

const mockFile = { path: 'notes/demo.md', name: 'demo.md' } as TFile
const mockFolder = { path: 'notes', name: 'notes' } as TFolder

const emptyContent = plainTextToEditorState('')
const whitespaceContent = plainTextToEditorState('   \n\t  ')
const textContent = plainTextToEditorState('Hello world')

describe('submit-readiness', () => {
  it('detects non-empty text accurately', () => {
    expect(hasNonEmptyText(null)).toBe(false)
    expect(hasNonEmptyText(undefined)).toBe(false)
    expect(hasNonEmptyText(emptyContent)).toBe(false)
    expect(hasNonEmptyText(whitespaceContent)).toBe(false)
    expect(hasNonEmptyText(textContent)).toBe(true)
  })

  it('recognizes explicit bounded attachment types and excludes current-file, folder, and vault', () => {
    const explicitAttachments: Mentionable[] = [
      {
        type: 'image',
        name: 'screenshot.png',
        mimeType: 'image/png',
        data: 'data:image/png;base64,AAAA',
      },
      { type: 'file', file: mockFile },
      {
        type: 'block',
        file: mockFile,
        content: 'selected text',
        startLine: 1,
        endLine: 3,
      },
      { type: 'url', url: 'https://example.com' },
    ]

    for (const attachment of explicitAttachments) {
      expect(hasExplicitAttachment([attachment])).toBe(true)
      expect(canSubmitChatMessage(emptyContent, [attachment])).toBe(true)
      expect(canSubmitChatMessage(whitespaceContent, [attachment])).toBe(true)
    }

    const nonExplicitMentionables: Mentionable[] = [
      { type: 'current-file', file: mockFile },
      { type: 'current-file', file: null },
      { type: 'folder', folder: mockFolder },
      { type: 'vault' },
    ]

    expect(hasExplicitAttachment([])).toBe(false)
    expect(hasExplicitAttachment(nonExplicitMentionables)).toBe(false)
    expect(canSubmitChatMessage(emptyContent, nonExplicitMentionables)).toBe(
      false,
    )
    expect(
      canSubmitChatMessage(whitespaceContent, nonExplicitMentionables),
    ).toBe(false)
    expect(
      canSubmitChatMessage(textContent, [
        { type: 'folder', folder: mockFolder },
      ]),
    ).toBe(true)
  })

  it('allows standard chat submission with non-empty text even without explicit attachments', () => {
    expect(
      canSubmitChatMessage(textContent, [
        { type: 'current-file', file: mockFile },
      ]),
    ).toBe(true)
  })

  it('gates Vault Chat strictly on non-empty trimmed text', () => {
    expect(canSubmitVaultChatMessage(null)).toBe(false)
    expect(canSubmitVaultChatMessage(emptyContent)).toBe(false)
    expect(canSubmitVaultChatMessage(whitespaceContent)).toBe(false)
    expect(canSubmitVaultChatMessage(textContent)).toBe(true)
  })
})
