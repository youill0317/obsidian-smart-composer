import fs from 'fs'
import path from 'path'
import process from 'process'
import { fileURLToPath } from 'url'

const OPENAI_PACKAGE_REGEX = /^(.*(?:^|\/)node_modules\/openai)\//

/**
 * Inspects an esbuild metafile and verifies that `main.js` does not bundle any
 * runtime modules from `node_modules/openai`.
 */
export function inspectOpenAIBundle(metafile) {
  const mainOutput = metafile?.outputs?.['main.js']
  if (!mainOutput || typeof mainOutput.inputs !== 'object') {
    throw new Error('metafile is missing outputs["main.js"].inputs')
  }

  const modules = []
  let totalBytes = 0

  for (const [rawPath, info] of Object.entries(mainOutput.inputs)) {
    const normalizedPath = rawPath.replace(/\\/g, '/').replace(/^\.\//, '')
    if (!OPENAI_PACKAGE_REGEX.test(normalizedPath)) continue

    const bytes =
      typeof info?.bytesInOutput === 'number' ? info.bytesInOutput : 0
    modules.push({ path: normalizedPath, bytes })
    totalBytes += bytes
  }

  modules.sort((a, b) => a.path.localeCompare(b.path))

  return {
    totalModules: modules.length,
    totalBytes,
    modules,
    ok: modules.length === 0 && totalBytes === 0,
  }
}

function main() {
  const metafilePath = path.resolve(process.argv[2] ?? 'meta.json')

  if (!fs.existsSync(metafilePath)) {
    console.error(
      `OpenAI bundle check failed: metafile not found at ${metafilePath}`,
    )
    process.exit(1)
  }

  let metafile
  try {
    metafile = JSON.parse(fs.readFileSync(metafilePath, 'utf8'))
  } catch (error) {
    console.error(
      `OpenAI bundle check failed: could not parse ${metafilePath}: ${error.message}`,
    )
    process.exit(1)
  }

  let result
  try {
    result = inspectOpenAIBundle(metafile)
  } catch (error) {
    console.error(`OpenAI bundle check failed: ${error.message}`)
    process.exit(1)
  }

  if (!result.ok) {
    console.error(
      `OpenAI bundle check failed: expected 0 node_modules/openai modules in main.js, found ${result.totalModules} module(s) (${result.totalBytes} bytes):`,
    )
    for (const mod of result.modules.slice(0, 10)) {
      console.error(`  - ${mod.path} (${mod.bytes} bytes)`)
    }
    if (result.modules.length > 10) {
      console.error(`  ... and ${result.modules.length - 10} more`)
    }
    process.exit(1)
  }

  console.log(
    `OpenAI bundle check passed: 0 modules, 0 bytes from node_modules/openai`,
  )
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  main()
}
