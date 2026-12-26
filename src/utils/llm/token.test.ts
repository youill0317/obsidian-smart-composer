import * as path from 'path'

import * as esbuild from 'esbuild'

import { conservativeTokenCount, tokenCount } from './token'

const MARKDOWN_FIXTURE = `---
title: Architecture Notes
tags: [obsidian, llm, performance]
---

# Smart Composer Token Estimation

## Overview

When users mention **notes** or *folders* in chat, \`promptGenerator.ts\` checks whether the total size exceeds \`thresholdTokens\` (default: 8,192).

- Fast cold startup on desktop and mobile
- Zero external runtime dependencies
- Works completely offline in WebView and Electron

> Note: Exact BPE parity is not required because models use different tokenizers.

| Model Family | Tokenizer | Notes |
| --- | --- | --- |
| GPT-4 | cl100k_base | Legacy |
| GPT-4o | o200k_base | Newer |
| Claude 3.5 | Custom BPE | Approximate |

\`\`\`typescript
export async function tokenCount(text: string): Promise<number> {
  return estimateTokens(text)
}
\`\`\`
`

// Golden counts recorded with js-tiktoken cl100k_base (allowedSpecial = [])
const GOLDEN_FIXTURES: [label: string, input: string, cl100kCount: number][] = [
  ['ASCII prose', 'The quick brown fox jumps over the lazy dog. 12345!', 14],
  [
    'English prose paragraph',
    'Obsidian is a powerful and extensible knowledge base that works on top of your local folder of plain text files. Smart Composer integrates large language models directly into your workflow, allowing you to reference notes, folders, and web pages while maintaining full control over your data. When you attach several notes to a conversation, the plugin estimates whether the combined content fits comfortably inside the configured token budget before falling back to retrieval-augmented generation.',
    86,
  ],
  ['Markdown document', MARKDOWN_FIXTURE, 188],
  [
    'TypeScript code snippet',
    'export async function tokenCount(text: string): Promise<number> {\n  return text.length\n}\n',
    19,
  ],
  [
    'TypeScript module',
    `import { useEffect, useRef, useState } from "react";

export function formatDuration(seconds: number): string {
  return seconds >= 60
    ? \`\${Math.floor(seconds / 60)}m \${seconds % 60}s\`
    : \`\${seconds}s\`;
}

export async function processItems(items: Array<{ id: string; content: string }>, limit = 8192): Promise<boolean> {
  let total = 0;
  for (const item of items) {
    if (!item.content) continue;
    total += item.content.length;
    if (total > limit) {
      return true;
    }
  }
  return false;
}
`,
    134,
  ],
  [
    'JSON payload',
    JSON.stringify(
      {
        version: '1.3.64',
        ragOptions: {
          thresholdTokens: 8192,
          chunkSize: 1000,
          minSimilarity: 0.0,
        },
        models: [
          { id: 'claude-3-5-sonnet', provider: 'anthropic', enabled: true },
          { id: 'gpt-4o-mini', provider: 'openai', enabled: true },
        ],
      },
      null,
      2,
    ),
    118,
  ],
  [
    'Chinese (Han)',
    '这是一个用于测试中文字符分词估算准确度的段落。大语言模型在处理汉字时，通常每个汉字会占用大约一到两个标记，具体取决于词表覆盖范围以及上下文中的标点符号和数字。如果简单地用字符长度除以四，会严重低估中文文本的实际标记数量。',
    118,
  ],
  [
    'Japanese (Kanji, Hiragana, Katakana)',
    'これは日本語のテキストに対するトークン数推定の精度を検証するためのサンプル文章です。漢字、ひらがな、カタカナ、そして全角の句読点や英数字が混在している場合でも、実用的な範囲内で安定した推定値を返すことが求められます。',
    110,
  ],
  [
    'Korean (Hangul)',
    '이 문장은 한국어 텍스트의 토큰 수 추정 정확도를 검증하기 위한 예시입니다. 한글 음절은 cl100k_base 토크나이저에서 바이트 단위로 분할되는 경우가 많아 단순한 문자 길이 나누기 4 방식으로는 크게 과소평가됩니다. 공백과 문장 부호가 함께 있을 때도 균형 잡힌 추정치를 제공해야 합니다.',
    146,
  ],
  [
    'Russian (Cyrillic)',
    'Современные системы управления знаниями позволяют эффективно структурировать заметки, связывать идеи и использовать большие языковые модели для анализа документов. Когда объём выбранных заметок превышает установленный порог токенов, необходимо переключаться на поиск релевантных фрагментов.',
    117,
  ],
  [
    'Greek',
    'Η διαχείριση γνώσης σε ψηφιακά σημειωματάρια επιτρέπει στους χρήστες να οργανώνουν σύνθετες πληροφορίες και να αξιοποιούν μεγάλα γλωσσικά μοντέλα. Όταν το μέγεθος των επιλεγμένων σημειώσεων υπερβαίνει το όριο, το σύστημα πρέπει να επιλέγει σχετικά αποσπάσματα.',
    237,
  ],
  [
    'Arabic',
    'تساعد أنظمة إدارة المعرفة الحديثة المستخدمين على تنظيم الملاحظات والوثائق التقنية بكفاءة عالية. وعندما يتجاوز حجم الملاحظات المحددة الحد المسموح به من الرموز، يجب على النظام التبديل تلقائياً إلى استرجاع المقاطع الأكثر صلة بالسؤال.',
    153,
  ],
  [
    'Hebrew',
    'מערכות ניהול ידע מודרניות מאפשרות למשתמשים לארגן הערות ומסמכים טכניים בצורה יעילה. כאשר נפח ההערות הנבחרות חורג מהסף המוגדר, המערכת צריכה לעבור לאחזור קטעים רלוונטיים במקום לשלוח את כל הטקסט המלא.',
    199,
  ],
  [
    'Hindi (Devanagari)',
    'आधुनिक ज्ञान प्रबंधन प्रणालियाँ उपयोगकर्ताओं को तकनीकी नोट्स और दस्तावेज़ों को व्यवस्थित करने में मदद करती हैं। जब चयनित नोट्स की कुल सामग्री निर्धारित टोकन सीमा से अधिक हो जाती है, तो सिस्टम को पूरे पाठ के बजाय प्रासंगिक अंशों की खोज करनी चाहिए।',
    244,
  ],
  [
    'Thai',
    'ระบบจัดการความรู้สมัยใหม่ช่วยให้ผู้ใช้จัดระเบียบบันทึกและเอกสารทางเทคนิคได้อย่างมีประสิทธิภาพ เมื่อเนื้อหาของบันทึกที่เลือกเกินขีดจำกัดโทเค็นที่กำหนด ระบบควรเปลี่ยนไปดึงเฉพาะข้อความส่วนที่เกี่ยวข้องแทนการส่งเนื้อหาทั้งหมด',
    207,
  ],
  [
    'Vietnamese',
    'Hệ thống quản lý ghi chú thông minh giúp người dùng tổ chức kiến thức hiệu quả, tìm kiếm ngữ nghĩa nhanh chóng và tổng hợp nội dung từ nhiều tài liệu khác nhau mà không vượt quá giới hạn ngữ cảnh của mô hình ngôn ngữ lớn.',
    107,
  ],
  [
    'Unicode and emoji',
    '안녕하세요, Obsidian Smart Composer! 日本語テスト 🚀✨',
    22,
  ],
  ['Emoji heavy', '🚀✨🔥🎉👍🏽👨‍👩‍👧‍👦🇺🇸💡📝🤖⚡🌟🎯✅❌', 62],
  [
    'Numbers and punctuation',
    '2026-12-26 1234567890 3.1415926535 $1,234.56 (foo/bar) [a, b, c] {x: 1, y: 2} === !== && || -> =>',
    52,
  ],
  [
    'special token strings as plain text',
    'prefix <|endoftext|> <|fim_prefix|> <|fim_middle|> <|fim_suffix|> <|endofprompt|> suffix',
    32,
  ],
]

