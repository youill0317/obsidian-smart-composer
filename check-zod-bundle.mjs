import fs from 'fs'
import path from 'path'
import process from 'process'
import { fileURLToPath } from 'url'

const SINGLETON_PACKAGES = [
  { name: 'zod', rootOnly: true },
  { name: 'ajv', rootOnly: false },
  { name: 'json-schema-traverse', rootOnly: false },
]

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function getZodRuntime(subpath) {
  if (subpath.startsWith('v3/')) return 'v3'
  if (subpath.startsWith('v4/') || subpath.startsWith('v4-mini/')) return 'v4'
  return null
}

/**
 * Inspects an esbuild metafile for a specific package in `main.js`.
 * When `rootOnly` is true, only `node_modules/<packageName>` is permitted.
 * Otherwise, at most one package path (nested or hoisted) is permitted.
 */
export function inspectPackageBundle(
  metafile,
  packageName,
  { rootOnly = false } = {},
) {
  const mainOutput = metafile?.outputs?.['main.js']
  if (!mainOutput || typeof mainOutput.inputs !== 'object') {
    throw new Error('metafile is missing outputs["main.js"].inputs')
  }

  const packageRegex = new RegExp(
    `^(.*(?:^|/)node_modules/${escapeRegex(packageName)})/`,
  )
  const packages = new Map()
  let totalModules = 0
  let totalBytes = 0

  for (const [rawPath, info] of Object.entries(mainOutput.inputs)) {
    const normalizedPath = rawPath.replace(/\\/g, '/').replace(/^\.\//, '')
    const match = normalizedPath.match(packageRegex)
    if (!match) continue

    const pkgPath = match[1]
    const bytes =
      typeof info?.bytesInOutput === 'number' ? info.bytesInOutput : 0
    const existing = packages.get(pkgPath) ?? { modules: 0, bytes: 0 }
    existing.modules += 1
    existing.bytes += bytes
    packages.set(pkgPath, existing)

    totalModules += 1
    totalBytes += bytes
  }

  const packagePaths = [...packages.keys()].sort()
  const rootPath = `node_modules/${packageName}`
  const nestedPackages = packagePaths.filter((pkg) => pkg !== rootPath)
  const ok = rootOnly
    ? packagePaths.length <= 1 && nestedPackages.length === 0
    : packagePaths.length <= 1

  return {
    packageName,
    rootOnly,
    totalModules,
    totalBytes,
    packages: Object.fromEntries(
      packagePaths.map((pkg) => [pkg, packages.get(pkg)]),
    ),
    packagePaths,
    nestedPackages,
    ok,
  }
}

/**
 * Inspects an esbuild metafile and verifies that `main.js` only bundles a single
 * root `node_modules/zod` package copy (no nested duplicate `zod` installations)
 * and a single Zod major runtime (no co-bundled `zod/v3` and `zod/v4`).
 */
export function inspectZodBundle(metafile) {
  const result = inspectPackageBundle(metafile, 'zod', { rootOnly: true })
  const mainOutput = metafile.outputs['main.js']
  const zodRegex = /^(.*(?:^|\/)node_modules\/zod)\/(.*)$/
  const runtimes = new Map()

  for (const [rawPath, info] of Object.entries(mainOutput.inputs)) {
    const normalizedPath = rawPath.replace(/\\/g, '/').replace(/^\.\//, '')
    const match = normalizedPath.match(zodRegex)
    if (!match) continue

    const runtime = getZodRuntime(match[2])
    if (!runtime) continue

    const bytes =
      typeof info?.bytesInOutput === 'number' ? info.bytesInOutput : 0
    const runtimeStats = runtimes.get(runtime) ?? { modules: 0, bytes: 0 }
    runtimeStats.modules += 1
    runtimeStats.bytes += bytes
    runtimes.set(runtime, runtimeStats)
  }

  const runtimeNames = [...runtimes.keys()].sort()
  const hasDualRuntimes = runtimes.has('v3') && runtimes.has('v4')

  return {
    ...result,
    runtimes: Object.fromEntries(
      runtimeNames.map((runtime) => [runtime, runtimes.get(runtime)]),
    ),
    runtimeNames,
    hasDualRuntimes,
    ok: result.ok && !hasDualRuntimes,
  }
}

/**
 * Inspects an esbuild metafile for all enforced singleton packages:
 * - `zod`: root `node_modules/zod` only, and a single Zod major runtime
 * - `ajv`: at most one package copy (nested or hoisted)
 * - `json-schema-traverse`: at most one package copy (nested or hoisted)
 */
export function inspectBundleSingletons(metafile) {
  const results = Object.fromEntries(
    SINGLETON_PACKAGES.map(({ name, rootOnly }) => [
      name,
      name === 'zod'
        ? inspectZodBundle(metafile)
        : inspectPackageBundle(metafile, name, { rootOnly }),
    ]),
  )

  return {
    results,
    ok: Object.values(results).every((result) => result.ok),
  }
}

function main() {
  const metafilePath = path.resolve(process.argv[2] ?? 'meta.json')

  if (!fs.existsSync(metafilePath)) {
    console.error(
      `Zod bundle check failed: metafile not found at ${metafilePath}`,
    )
    process.exit(1)
  }

  let metafile
  try {
    metafile = JSON.parse(fs.readFileSync(metafilePath, 'utf8'))
  } catch (error) {
    console.error(
      `Zod bundle check failed: could not parse ${metafilePath}: ${error.message}`,
    )
    process.exit(1)
  }

  let inspection
  try {
    inspection = inspectBundleSingletons(metafile)
  } catch (error) {
    console.error(`Zod bundle check failed: ${error.message}`)
    process.exit(1)
  }

  if (!inspection.ok) {
    for (const { name, rootOnly } of SINGLETON_PACKAGES) {
      const result = inspection.results[name]
      if (result.ok) continue

      const hasPackageViolation = rootOnly
        ? result.packagePaths.length > 1 || result.nestedPackages.length > 0
        : result.packagePaths.length > 1

      if (hasPackageViolation) {
        if (name === 'zod') {
          console.error(
            `Zod bundle check failed: expected only root "node_modules/zod" in main.js, found ${result.packagePaths.length} Zod package path(s):`,
          )
        } else {
          const expectation = rootOnly
            ? `only root "node_modules/${name}"`
            : `at most 1 "${name}" package path`
          console.error(
            `Bundle check failed for "${name}": expected ${expectation} in main.js, found ${result.packagePaths.length}:`,
          )
        }

        for (const pkgPath of result.packagePaths) {
          const stats = result.packages[pkgPath]
          console.error(
            `  - ${pkgPath} (${stats.modules} modules, ${stats.bytes} bytes)`,
          )
        }
      }

      if (result.hasDualRuntimes) {
        console.error(
          `Zod bundle check failed: expected a single Zod runtime in main.js, found both v3 and v4 runtimes:`,
        )
        for (const runtime of result.runtimeNames) {
          const stats = result.runtimes[runtime]
          console.error(
            `  - zod/${runtime} (${stats.modules} modules, ${stats.bytes} bytes)`,
          )
        }
      }
    }
    process.exit(1)
  }

  for (const { name } of SINGLETON_PACKAGES) {
    const result = inspection.results[name]
    const label =
      name === 'zod'
        ? 'Zod bundle check passed'
        : `Bundle check passed (${name})`
    console.log(
      `${label}: ${result.packagePaths.join(', ') || 'none'} (${result.totalModules} modules, ${result.totalBytes} bytes)`,
    )
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  main()
}
