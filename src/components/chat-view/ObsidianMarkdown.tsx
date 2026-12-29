import { App, Component, HoverParent, Keymap, MarkdownRenderer } from 'obsidian'
import { memo, useEffect, useRef } from 'react'

import { CHAT_VIEW_TYPE } from '../../constants'
import { useApp } from '../../contexts/app-context'
import { useChatView } from '../../contexts/chat-view-context'
import {
  isExecutableCodeBlockLanguage,
  neutralizeExecutableMarkdown,
} from '../../utils/markdown/neutralize-executable-blocks'

type ObsidianMarkdownProps = {
  content: string
  scale?: 'xs' | 'sm' | 'base'
}

function attachRenderComponent(parent: Component, child: Component): void {
  if (typeof parent.addChild === 'function') {
    parent.addChild(child)
  } else {
    child.load()
  }
}

function detachRenderComponent(parent: Component, child: Component): void {
  if (typeof parent.removeChild === 'function') {
    parent.removeChild(child)
  } else {
    child.unload()
  }
}

async function renderMarkdownContent({
  app,
  chatView,
  content,
  containerEl,
  isCancelled,
  onCommitComponent,
}: {
  app: App
  chatView: Component
  content: string
  containerEl: HTMLElement
  isCancelled: () => boolean
  onCommitComponent?: (component: Component) => void
}): Promise<Component | null> {
  const sourcePath = app.workspace.getActiveFile()?.path ?? ''
  const renderTarget =
    containerEl.ownerDocument?.createElement('div') ?? containerEl

  if (renderTarget === containerEl) {
    containerEl.innerHTML = ''
  }

  const renderComponent = new Component()
  attachRenderComponent(chatView, renderComponent)

  try {
    await MarkdownRenderer.render(
      app,
      neutralizeExecutableMarkdown(content),
      renderTarget,
      sourcePath,
      renderComponent,
    )

    if (isCancelled()) {
      detachRenderComponent(chatView, renderComponent)
      return null
    }

    if (renderTarget !== containerEl) {
      const childNodes = Array.from(renderTarget.childNodes)
      if (typeof containerEl.replaceChildren === 'function') {
        containerEl.replaceChildren(...childNodes)
      } else {
        containerEl.innerHTML = ''
        for (const child of childNodes) {
          containerEl.appendChild(child)
        }
      }
    }

    setupMarkdownLinks(app, containerEl, sourcePath, chatView)
  } catch (error) {
    detachRenderComponent(chatView, renderComponent)
    throw error
  }

  onCommitComponent?.(renderComponent)
  return renderComponent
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
  const activeRenderRef = useRef<{
    parent: Component
    child: Component
  } | null>(null)

  useEffect(() => {
    return () => {
      const active = activeRenderRef.current
      activeRenderRef.current = null
      if (active) {
        detachRenderComponent(active.parent, active.child)
      }
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const containerEl = containerRef.current
    if (!containerEl) {
      return
    }

    void renderMarkdownContent({
      app,
      chatView,
      content,
      containerEl,
      isCancelled: () => cancelled || containerRef.current !== containerEl,
      onCommitComponent: (nextComponent) => {
        const previous = activeRenderRef.current
        activeRenderRef.current = { parent: chatView, child: nextComponent }
        if (previous) {
          detachRenderComponent(previous.parent, previous.child)
        }
      },
    }).catch((err) => {
      if (!cancelled) {
        console.error('Failed to render markdown:', err)
      }
    })

    return () => {
      cancelled = true
    }
  }, [app, content, chatView])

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
  hoverParent: Component | HoverParent = { hoverPopover: null },
  showLinkHover = true,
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
            source: CHAT_VIEW_TYPE,
            hoverParent,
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

export { ObsidianCodeBlock, ObsidianMarkdown, renderMarkdownContent }