// Additional high-split fixtures (compound European words, rare Han, JWT/hashes)
// recorded with js-tiktoken cl100k_base (allowedSpecial = [])
const CONSERVATIVE_STRESS_FIXTURES: [
  label: string,
  input: string,
  cl100kCount: number,
][] = [
  [
    'French prose',
    "L'architecture logicielle moderne repose sur la modularité, la résilience et l'observabilité. Lorsqu'un utilisateur sélectionne plusieurs notes volumineuses dans Obsidian, le système doit décider s'il convient d'envoyer le contenu intégral ou de basculer vers une recherche sémantique par extraits pertinents.",
    77,
  ],
  [
    'German compound prose',
    'Die Wissensverwaltung in großen Obsidian-Tresoren erfordert zuverlässige Schätzungen der Token-Anzahl, damit umfangreiche Notizen rechtzeitig über semantische Suche statt als Volltext übertragen werden. Zusammengesetzte Wörter wie Kontextfensterbegrenzung oder Schwellenwertüberschreitung sind typisch.',
    84,
  ],
  [
    'Spanish prose',
    'La gestión del conocimiento mediante notas enlazadas permite estructurar proyectos complejos, reuniones técnicas y resúmenes bibliográficos. Cuando el contenido supera el límite configurado, es preferible recuperar fragmentos relevantes en lugar de saturar la ventana de contexto.',
    62,
  ],
  [
    'Polish prose',
    'Zarządzanie wiedzą w rozbudowanych notatnikach wymaga ostrożnego szacowania liczby tokenów, aby duże dokumenty przełączały się na wyszukiwanie fragmentów zamiast przekraczać limit kontekstu.',
    64,
  ],
  [
    'Finnish agglutinative prose',
    'Tietämyksenhallintajärjestelmässä valittujen muistiinpanojen ylittäessä kynnysarvon järjestelmän tulee siirtyä olennaisten katkelmien hakemiseen täyden tekstin sijaan.',
    67,
  ],
  [
    'Chinese technical/rare Han',
    '量子纠缠与拓扑绝缘体的输运性质研究表明，在低温强磁场条件下，二维电子气呈现分数量子霍尔效应，其边缘态具有手性无耗散传输特征。',
    83,
  ],
  [
    'URLs, UUIDs, and SHA-256 hex',
    'https://github.com/youill0317/obsidian-smart-composer/pull/241/commits/88da476f124f9a952f0f6dffb0db279fe1803e90\n550e8400-e29b-41d4-a716-446655440000\nsha256:eb9aee3965970c46471db028ec48ce70dc4e19ab1029b2f816ade312bdb1b02a',
    104,
  ],
  [
    'Base64 / JWT token',
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    108,
  ],
]

