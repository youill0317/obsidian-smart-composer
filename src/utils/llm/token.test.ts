import * as path from 'path'

import * as esbuild from 'esbuild'
import { getEncoding } from 'js-tiktoken'

import { tokenCount } from './token'

describe('tokenCount', () => {
  const baseline = getEncoding('cl100k_base')

  it.each([
    ['empty string', ''],
    ['ASCII prose', 'The quick brown fox jumps over the lazy dog. 12345!'],
    [
      'Unicode and emoji',
      '안녕하세요, Obsidian Smart Composer! 日本語テスト 🚀✨',
    ],
    [
      'code snippet',
      'export async function tokenCount(text: string): Promise<number> {\n  return text.length\n}\n',
    ],
    [
      'special token strings as plain text',
      'prefix <|endoftext|> <|fim_prefix|> <|fim_middle|> <|fim_suffix|> <|endofprompt|> suffix',
    ],
  ])('matches baseline cl100k_base count for %s', async (_label, input) => {
    const expected = baseline.encode(input, [], []).length
    await expect(tokenCount(input)).resolves.toBe(expected)
  })

  it('bundles only js-tiktoken/lite and cl100k_base without unused rank tables', async () => {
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

    expect(inputs).toContain('node_modules/js-tiktoken/dist/lite.js')
    expect(inputs).toContain(
      'node_modules/js-tiktoken/dist/ranks/cl100k_base.js',
    )
    expect(inputs).not.toContain('node_modules/js-tiktoken/dist/index.js')

    for (const unusedRank of [
      'o200k_base',
      'p50k_edit',
      'p50k_base',
      'gpt2',
      'r50k_base',
    ]) {
      expect(inputs.some((input) => input.includes(unusedRank))).toBe(false)
    }
  })
})
