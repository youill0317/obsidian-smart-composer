import { App, Platform, TFile, requestUrl } from 'obsidian'

import { plainTextToEditorState } from '../../components/chat-view/chat-input/utils/plain-text-to-editor-state'
import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'
import { ChatMessage, ChatUserMessage } from '../../types/chat'
import * as fetchUtils from '../fetch-utils'

import { PromptGenerator } from './promptGenerator'
import { YoutubeTranscript } from './youtube-transcript'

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

describe('PromptGenerator mobile URL handling', () => {
  const originalIsDesktop = Platform.isDesktop
  const requestUrlMock = requestUrl as jest.Mock

  afterEach(() => {
    Platform.isDesktop = originalIsDesktop
    jest.restoreAllMocks()
  })

  it('omits the websearch fallback block for mentioned URLs on mobile without fetching', async () => {
    Platform.isDesktop = false
    requestUrlMock.mockClear()
    const requestPublicUrlSpy = jest.spyOn(fetchUtils, 'requestPublicUrl')
    const youtubeSpy = jest.spyOn(
      YoutubeTranscript,
      'fetchTranscriptAndMetadata',
    )

    const app = {
      vault: { cachedRead: async () => '' },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App
    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const message: ChatUserMessage = {
      role: 'user',
      id: 'mobile-url-msg',
      content: plainTextToEditorState('Summarize these links'),
      promptContent: null,
      mentionables: [
        { type: 'url', url: 'https://example.com/article' },
        { type: 'url', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
      ],
    }

    const compiled = await generator.compileUserMessage({
      message,
      previousMessages: [],
    })

    const promptText = JSON.stringify(compiled.promptContent)
    expect(promptText).toContain('Summarize these links')
    expect(promptText).not.toContain('Potentially Relevant Websearch Results')
    expect(promptText).not.toContain('only supported on desktop')
    expect(requestPublicUrlSpy).not.toHaveBeenCalled()
    expect(youtubeSpy).not.toHaveBeenCalled()
    expect(requestUrlMock).not.toHaveBeenCalled()
  })

  it('fetches and compiles mentioned URLs on desktop', async () => {
    Platform.isDesktop = true
    const requestPublicUrlSpy = jest
      .spyOn(fetchUtils, 'requestPublicUrl')
      .mockResolvedValue({
        text: '<p>Example page body</p>',
      } as Awaited<ReturnType<typeof fetchUtils.requestPublicUrl>>)

    const app = {
      vault: { cachedRead: async () => '' },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App
    const generator = new PromptGenerator(
      jest.fn(),
      app,
      smartComposerSettingsSchema.parse({}),
    )

    const message: ChatUserMessage = {
      role: 'user',
      id: 'desktop-url-msg',
      content: plainTextToEditorState('Summarize this link'),
      promptContent: null,
      mentionables: [{ type: 'url', url: 'https://example.com/article' }],
    }

    const compiled = await generator.compileUserMessage({
      message,
      previousMessages: [],
    })

    const promptText = JSON.stringify(compiled.promptContent)
    expect(promptText).toContain('Potentially Relevant Websearch Results')
    expect(promptText).toContain('https://example.com/article')
    expect(promptText).toContain('Example page body')
    expect(requestPublicUrlSpy).toHaveBeenCalledWith({
      url: 'https://example.com/article',
    })
  })
})

describe('PromptGenerator full-text vs RAG threshold decision', () => {
  const THRESHOLD_TOKENS = 8192

  // Realistic Obsidian note templates with recorded cl100k_base token counts
  // per section so each test exercises the real 8,192-token decision boundary.
  const MULTILINGUAL_NOTES: {
    label: string
    path: string
    marker: string
    template: string
    // Repeats that push true cl100k_base count just above 8,192 (8,268–8,468)
    overThresholdRepeats: number
    // Repeats that keep the provable UTF-8 byte upper bound comfortably below 8,192 (5,528–6,516 bytes)
    underThresholdRepeats: number
  }[] = [
    {
      label: 'English Markdown note',
      path: 'notes/distributed-systems.md',
      marker: 'Consensus and Replication',
      overThresholdRepeats: 52, // 8,268 cl100k_base tokens
      underThresholdRepeats: 8, // 5,976 UTF-8 bytes (~1,272 cl100k_base tokens)
      template: `---
title: Distributed Systems Architecture
tags: [architecture, obsidian, rag]
---

# Distributed Systems Architecture

## Consensus and Replication

When mentioning [[Consensus Protocols]] and [[Storage Engines]] in Obsidian, engineers document failure modes, quorum reads, write-ahead logs, and compaction strategies. Keeping full notes in context works well for concise summaries, while larger references should switch to retrieval-augmented excerpts.

- Leader election timeouts and heartbeat intervals
- Snapshot transfer and log truncation under backpressure
- Idempotent retry keys for client-facing APIs

\`\`\`ts
export function computeBackoff(attempt: number, baseMs = 200): number {
  return Math.min(30_000, baseMs * 2 ** attempt)
}
\`\`\`
`,
    },
    {
      label: 'Chinese (Han) Markdown note',
      path: 'notes/zh-rag-architecture.md',
      marker: '分块与上下文边界',
      overThresholdRepeats: 30, // 8,340 cl100k_base tokens
      underThresholdRepeats: 8, // 5,544 UTF-8 bytes (~2,224 cl100k_base tokens)
      template: `---
title: 知识库检索架构笔记
tags: [中文, 架构, RAG]
---

# 知识库检索架构笔记

## 分块与上下文边界

在 Obsidian 中整理大型技术笔记时，如果单篇或多篇选中文档的真实标记数超过了设定阈值，系统应当自动切换到向量检索并只发送相关片段，而不是把整篇长文直接塞进对话上下文。常见场景包括 [[向量索引设计]]、[[量子计算综述]] 与会议纪要整理。

- 汉字与全角标点在 BPE 词表中通常需要更多标记
- 专业术语与低频汉字（如拓扑绝缘体、分数量子霍尔效应）切分更细
- 保守阈值策略可以避免临界文档被误判为全文发送
`,
    },
    {
      label: 'Japanese (Kanji/Kana) Markdown note',
      path: 'notes/ja-design-review.md',
      marker: 'コンテキスト長と検索切り替え',
      overThresholdRepeats: 29, // 8,468 cl100k_base tokens
      underThresholdRepeats: 8, // 5,888 UTF-8 bytes (~2,336 cl100k_base tokens)
      template: `---
title: 設計レビュー議事録
tags: [日本語, 設計, RAG]
---

# 設計レビュー議事録

## コンテキスト長と検索切り替え

Obsidian のノートを複数参照してチャットを実行する際、選択されたノートの合計トークン数がしきい値を超えた場合は全文送信ではなく関連抜粋の検索（RAG）へ切り替える必要があります。[[検索パイプライン]] や [[評価指標]] のドキュメントを参照してください。

- 漢字・ひらがな・カタカナ・英数字が混在する技術文書
- しきい値付近での過小評価を防ぐ保守的な見積もり方針
- モバイル環境でも高速に動作する依存ゼロの実装
`,
    },
    {
      label: 'Korean (Hangul) Markdown note',
      path: 'notes/ko-knowledge-base.md',
      marker: '전체 본문 전송과 검색 전환 기준',
      overThresholdRepeats: 31, // 8,277 cl100k_base tokens
      underThresholdRepeats: 8, // 5,528 UTF-8 bytes (~2,136 cl100k_base tokens)
      template: `---
title: 지식 베이스 검색 설계
tags: [한국어, 아키텍처, RAG]
---

# 지식 베이스 검색 설계

## 전체 본문 전송과 검색 전환 기준

Obsidian에서 여러 노트를 멘션할 때 전체 토큰 수가 설정된 임계값을 초과하면 전체 본문 대신 관련 발췌본을 검색해 전달해야 합니다. [[임베딩 파이프라인]] 및 [[프롬프트 생성기]] 문서를 함께 참고하세요.

- 한글 음절은 바이트 단위 분할로 인해 단순 문자 수 추정이 부정확할 수 있음
- 임계값 경계에서 과소평가를 방지하는 보수적 정책 적용
- 번들 크기 절감과 빠른 실행 속도를 동시에 유지
`,
    },
    {
      label: 'German & French accented Markdown note',
      path: 'notes/eu-wissensverwaltung.md',
      marker: 'Schwellenwertüberschreitung',
      overThresholdRepeats: 45, // 8,370 cl100k_base tokens
      underThresholdRepeats: 8, // 5,864 UTF-8 bytes (~1,488 cl100k_base tokens)
      template: `---
title: Wissensverwaltung & Architecture Européenne
tags: [deutsch, français, rag]
---

# Wissensverwaltung & Architecture

## Schwellenwertüberschreitung und Kontextfensterbegrenzung

Die Wissensverwaltung in großen Obsidian-Tresoren erfordert zuverlässige Schätzungen der Token-Anzahl, damit umfangreiche Besprechungsprotokolle und Literaturverzeichnisse rechtzeitig über semantische Suche statt als Volltext übertragen werden.

L'architecture logicielle moderne repose sur la modularité, la résilience et l'observabilité. Lorsqu'un utilisateur sélectionne plusieurs notes volumineuses, le système doit basculer vers une recherche sémantique par extraits pertinents plutôt que de dépasser la limite configurée.
`,
    },
    {
      label: 'Mixed multilingual note (AR/HE/HI/TH/EL/RU/VI)',
      path: 'notes/mixed-multilingual.md',
      marker: 'Multilingual Knowledge Notes',
      overThresholdRepeats: 14, // 8,344 cl100k_base tokens
      underThresholdRepeats: 4, // 6,516 UTF-8 bytes (~2,384 cl100k_base tokens)
      template: `---
title: Multilingual Research Notes
tags: [multilingual, i18n, rag]
---

# Multilingual Knowledge Notes

- Arabic: تساعد أنظمة إدارة المعرفة الحديثة المستخدمين على تنظيم الملاحظات والوثائق التقنية بكفاءة عالية.
- Hebrew: מערכות ניהול ידע מודרניות מאפשרות למשתמשים לארגן הערות ומסמכים טכניים בצורה יעילה.
- Hindi: आधुनिक ज्ञान प्रबंधन प्रणालियाँ उपयोगकर्ताओं को तकनीकी नोट्स और दस्तावेज़ों को व्यवस्थित करने में मदद करती हैं।
- Thai: ระบบจัดการความรู้สมัยใหม่ช่วยให้ผู้ใช้จัดระเบียบบันทึกและเอกสารทางเทคนิคได้อย่างมีประสิทธิภาพ
- Greek: Η διαχείριση γνώσης σε ψηφιακά σημειωματάρια επιτρέπει στους χρήστες να οργανώνουν σύνθετες πληροφορίες.
- Russian: Современные системы управления знаниями позволяют эффективно структурировать заметки и связывать идеи.
- Vietnamese: Hệ thống quản lý ghi chú thông minh giúp người dùng tổ chức kiến thức hiệu quả và tìm kiếm ngữ nghĩa nhanh chóng.
`,
    },
  ]

  function createHarness(fileMap: Record<string, string>) {
    const processQuery = jest.fn().mockResolvedValue([
      {
        id: 1,
        path: Object.keys(fileMap)[0] ?? 'note.md',
        mtime: 0,
        content: 'Retrieved excerpt snippet',
        model: 'test-embed',
        dimension: 1536,
        metadata: { startLine: 1, endLine: 3 },
        similarity: 0.92,
      },
    ])
    const getRagEngine = jest.fn().mockResolvedValue({ processQuery })
    const app = {
      vault: {
        cachedRead: async (file: TFile) => fileMap[file.path] ?? '',
      },
      workspace: { getLeavesOfType: () => [] },
    } as unknown as App
    const settings = smartComposerSettingsSchema.parse({
      ragOptions: { thresholdTokens: THRESHOLD_TOKENS },
    })
    const generator = new PromptGenerator(getRagEngine, app, settings)
    return { generator, getRagEngine, processQuery }
  }

  it.each(MULTILINGUAL_NOTES)(
    'switches to RAG excerpts when $label exceeds thresholdTokens near the boundary',
    async ({ path, marker, template, overThresholdRepeats }) => {
      const content = template.repeat(overThresholdRepeats)
      const { generator, getRagEngine, processQuery } = createHarness({
        [path]: content,
      })

      const message: ChatUserMessage = {
        role: 'user',
        id: `over-${path}`,
        content: plainTextToEditorState('Summarize the key points'),
        promptContent: null,
        mentionables: [{ type: 'file', file: { path } as TFile }],
      }

      const result = await generator.compileUserMessagePrompt({ message })

      expect(result.shouldUseRAG).toBe(true)
      expect(getRagEngine).toHaveBeenCalledTimes(1)
      expect(processQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: { files: [path], folders: [] },
        }),
      )
      const promptText = JSON.stringify(result.promptContent)
      expect(promptText).toContain(
        'Potentially Relevant Snippets from the current vault',
      )
      expect(promptText).toContain('Retrieved excerpt snippet')
      expect(promptText).not.toContain(marker)
    },
  )

  it.each(MULTILINGUAL_NOTES)(
    'sends full note content when $label is comfortably below thresholdTokens',
    async ({ path, marker, template, underThresholdRepeats }) => {
      const content = template.repeat(underThresholdRepeats)
      const { generator, getRagEngine, processQuery } = createHarness({
        [path]: content,
      })

      const message: ChatUserMessage = {
        role: 'user',
        id: `under-${path}`,
        content: plainTextToEditorState('Summarize the key points'),
        promptContent: null,
        mentionables: [{ type: 'file', file: { path } as TFile }],
      }

      const result = await generator.compileUserMessagePrompt({ message })

      expect(result.shouldUseRAG).toBe(false)
      expect(getRagEngine).not.toHaveBeenCalled()
      expect(processQuery).not.toHaveBeenCalled()
      const promptText = JSON.stringify(result.promptContent)
      expect(promptText).toContain(marker)
      expect(promptText).not.toContain(
        'Potentially Relevant Snippets from the current vault',
      )
    },
  )

  it('switches to RAG excerpts when multiple multilingual notes cumulatively exceed thresholdTokens', async () => {
    const zhNote = MULTILINGUAL_NOTES[1]
    const euNote = MULTILINGUAL_NOTES[4]
    // Each note individually fits under 8,192 bytes (5,544 + 5,864 = 11,408 > 8,192)
    const fileMap = {
      [zhNote.path]: zhNote.template.repeat(zhNote.underThresholdRepeats),
      [euNote.path]: euNote.template.repeat(euNote.underThresholdRepeats),
    }
    const { generator, processQuery } = createHarness(fileMap)

    const message: ChatUserMessage = {
      role: 'user',
      id: 'multi-note-over',
      content: plainTextToEditorState('Compare both notes'),
      promptContent: null,
      mentionables: [
        { type: 'file', file: { path: zhNote.path } as TFile },
        { type: 'file', file: { path: euNote.path } as TFile },
      ],
    }

    const result = await generator.compileUserMessagePrompt({ message })

    expect(result.shouldUseRAG).toBe(true)
    expect(processQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: { files: [zhNote.path, euNote.path], folders: [] },
      }),
    )
    const promptText = JSON.stringify(result.promptContent)
    expect(promptText).toContain(
      'Potentially Relevant Snippets from the current vault',
    )
    expect(promptText).not.toContain(zhNote.marker)
    expect(promptText).not.toContain(euNote.marker)
  })

  it('switches to RAG excerpts for a synthetic note of 8,300 space-separated Cyrillic letters', async () => {
    const path = 'notes/synthetic-cyrillic.md'
    const syntheticNote = Array.from({ length: 8300 }, () => 'я').join(' ')
    const { generator, getRagEngine, processQuery } = createHarness({
      [path]: syntheticNote,
    })

    const message: ChatUserMessage = {
      role: 'user',
      id: 'synthetic-cyrillic-over',
      content: plainTextToEditorState('Summarize this note'),
      promptContent: null,
      mentionables: [{ type: 'file', file: { path } as TFile }],
    }

    const result = await generator.compileUserMessagePrompt({ message })

    expect(result.shouldUseRAG).toBe(true)
    expect(getRagEngine).toHaveBeenCalledTimes(1)
    expect(processQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: { files: [path], folders: [] },
      }),
    )
    const promptText = JSON.stringify(result.promptContent)
    expect(promptText).toContain(
      'Potentially Relevant Snippets from the current vault',
    )
    expect(promptText).not.toContain('я я я')
  })
})