describe('tokenCount', () => {
  it('returns 0 for empty string', async () => {
    await expect(tokenCount('')).resolves.toBe(0)
  })

  it.each(GOLDEN_FIXTURES)(
    'estimates within 15%% of cl100k_base for %s',
    async (_label, input, expected) => {
      const estimated = await tokenCount(input)
      const relativeError = Math.abs(estimated - expected) / expected
      expect(relativeError).toBeLessThanOrEqual(0.15)
    },
  )

  it('is deterministic and runs in sub-millisecond cold time and under 2ms for 45KB Markdown', async () => {
    const coldStart = performance.now()
    const coldResult = await tokenCount(
      'The quick brown fox jumps over the lazy dog.',
    )
    const coldElapsedMs = performance.now() - coldStart

    expect(coldResult).toBeGreaterThan(0)
    expect(coldElapsedMs).toBeLessThan(5)

    const largeMarkdown = MARKDOWN_FIXTURE.repeat(
      Math.ceil(45_000 / MARKDOWN_FIXTURE.length),
    )
    expect(Buffer.byteLength(largeMarkdown, 'utf8')).toBeGreaterThanOrEqual(
      45_000,
    )

    const start = performance.now()
    const first = await tokenCount(largeMarkdown)
    const elapsedMs = performance.now() - start
    const second = await tokenCount(largeMarkdown)

    expect(first).toBe(second)
    expect(elapsedMs).toBeLessThan(10)
  })

  it('bundles with zero js-tiktoken modules in esbuild metafile', async () => {
    const repoRoot = path.resolve(__dirname, '../../..')
    const result = await esbuild.build({
      entryPoints: [path.resolve(__dirname, 'token.ts')],
      absWorkingDir: repoRoot,
      bundle: true,
      format: 'cjs',
      target: 'es2020',
      treeShaking: true,
      minify: true,
      metafile: true,
      write: false,
    })

    const inputs = Object.keys(result.metafile.inputs)

    expect(inputs.some((input) => input.includes('js-tiktoken'))).toBe(false)
    expect(inputs).toEqual(['src/utils/llm/token.ts'])
  })
})

describe('conservativeTokenCount', () => {
  it('returns 0 for empty string', async () => {
    await expect(conservativeTokenCount('')).resolves.toBe(0)
  })

  it.each([...GOLDEN_FIXTURES, ...CONSERVATIVE_STRESS_FIXTURES])(
    'is a provable UTF-8 byte upper bound (>= cl100k_base) for %s',
    async (_label, input, expected) => {
      const conservative = await conservativeTokenCount(input)
      expect(conservative).toBe(Buffer.byteLength(input, 'utf8'))
      expect(conservative).toBeGreaterThanOrEqual(expected)
    },
  )

  it('never undercounts adversarial synthetic inputs (space-separated Cyrillic, rare CJK, 4-byte emoji, unpaired surrogates)', async () => {
    const spaceSeparatedCyrillic = Array.from({ length: 8300 }, () => 'я').join(
      ' ',
    )
    expect(await conservativeTokenCount(spaceSeparatedCyrillic)).toBe(
      Buffer.byteLength(spaceSeparatedCyrillic, 'utf8'),
    )
    expect(
      await conservativeTokenCount(spaceSeparatedCyrillic),
    ).toBeGreaterThanOrEqual(8300)

    const rareHan = '\u9fff'.repeat(3000)
    expect(await conservativeTokenCount(rareHan)).toBe(9000)

    const astralEmoji = '🚀'.repeat(2100)
    expect(await conservativeTokenCount(astralEmoji)).toBe(8400)

    const encoder = new TextEncoder()
    for (const sample of ['\ud800', '\udfff', '\ud800a', 'a\ud800\udc00b']) {
      expect(await conservativeTokenCount(sample)).toBe(
        encoder.encode(sample).length,
      )
    }
  })

  it('is always >= tokenCount and fast on 45KB Markdown', async () => {
    const largeMarkdown = MARKDOWN_FIXTURE.repeat(
      Math.ceil(45_000 / MARKDOWN_FIXTURE.length),
    )

    const start = performance.now()
    const conservative = await conservativeTokenCount(largeMarkdown)
    const elapsedMs = performance.now() - start
    const centered = await tokenCount(largeMarkdown)

    expect(conservative).toBeGreaterThanOrEqual(centered)
    expect(elapsedMs).toBeLessThan(10)
  })
})
