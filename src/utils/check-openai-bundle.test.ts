import { spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const SCRIPT_PATH = path.resolve(__dirname, '../../check-openai-bundle.mjs')

function runCheckScript(metafile: unknown) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openai-bundle-check-'))
  const metaPath = path.join(tempDir, 'meta.json')
  try {
    fs.writeFileSync(metaPath, JSON.stringify(metafile), 'utf8')
    return spawnSync(process.execPath, [SCRIPT_PATH, metaPath], {
      encoding: 'utf8',
    })
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

describe('check-openai-bundle.mjs', () => {
  it('passes when main.js bundles zero node_modules/openai modules', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'src/core/llm/openaiClient.ts': { bytesInOutput: 4200 },
            'node_modules/zod/v3/index.js': { bytesInOutput: 40000 },
          },
        },
      },
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain(
      'OpenAI bundle check passed: 0 modules, 0 bytes from node_modules/openai',
    )
  })

  it('fails when a runtime node_modules/openai module is reintroduced into meta.json', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/openai/client.mjs': { bytesInOutput: 18000 },
            'node_modules/openai/azure.mjs': { bytesInOutput: 2500 },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('OpenAI bundle check failed')
    expect(result.stderr).toContain('node_modules/openai/client.mjs')
    expect(result.stderr).toContain('2 module(s) (20500 bytes)')
  })
})
