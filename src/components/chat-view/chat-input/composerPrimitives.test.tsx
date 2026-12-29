import { renderToStaticMarkup } from 'react-dom/server'

import { ChatActionButton } from './ChatActionButton'
import { ComposerBadge } from './ComposerBadge'
import { ImageUploadButton } from './ImageUploadButton'
import { LiveVoiceButton } from './LiveVoiceButton'
import { SubmitButton } from './SubmitButton'
import { VaultChatButton } from './VaultChatButton'

jest.mock('obsidian', () => ({
  Platform: {
    isMacOS: true,
  },
}))

describe('Composer accessible primitives', () => {
  it('renders ChatActionButton as a native button with aria-pressed and hidden decorative icon', () => {
    const html = renderToStaticMarkup(
      <ChatActionButton
        label="Live"
        aria-label="Start Live voice"
        aria-pressed={false}
        icon={<svg data-testid="icon" />}
        onClick={() => {}}
      />,
    )

    expect(html).toContain('<button type="button"')
    expect(html).toContain('aria-label="Start Live voice"')
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain(
      'class="smtcmp-chat-user-input-submit-button-icons" aria-hidden="true"',
    )
    expect(html).toContain('<span>Live</span>')
  })

  it('renders SubmitButton, VaultChatButton, LiveVoiceButton, and ImageUploadButton as native buttons', () => {
    const submitHtml = renderToStaticMarkup(<SubmitButton onClick={() => {}} />)
    expect(submitHtml).toMatch(/^<button type="button"/)
    expect(submitHtml).toContain('Chat')

    const vaultHtml = renderToStaticMarkup(
      <VaultChatButton onClick={() => {}} />,
    )
    expect(vaultHtml).toMatch(/^<button type="button"/)
    expect(vaultHtml).toContain('Vault Chat')

    const liveActiveHtml = renderToStaticMarkup(
      <LiveVoiceButton isActive={true} onClick={() => {}} />,
    )
    expect(liveActiveHtml).toMatch(/^<button type="button"/)
    expect(liveActiveHtml).toContain('aria-pressed="true"')
    expect(liveActiveHtml).toContain('aria-label="End Live voice"')
    expect(liveActiveHtml).toContain('smtcmp-live-button--active')

    const uploadHtml = renderToStaticMarkup(
      <ImageUploadButton onUpload={() => {}} />,
    )
    expect(uploadHtml).toContain('<input type="file" accept="image/*" multiple')
    expect(uploadHtml).toContain('<button type="button"')
    expect(uploadHtml).toContain('Image')
  })

  it('adds compact action class and aria-label tooltips to LiveVoiceButton and ImageUploadButton', () => {
    const liveHtml = renderToStaticMarkup(
      <LiveVoiceButton isActive={false} onClick={() => {}} />,
    )
    expect(liveHtml).toContain('smtcmp-chat-user-input-compact-action')
    expect(liveHtml).toContain('aria-label="Start Live voice"')

    const uploadHtml = renderToStaticMarkup(
      <ImageUploadButton onUpload={() => {}} />,
    )
    expect(uploadHtml).toContain('smtcmp-chat-user-input-compact-action')
    expect(uploadHtml).toContain('aria-label="Upload image"')
  })

  it('renders ComposerBadge with sibling native buttons and no nested buttons', () => {
    const html = renderToStaticMarkup(
      <ComposerBadge
        onClick={() => {}}
        primaryAriaPressed={true}
        isFocused={true}
        visibilityToggle={{
          isVisible: true,
          onToggle: () => {},
          ariaLabel: 'Include current file notes.md',
        }}
        onDelete={() => {}}
        deleteAriaLabel="Remove notes.md (Current File)"
      >
        <span className="smtcmp-chat-user-input-file-badge-name">
          <span>notes.md</span>
        </span>
      </ComposerBadge>,
    )

    expect(html).toMatch(
      /^<div class="smtcmp-chat-user-input-file-badge smtcmp-chat-user-input-file-badge-focused">/,
    )
    expect(html).toContain(
      'class="smtcmp-chat-user-input-file-badge-main" aria-pressed="true"',
    )
    expect(html).toContain(
      'class="smtcmp-chat-user-input-file-badge-eye" aria-label="Include current file notes.md" aria-pressed="true"',
    )
    expect(html).toContain(
      'class="smtcmp-chat-user-input-file-badge-delete" aria-label="Remove notes.md (Current File)"',
    )

    // Verify three sibling <button> elements with zero nested <button>
    const buttonOpenings = html.match(/<button\b/g) ?? []
    const buttonClosings = html.match(/<\/button>/g) ?? []
    expect(buttonOpenings).toHaveLength(3)
    expect(buttonClosings).toHaveLength(3)
    expect(html).not.toMatch(/<button\b[^>]*>(?:(?!<\/button>).)*<button\b/)
  })

  it('passes primaryTitle as a native title tooltip on ComposerBadge primary button', () => {
    const html = renderToStaticMarkup(
      <ComposerBadge onClick={() => {}} primaryTitle="projects/alpha/README.md">
        <span>README.md</span>
      </ComposerBadge>,
    )

    expect(html).toContain(
      'class="smtcmp-chat-user-input-file-badge-main" title="projects/alpha/README.md"',
    )
  })

  it('renders optional ComposerBadge action button as a sibling native button with accessible label', () => {
    const html = renderToStaticMarkup(
      <ComposerBadge
        onClick={() => {}}
        visibilityToggle={{
          isVisible: true,
          onToggle: () => {},
          ariaLabel: 'Include current file notes.md',
        }}
        action={{
          onClick: () => {},
          ariaLabel: 'Pin notes.md',
          title: 'Pin notes.md to chat',
          icon: <svg data-testid="pin-icon" aria-hidden="true" />,
          className: 'smtcmp-chat-user-input-file-badge-pin',
        }}
        onDelete={() => {}}
        deleteAriaLabel="Remove notes.md (Current File)"
      >
        <span>notes.md</span>
      </ComposerBadge>,
    )

    expect(html).toContain(
      'class="smtcmp-chat-user-input-file-badge-action smtcmp-chat-user-input-file-badge-pin" aria-label="Pin notes.md" title="Pin notes.md to chat"',
    )

    const buttonOpenings = html.match(/<button\b/g) ?? []
    const buttonClosings = html.match(/<\/button>/g) ?? []
    expect(buttonOpenings).toHaveLength(4)
    expect(buttonClosings).toHaveLength(4)
    expect(html).not.toMatch(/<button\b[^>]*>(?:(?!<\/button>).)*<button\b/)
  })
})
