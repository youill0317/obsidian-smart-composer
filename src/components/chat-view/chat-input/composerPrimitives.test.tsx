import { renderToStaticMarkup } from 'react-dom/server'

import { ChatActionButton } from './ChatActionButton'
import { ComposerBadge } from './ComposerBadge'
import {
  ComposerTokenCounter,
  formatCompactTokenCount,
  formatTokenCounterLabel,
  getTokenBreakdownLines,
} from './ComposerTokenCounter'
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

  it('hides ComposerTokenCounter when draft is empty and no prior assistant usage exists', () => {
    const html = renderToStaticMarkup(
      <ComposerTokenCounter
        draftTokens={0}
        attachedFileTokens={0}
        thresholdTokens={8192}
        exceedsRagThreshold={false}
        isApproximate={false}
        latestPromptTokens={null}
      />,
    )

    expect(html).toBe('')
  })

  it('renders plain-text muted readout for active draft tokens without badges or icons', () => {
    const html = renderToStaticMarkup(
      <ComposerTokenCounter
        draftTokens={200}
        attachedFileTokens={1000}
        thresholdTokens={8192}
        exceedsRagThreshold={false}
        isApproximate={false}
        latestPromptTokens={3450}
      />,
    )

    expect(html).toContain('class="smtcmp-chat-user-input-token-counter"')
    expect(html).toContain('~1.2k tok')
    expect(html).not.toContain('<svg')
    expect(html).not.toContain('<button')
  })

  it('shows latest prompt tokens when draft is empty after an assistant response', () => {
    const html = renderToStaticMarkup(
      <ComposerTokenCounter
        draftTokens={0}
        attachedFileTokens={0}
        thresholdTokens={8192}
        exceedsRagThreshold={false}
        isApproximate={false}
        latestPromptTokens={2450}
      />,
    )

    expect(html).toContain('2.5k tok')
    expect(
      formatTokenCounterLabel({
        draftTokens: 0,
        attachedFileTokens: 0,
        latestPromptTokens: null,
        excludedMentionables: ['vault'],
      }),
    ).toBe('~0 tok')
  })

  it('formats compact token counts and tooltip breakdown lines accurately', () => {
    expect(formatCompactTokenCount(0)).toBe('0')
    expect(formatCompactTokenCount(420)).toBe('420')
    expect(formatCompactTokenCount(1000)).toBe('1k')
    expect(formatCompactTokenCount(1200)).toBe('1.2k')
    expect(formatCompactTokenCount(125_000)).toBe('125k')
    expect(formatCompactTokenCount(1_200_000)).toBe('1.2M')

    const breakdown = getTokenBreakdownLines({
      draftTokens: 150,
      attachedFileTokens: 9200,
      thresholdTokens: 8192,
      exceedsRagThreshold: true,
      isApproximate: true,
      latestPromptTokens: 4321,
      excludedMentionables: ['vault', 'url', 'image'],
    })

    expect(breakdown.rows).toEqual([
      { label: 'Draft', value: '~150 tok' },
      { label: 'Attached context', value: '~9,200 / 8,192 tok (RAG)' },
      { label: 'Last prompt', value: '4,321 tok' },
    ])
    expect(breakdown.notes).toEqual([
      'Estimated for large input (>100k chars)',
      'Excludes @vault, URLs, images from local count',
    ])
  })
})
