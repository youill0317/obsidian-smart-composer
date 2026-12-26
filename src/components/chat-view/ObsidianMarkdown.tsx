import { App, Keymap, MarkdownRenderer } from 'obsidian'
import { memo, useCallback, useEffect, useRef } from 'react'

import { useApp } from '../../contexts/app-context'
import { useChatView } from '../../contexts/chat-view-context'
import {
  isExecutableCodeBlockLanguage,
  neutralizeExecutableMarkdown,
} from '../../utils/common/neutralize-executable-markdown'

type ObsidianMarkdownProps = {
  content: string
  scale?: 'xs' | 'sm' | 'base'
}

/**
 * Renders Obsidian Markdown content using the Obsidian MarkdownRenderer.
 *
 * @param content - The Obsidian Markdown content to render.
 * @param scale - The scale of the markdown content.
 * @returns A React component that renders the Obsidian Markdown content.
 */
const ObsidianMarkdown = memo(function ObsidianMarkdown({
  content,
  scale = 'base',
}: ObsidianMarkdownProps) {
  const app = useApp()
  const chatView = useChatView()
  const containerRef = useRef<HTMLDivElement>(null)
  const isMountedRef = useRef(true)
  const latestRenderIdRef = useRef(0)
  const lastCommittedRenderIdRef = useRef(0)
  const isRenderingRef = useRef(false)
  const pendingRenderRef = useRef<{
    renderId: number
    content: string
    app: App
    chatView: ReturnType<typeof useChatView>
  } | null>(null)

  const drainRenderQueue = useCallback(async () => {
    if (isRenderingRef.current) return
    isRenderingRef.current = true
    try {
      while (pendingRenderRef.current && isMountedRef.current) {
        const job = pendingRenderRef.current
        pendingRenderRef.current = null

        const container = containerRef.current
        if (!container) break

        const ownerDocument = container.ownerDocument ?? document
        const offscreenContainer = ownerDocument.createElement('div')
        const sourcePath = job.app.workspace.getActiveFile()?.path ?? ''

        try {
          await MarkdownRenderer.render(
            job.app,
            neutralizeExecutableMarkdown(job.content),
            offscreenContainer,
            sourcePath,
            job.chatView,
          )
        } catch (error) {
          console.error('Failed to render markdown', error)
          continue
        }

        if (
          !isMountedRef.current ||
          job.renderId <= lastCommittedRenderIdRef.current ||
          containerRef.current !== container
        ) {
          continue
        }

        setupMarkdownLinks(job.app, offscreenContainer, sourcePath)

        if (
          !isMountedRef.current ||
          job.renderId <= lastCommittedRenderIdRef.current ||
          containerRef.current !== container
        ) {
          continue
        }

        const renderedNodes = Array.from(offscreenContainer.childNodes)
        if (typeof container.replaceChildren === 'function') {
          container.replaceChildren(...renderedNodes)
        } else {
          while (container.firstChild) {
            container.removeChild(container.firstChild)
          }
          for (const node of renderedNodes) {
            container.appendChild(node)
          }
        }
        lastCommittedRenderIdRef.current = job.renderId
      }
    } finally {
      isRenderingRef.current = false
    }
  }, [])

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      latestRenderIdRef.current += 1
      lastCommittedRenderIdRef.current = latestRenderIdRef.current
      pendingRenderRef.current = null
    }
  }, [])

  useEffect(() => {
    const renderId = ++latestRenderIdRef.current
    pendingRenderRef.current = {
      renderId,
      content,
      app,
      chatView,
    }
    void drainRenderQueue()
  }, [app, chatView, content, drainRenderQueue])

  return (
    <div
      ref={containerRef}
      className={`markdown-rendered smtcmp-markdown-rendered smtcmp-scale-${scale}`}
    />
  )
})

/**
 * Adds click and hover handlers to internal links rendered by MarkdownRenderer.render().
 * Required because rendered links are not interactive by default.
 *
 * @see https://forum.obsidian.md/t/internal-links-dont-work-in-custom-view/90169/3
 */
function setupMarkdownLinks(
  app: App,
  containerEl: HTMLElement,
  sourcePath: string,
  showLinkHover?: boolean,
) {
  containerEl.querySelectorAll('a.internal-link').forEach((el) => {
    el.addEventListener('click', (evt: MouseEvent) => {
      evt.preventDefault()
      const linktext = el.getAttribute('href')
      if (linktext) {
        app.workspace.openLinkText(linktext, sourcePath, Keymap.isModEvent(evt))
      }
    })

    if (showLinkHover) {
      el.addEventListener('mouseover', (event: MouseEvent) => {
        event.preventDefault()
        const linktext = el.getAttribute('href')
        if (linktext) {
          app.workspace.trigger('hover-link', {
            event,
            source: 'preview',
            hoverParent: { hoverPopover: null },
            targetEl: event.currentTarget,
            linktext: linktext,
            sourcePath: sourcePath,
          })
        }
      })
    }
  })
}

const SAFE_CODE_BLOCK_LANGUAGE_REGEX = /^[A-Za-z0-9_+-]+$/

function getCodeBlockFence(content: string): string {
  let maxRun = 0
  const matches = content.match(/`+/g)
  if (matches) {
    for (const match of matches) {
      if (match.length > maxRun) {
        maxRun = match.length
      }
    }
  }
  return '`'.repeat(Math.max(3, maxRun + 1))
}

function sanitizeCodeBlockLanguage(language?: string): string {
  if (!language) {
    return ''
  }
  if (
    !SAFE_CODE_BLOCK_LANGUAGE_REGEX.test(language) ||
    isExecutableCodeBlockLanguage(language)
  ) {
    return ''
  }
  return language
}

function formatCodeBlockMarkdown(content: string, language?: string): string {
  const fence = getCodeBlockFence(content)
  const safeLanguage = sanitizeCodeBlockLanguage(language)
  const normalizedContent = content.replace(/\r\n?/g, '\n')
  const body =
    normalizedContent.length === 0 || normalizedContent.endsWith('\n')
      ? normalizedContent
      : `${normalizedContent}\n`
  return `${fence}${safeLanguage}\n${body}${fence}`
}

function ObsidianCodeBlock({
  content,
  language,
  scale = 'sm',
}: {
  content: string
  language?: string
  scale?: 'xs' | 'sm' | 'base'
}) {
  return (
    <div className="smtcmp-obsidian-code-block">
      <ObsidianMarkdown
        content={formatCodeBlockMarkdown(content, language)}
        scale={scale}
      />
    </div>
  )
}

export { ObsidianCodeBlock, ObsidianMarkdown }
