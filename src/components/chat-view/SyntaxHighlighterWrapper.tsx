import { loadPrism } from 'obsidian'
import { ReactNode, memo, useEffect, useMemo, useState } from 'react'

type PrismToken = {
  type: string
  content: PrismTokenStream
  alias?: string | string[]
}

type PrismTokenStream = string | PrismToken | (string | PrismToken)[]

type PrismGrammar = Record<string, unknown>

export type PrismLike = {
  languages?: Record<string, PrismGrammar | undefined>
  tokenize?: (text: string, grammar: PrismGrammar) => (string | PrismToken)[]
}

const SAFE_LANGUAGE_REGEX = /^[a-z0-9_+-]+$/

const LANGUAGE_ALIAS_FALLBACKS: Record<string, string> = {
  'c++': 'cpp',
  'c#': 'csharp',
  'objective-c': 'objectivec',
  objc: 'objectivec',
  md: 'markdown',
}

let cachedPrism: PrismLike | null = null
let prismLoadPromise: Promise<PrismLike | null> | null = null

async function getObsidianPrism(): Promise<PrismLike | null> {
  if (cachedPrism) {
    return cachedPrism
  }
  if (!prismLoadPromise) {
    prismLoadPromise = Promise.resolve()
      .then(() => loadPrism() as Promise<unknown>)
      .then((loaded) => {
        if (loaded && typeof loaded === 'object') {
          cachedPrism = loaded
          return cachedPrism
        }
        prismLoadPromise = null
        return null
      })
      .catch(() => {
        prismLoadPromise = null
        return null
      })
  }
  return prismLoadPromise
}

export function resetPrismLoaderCacheForTests(): void {
  cachedPrism = null
  prismLoadPromise = null
}

function normalizePrismLanguage(language?: string): string | undefined {
  const normalized = language?.trim().toLowerCase()
  if (!normalized || !SAFE_LANGUAGE_REGEX.test(normalized)) {
    return undefined
  }
  return normalized
}

function resolvePrismGrammar(
  prism: PrismLike | null,
  normalizedLanguage?: string,
): { grammar: PrismGrammar; grammarKey: string } | null {
  if (!prism?.languages || !normalizedLanguage) {
    return null
  }
  const candidates = [normalizedLanguage]
  const fallback = LANGUAGE_ALIAS_FALLBACKS[normalizedLanguage]
  if (fallback && fallback !== normalizedLanguage) {
    candidates.push(fallback)
  }

  for (const key of candidates) {
    if (Object.prototype.hasOwnProperty.call(prism.languages, key)) {
      const grammar = prism.languages[key]
      if (grammar && typeof grammar === 'object') {
        return { grammar, grammarKey: key }
      }
    }
  }
  return null
}

function isPrismToken(value: unknown): value is PrismToken {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as PrismToken).type === 'string' &&
    'content' in value
  )
}

function renderPrismTokens(
  tokens: PrismTokenStream,
  keyPrefix = '',
): ReactNode {
  if (typeof tokens === 'string') {
    return tokens
  }
  if (Array.isArray(tokens)) {
    return tokens.map((token, index) => {
      const key = `${keyPrefix}${index}`
      if (typeof token === 'string') {
        return token
      }
      if (isPrismToken(token)) {
        return renderSinglePrismToken(token, key)
      }
      return String(token)
    })
  }
  if (isPrismToken(tokens)) {
    return renderSinglePrismToken(tokens, `${keyPrefix}0`)
  }
  return String(tokens)
}

function renderSinglePrismToken(token: PrismToken, key: string): ReactNode {
  const aliases = Array.isArray(token.alias)
    ? token.alias
    : token.alias
      ? [token.alias]
      : []
  const className = ['token', token.type, ...aliases].filter(Boolean).join(' ')
  return (
    <span key={key} className={className}>
      {renderPrismTokens(token.content, `${key}-`)}
    </span>
  )
}

function SyntaxHighlighterWrapper({
  language,
  hasFilename,
  wrapLines,
  isStreaming = false,
  children,
}: {
  language: string | undefined
  hasFilename: boolean
  wrapLines: boolean
  isStreaming?: boolean
  children: string
}) {
  const normalizedLanguage = normalizePrismLanguage(language)
  const [prism, setPrism] = useState<PrismLike | null>(() => cachedPrism)

  useEffect(() => {
    if (prism || !normalizedLanguage) {
      return
    }
    let cancelled = false
    void getObsidianPrism().then((loaded) => {
      if (!cancelled && loaded) {
        setPrism(loaded)
      }
    })
    return () => {
      cancelled = true
    }
  }, [prism, normalizedLanguage])

  const { renderedCode, languageClassName } = useMemo(() => {
    const resolved = resolvePrismGrammar(prism, normalizedLanguage)
    const langClass = resolved
      ? `language-${resolved.grammarKey}`
      : normalizedLanguage
        ? `language-${normalizedLanguage}`
        : undefined

    if (isStreaming || !resolved || typeof prism?.tokenize !== 'function') {
      return { renderedCode: children, languageClassName: langClass }
    }

    try {
      const tokens = prism.tokenize(children, resolved.grammar)
      return {
        renderedCode: renderPrismTokens(tokens),
        languageClassName: langClass,
      }
    } catch {
      return { renderedCode: children, languageClassName: langClass }
    }
  }, [children, isStreaming, normalizedLanguage, prism])

  const isMarkdown =
    normalizedLanguage === 'markdown' || normalizedLanguage === 'md'

  const containerClassName = [
    'smtcmp-code-block-raw',
    wrapLines ? 'smtcmp-code-block-raw-wrap' : '',
    hasFilename ? 'smtcmp-code-block-raw-has-filename' : '',
    isMarkdown ? 'smtcmp-code-block-raw-markdown' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={containerClassName}>
      <pre className={languageClassName}>
        <code className={languageClassName}>{renderedCode}</code>
      </pre>
    </div>
  )
}

export const MemoizedSyntaxHighlighterWrapper = memo(SyntaxHighlighterWrapper)
