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
  it('passes when main.js only bundles root node_modules/zod with a single v4 runtime', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/zod/v4-mini/index.js': { bytesInOutput: 19790 },
            'node_modules/zod-to-json-schema/dist/esm/index.js': {
              bytesInOutput: 5000,
            },
          },
        },
      },
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Zod bundle check passed: node_modules/zod')
    expect(result.stdout).toContain('2 modules, 59790 bytes')
  })

  it('fails when both zod/v3 and zod/v4 runtimes are bundled in main.js', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v3/index.js': { bytesInOutput: 60887 },
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/zod/v4-mini/index.js': { bytesInOutput: 19790 },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Zod bundle check failed')
    expect(result.stderr).toContain('zod/v3 (1 modules, 60887 bytes)')
    expect(result.stderr).toContain('zod/v4 (2 modules, 59790 bytes)')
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

  it('passes when main.js bundles a single copy each of zod, ajv, and json-schema-traverse', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v3/index.js': { bytesInOutput: 40000 },
            'node_modules/@modelcontextprotocol/sdk/node_modules/ajv/dist/ajv.js':
              { bytesInOutput: 105979 },
            'node_modules/@modelcontextprotocol/sdk/node_modules/json-schema-traverse/index.js':
              { bytesInOutput: 1256 },
            'node_modules/ajv-formats/dist/index.js': { bytesInOutput: 117459 },
            'node_modules/@radix-ui/react-popover/node_modules/@radix-ui/react-context/dist/index.mjs':
              { bytesInOutput: 976 },
            'node_modules/@radix-ui/react-tooltip/node_modules/@radix-ui/react-context/dist/index.mjs':
              { bytesInOutput: 976 },
          },
        },
      },
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Zod bundle check passed: node_modules/zod')
    expect(result.stdout).toContain(
      'Bundle check passed (ajv): node_modules/@modelcontextprotocol/sdk/node_modules/ajv',
    )
    expect(result.stdout).toContain(
      'Bundle check passed (json-schema-traverse): node_modules/@modelcontextprotocol/sdk/node_modules/json-schema-traverse',
    )
  })

  it('passes when ajv and json-schema-traverse are hoisted to root node_modules', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v3/index.js': { bytesInOutput: 40000 },
            'node_modules/ajv/dist/ajv.js': { bytesInOutput: 105979 },
            'node_modules/json-schema-traverse/index.js': {
              bytesInOutput: 1256,
            },
          },
        },
      },
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain(
      'Bundle check passed (ajv): node_modules/ajv',
    )
    expect(result.stdout).toContain(
      'Bundle check passed (json-schema-traverse): node_modules/json-schema-traverse',
    )
  })

  it('fails when duplicate ajv packages are bundled into meta.json', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v3/index.js': { bytesInOutput: 40000 },
            'node_modules/@modelcontextprotocol/sdk/node_modules/ajv/dist/ajv.js':
              { bytesInOutput: 105979 },
            'node_modules/ajv-formats/node_modules/ajv/dist/ajv.js': {
              bytesInOutput: 105979,
            },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Bundle check failed for "ajv"')
    expect(result.stderr).toContain(
      'node_modules/@modelcontextprotocol/sdk/node_modules/ajv',
    )
    expect(result.stderr).toContain('node_modules/ajv-formats/node_modules/ajv')
  })

  it('fails when duplicate json-schema-traverse packages are bundled into meta.json', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v3/index.js': { bytesInOutput: 40000 },
            'node_modules/@modelcontextprotocol/sdk/node_modules/json-schema-traverse/index.js':
              { bytesInOutput: 1256 },
            'node_modules/ajv-formats/node_modules/json-schema-traverse/index.js':
              { bytesInOutput: 1256 },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(
      'Bundle check failed for "json-schema-traverse"',
    )
    expect(result.stderr).toContain(
      'node_modules/@modelcontextprotocol/sdk/node_modules/json-schema-traverse',
    )
    expect(result.stderr).toContain(
      'node_modules/ajv-formats/node_modules/json-schema-traverse',
    )
  })

  it('passes when all lexical and @lexical/* .mjs inputs are .prod.mjs files', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/lexical/Lexical.prod.mjs': { bytesInOutput: 85000 },
            'node_modules/@lexical/react/LexicalComposer.prod.mjs': {
              bytesInOutput: 1029,
            },
            'node_modules/@lexical/utils/LexicalUtils.prod.mjs': {
              bytesInOutput: 8089,
            },
          },
        },
      },
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain(
      'Bundle check passed (lexical): .prod.mjs only (3 modules, 94118 bytes)',
    )
  })

  it('fails when non-.prod.mjs lexical or @lexical/* wrappers are bundled', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/lexical/Lexical.mjs': { bytesInOutput: 3201 },
            'node_modules/lexical/Lexical.prod.mjs': { bytesInOutput: 100298 },
            'node_modules/@lexical/react/useLexicalEditable.mjs': {
              bytesInOutput: 59,
            },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Bundle check failed for "lexical"')
    expect(result.stderr).toContain(
      'node_modules/lexical/Lexical.mjs (3201 bytes)',
    )
    expect(result.stderr).toContain(
      'node_modules/@lexical/react/useLexicalEditable.mjs (59 bytes)',
    )
  })

  it('passes when tslib resolves to tslib.es6.js and ignores unrelated internal tslib.mjs files', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/tslib/tslib.es6.js': { bytesInOutput: 752 },
            'node_modules/@anthropic-ai/sdk/internal/tslib.mjs': {
              bytesInOutput: 681,
            },
            'node_modules/openai/internal/tslib.mjs': { bytesInOutput: 665 },
          },
        },
      },
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain(
      'Bundle check passed (tslib): node_modules/tslib/tslib.es6.js (1 modules, 752 bytes)',
    )
  })

  it('fails when main.js bundles node_modules/tslib/tslib.js', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/tslib/tslib.js': { bytesInOutput: 8000 },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Bundle check failed for "tslib"')
    expect(result.stderr).toContain('node_modules/tslib/tslib.js (8000 bytes)')
  })

  it('fails when main.js bundles node_modules/tslib/modules/index.js', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/tslib/modules/index.js': { bytesInOutput: 520 },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Bundle check failed for "tslib"')
    expect(result.stderr).toContain(
      'node_modules/tslib/modules/index.js (520 bytes)',
    )
  })

  it('passes when vscode-diff bundles only direct subpath modules', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/vscode-diff/dist/vs/editor/common/diff/advancedLinesDiffComputer.js':
              { bytesInOutput: 15428 },
            'node_modules/vscode-diff/dist/vs/editor/common/diff/linesDiffComputer.js':
              { bytesInOutput: 1804 },
          },
        },
      },
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain(
      'Bundle check passed (vscode-diff): direct subpaths only (2 modules, 17232 bytes)',
    )
  })

  it('fails when main.js bundles the vscode-diff barrel dist/index.js', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/vscode-diff/dist/index.js': { bytesInOutput: 587 },
            'node_modules/vscode-diff/dist/vs/editor/common/diff/advancedLinesDiffComputer.js':
              { bytesInOutput: 15428 },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Bundle check failed for "vscode-diff"')
    expect(result.stderr).toContain(
      'node_modules/vscode-diff/dist/index.js (587 bytes)',
    )
  })

  it('fails when main.js bundles vscode-diff legacyLinesDiffComputer.js', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/vscode-diff/dist/vs/editor/common/diff/legacyLinesDiffComputer.js':
              { bytesInOutput: 9064 },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('Bundle check failed for "vscode-diff"')
    expect(result.stderr).toContain(
      'node_modules/vscode-diff/dist/vs/editor/common/diff/legacyLinesDiffComputer.js (9064 bytes)',
    )
  })

  it('passes when main.js only bundles @anthropic-ai/sdk subpath exports', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/@anthropic-ai/sdk/client.mjs': {
              bytesInOutput: 25000,
            },
            'node_modules/@anthropic-ai/sdk/core/error.mjs': {
              bytesInOutput: 3200,
            },
            'node_modules/@anthropic-ai/sdk/resources/beta/beta.mjs': {
              bytesInOutput: 1982,
            },
            'node_modules/@anthropic-ai/sdk/resources/beta/messages/messages.mjs':
              { bytesInOutput: 4500 },
            'node_modules/@anthropic-ai/sdk/resources/models.mjs': {
              bytesInOutput: 1200,
            },
          },
        },
      },
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain(
      'Bundle check passed (@anthropic-ai/sdk): subpath exports only (5 modules, 35882 bytes)',
    )
  })

  it('fails when main.js bundles root @anthropic-ai/sdk index entry points', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/@anthropic-ai/sdk/index.mjs': { bytesInOutput: 512 },
            'node_modules/@anthropic-ai/sdk/index.js': { bytesInOutput: 640 },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(
      'Bundle check failed for "@anthropic-ai/sdk"',
    )
    expect(result.stderr).toContain(
      'node_modules/@anthropic-ai/sdk/index.mjs (512 bytes)',
    )
    expect(result.stderr).toContain(
      'node_modules/@anthropic-ai/sdk/index.js (640 bytes)',
    )
  })

  it('fails when main.js bundles eager @anthropic-ai/sdk beta or webhook sub-resources', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/@anthropic-ai/sdk/resources/webhooks.mjs': {
              bytesInOutput: 1100,
            },
            'node_modules/@anthropic-ai/sdk/resources/beta/files.mjs': {
              bytesInOutput: 1200,
            },
            'node_modules/@anthropic-ai/sdk/resources/beta/webhooks.js': {
              bytesInOutput: 1300,
            },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(
      'Bundle check failed for "@anthropic-ai/sdk"',
    )
    expect(result.stderr).toContain(
      'node_modules/@anthropic-ai/sdk/resources/webhooks.mjs (1100 bytes)',
    )
    expect(result.stderr).toContain(
      'node_modules/@anthropic-ai/sdk/resources/beta/files.mjs (1200 bytes)',
    )
    expect(result.stderr).toContain(
      'node_modules/@anthropic-ai/sdk/resources/beta/webhooks.js (1300 bytes)',
    )
  })

  it('fails when main.js bundles transitive webhook packages from @anthropic-ai/sdk', () => {
    const result = runCheckScript({
      outputs: {
        'main.js': {
          inputs: {
            'node_modules/zod/v4/index.js': { bytesInOutput: 40000 },
            'node_modules/standardwebhooks/dist/index.js': {
              bytesInOutput: 4200,
            },
            'node_modules/fast-sha256/sha256.js': { bytesInOutput: 6100 },
            'node_modules/@stablelib/base64/lib/base64.js': {
              bytesInOutput: 2800,
            },
          },
        },
      },
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(
      'Bundle check failed for "@anthropic-ai/sdk"',
    )
    expect(result.stderr).toContain(
      'node_modules/standardwebhooks/dist/index.js (4200 bytes)',
    )
    expect(result.stderr).toContain(
      'node_modules/fast-sha256/sha256.js (6100 bytes)',
    )
    expect(result.stderr).toContain(
      'node_modules/@stablelib/base64/lib/base64.js (2800 bytes)',
    )
  })
})
