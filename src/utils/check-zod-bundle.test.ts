import { spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const SCRIPT_PATH = path.resolve(__dirname, '../../check-zod-bundle.mjs')

function runCheckScript(metafile: unknown) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zod-bundle-check-'))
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

describe('check-zod-bundle.mjs', () => {
  it('passes when main.js only bundles root node_modules/zod', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v3/index.js': { bytesInOutput: 40000 },
            'node_modules/zod/v4/mini/index.js': { bytesInOutput: 80631 },
            'node_modules/zod-to-json-schema/dist/esm/index.js': {
              bytesInOutput: 5000,
            },
          },
        },
      },
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Zod bundle check passed: node_modules/zod')
    expect(result.stdout).toContain('2 modules, 120631 bytes')
  })

  it('fails when a nested zod package is reintroduced into meta.json', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v3/index.js': { bytesInOutput: 40000 },
            'node_modules/@modelcontextprotocol/sdk/node_modules/zod/v4/index.js':
              { bytesInOutput: 90000 },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Zod bundle check failed')
    expect(result.stderr).toContain(
      'node_modules/@modelcontextprotocol/sdk/node_modules/zod',
    )
    expect(result.stderr).toContain('node_modules/zod')
  })

  it('fails when only a nested zod package is present', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/@modelcontextprotocol/sdk/node_modules/zod/v3/index.js':
              { bytesInOutput: 50000 },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Zod bundle check failed')
    expect(result.stderr).toContain(
      'node_modules/@modelcontextprotocol/sdk/node_modules/zod',
    )
  })
})
