import {
  VectorStorageAdapter,
  VectorStore,
  createScopeMatcher,
} from './VectorStore'

const model = { id: 'provider/model', dimension: 3 }

function chunk(content: string, embedding: number[], startLine = 1) {
  return { content, metadata: { startLine, endLine: startLine }, embedding }
}

function memoryAdapter() {
  const files = new Map<string, ArrayBuffer>()
  const folders = new Set<string>()
  const adapter: VectorStorageAdapter = {
    exists: async (path) => folders.has(path) || files.has(path),
    mkdir: async (path) => {
      folders.add(path)
    },
    list: async (dir) => {
      const prefix = `${dir}/`
      const childFiles: string[] = []
      const childFolders = new Set<string>()
      for (const path of files.keys()) {
        if (!path.startsWith(prefix)) continue
        const rest = path.slice(prefix.length)
        const slash = rest.indexOf('/')
        if (slash === -1) {
          childFiles.push(path)
        } else {
          childFolders.add(`${dir}/${rest.slice(0, slash)}`)
        }
      }
      for (const folder of folders) {
        if (!folder.startsWith(prefix)) continue
        const rest = folder.slice(prefix.length)
        if (!rest.includes('/')) {
          childFolders.add(folder)
        }
      }
      return {
        files: childFiles,
        folders: [...childFolders],
      }
    },
    writeBinary: async (path, data) => {
      files.set(path, data.slice(0))
    },
    readBinary: async (path) => {
      const data = files.get(path)
      if (!data) throw new Error(path)
      return data.slice(0)
    },
    remove: async (path) => {
      files.delete(path)
    },
  }
  return { adapter, files, folders }
}

it('finds the right note and line after reopening an index', async () => {
  const { adapter } = memoryAdapter()
  const index = await new VectorStore(adapter).getIndex(model)
  index.setFile('notes/a.md', 10, [
    chunk('first', [1, 0, 0]),
    chunk('second', [0, 1, 0], 5),
  ])
  index.setFile('b.md', 20, [chunk('third', [0, 0, 1])])
  await index.flush()

  const reloaded = await new VectorStore(adapter).getIndex(model)
  const results = reloaded.search([0, 1, 0], { minSimilarity: 0.5, limit: 10 })
  expect(results).toMatchObject([
    { path: 'notes/a.md', content: 'second', metadata: { startLine: 5 } },
  ])
})

describe('scope matching', () => {
  it('matches paths accurately for undefined, empty, file, folder, combined, and prefix-collision scopes', () => {
    const paths = [
      'root.md',
      'notes/a.md',
      'notes/sub/b.md',
      'notes-archive/c.md',
      'work/d.md',
    ]

    const cases = [
      {
        scope: undefined,
        expected: [true, true, true, true, true],
      },
      {
        scope: { files: [], folders: [] },
        expected: [true, true, true, true, true],
      },
      {
        scope: { files: ['root.md', 'notes/a.md'], folders: [] },
        expected: [true, true, false, false, false],
      },
      {
        scope: { files: [], folders: ['notes'] },
        expected: [false, true, true, false, false],
      },
      {
        scope: { files: ['root.md'], folders: ['notes', 'work'] },
        expected: [true, true, true, false, true],
      },
    ]

    for (const { scope, expected } of cases) {
      const matcher = createScopeMatcher(scope)
      expect(paths.map((path) => matcher(path))).toEqual(expected)
    }

    const notesFolderMatcher = createScopeMatcher({
      files: [],
      folders: ['notes'],
    })
    expect(notesFolderMatcher('notes-archive/c.md')).toBe(false)
  })
})

describe('ModelVectorIndex.search', () => {
  it('deduplicates file-only scopes and visits only matching files', async () => {
    const { adapter } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    index.setFile('notes/a.md', 10, [chunk('a-chunk', [1, 0, 0])])
    index.setFile('notes/b.md', 20, [chunk('b-chunk', [0.9, 0.1, 0])])
    index.setFile('other/c.md', 30, [chunk('c-chunk', [1, 0, 0])])

    const internalFiles = (index as unknown as { files: Map<string, unknown> })
      .files
    const valuesSpy = jest.spyOn(internalFiles, 'values')
    const getSpy = jest.spyOn(internalFiles, 'get')

    const results = index.search([1, 0, 0], {
      minSimilarity: 0,
      limit: 10,
      scope: {
        files: ['notes/a.md', 'notes/a.md', 'missing.md'],
        folders: [],
      },
    })

    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      path: 'notes/a.md',
      content: 'a-chunk',
    })
    expect(valuesSpy).not.toHaveBeenCalled()
    expect(getSpy.mock.calls.map(([path]) => path)).toEqual([
      'notes/a.md',
      'missing.md',
    ])
  })

  it('supports mixed file and folder scopes', async () => {
    const { adapter } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    index.setFile('root.md', 1, [chunk('root', [1, 0, 0])])
    index.setFile('work/a.md', 2, [chunk('work-a', [0.9, 0.1, 0])])
    index.setFile('work/sub/b.md', 3, [chunk('work-b', [0.8, 0.2, 0])])
    index.setFile('work-extra/c.md', 4, [chunk('work-extra', [1, 0, 0])])
    index.setFile('other.md', 5, [chunk('other', [1, 0, 0])])

    const results = index.search([1, 0, 0], {
      minSimilarity: 0,
      limit: 10,
      scope: { files: ['root.md'], folders: ['work'] },
    })

    expect(results.map((r) => r.path)).toEqual([
      'root.md',
      'work/a.md',
      'work/sub/b.md',
    ])
  })

  it('validates dimension before returning empty for limit <= 0 and excludes zero vectors', async () => {
    const { adapter } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    index.setFile('a.md', 1, [
      chunk('zero-chunk', [0, 0, 0]),
      chunk('valid-chunk', [1, 0, 0]),
    ])

    expect(() => index.search([1, 0], { minSimilarity: 0, limit: 0 })).toThrow(
      'Query embedding has 2 dimensions, expected 3',
    )
    expect(index.search([1, 0, 0], { minSimilarity: 0, limit: 0 })).toEqual([])
    expect(index.search([1, 0, 0], { minSimilarity: 0, limit: -3 })).toEqual([])
    expect(index.search([0, 0, 0], { minSimilarity: -1, limit: 5 })).toEqual([])

    const results = index.search([1, 0, 0], { minSimilarity: -1, limit: 5 })
    expect(results).toHaveLength(1)
    expect(results[0].content).toBe('valid-chunk')
  })

  it('matches a reference full sort when limit is smaller than match count', async () => {
    const { adapter } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    const query = [0.6, 0.7, 0.4]
    const queryNorm = Math.hypot(...query)

    const reference: { path: string; content: string; similarity: number }[] =
      []
    for (let i = 0; i < 60; i++) {
      const path = `folder-${i % 5}/note-${i}.md`
      const fileChunks = []
      for (let c = 0; c < 3; c++) {
        const angle = (i * 3 + c + 1) * 0.017
        const vec = [Math.cos(angle), Math.sin(angle), ((i + c) % 11) * 0.07]
        const content = `chunk-${i}-${c}`
        fileChunks.push(chunk(content, vec, c + 1))

        const dot = vec[0] * query[0] + vec[1] * query[1] + vec[2] * query[2]
        const norm = Math.hypot(vec[0], vec[1], vec[2])
        const similarity = dot / (norm * queryNorm)
        if (similarity > 0.2) {
          reference.push({ path, content, similarity })
        }
      }
      index.setFile(path, i, fileChunks)
    }

    reference.sort((a, b) => b.similarity - a.similarity)

    for (const limit of [1, 5, 10]) {
      const results = index.search(query, { minSimilarity: 0.2, limit })
      const expected = reference.slice(0, limit)
      expect(results).toHaveLength(expected.length)
      results.forEach((result, idx) => {
        expect(result.path).toBe(expected[idx].path)
        expect(result.content).toBe(expected[idx].content)
        expect(result.similarity).toBeCloseTo(expected[idx].similarity, 5)
      })
    }
  })
})

describe('ModelVectorIndex.flush', () => {
  it('removes empty shards and skips directory checks when only removing shards', async () => {
    const { adapter, files } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    index.setFile('notes/a.md', 1, [chunk('a', [1, 0, 0])])
    index.setFile('notes/b.md', 2, [chunk('b', [0, 1, 0])])
    await index.flush()
    expect(files.size).toBeGreaterThan(0)

    const existsSpy = jest.spyOn(adapter, 'exists')
    const removeSpy = jest.spyOn(adapter, 'remove')

    index.deleteFiles(['notes/a.md', 'notes/b.md'])
    await index.flush()

    expect(files.size).toBe(0)
    expect(removeSpy).toHaveBeenCalled()
    expect(existsSpy.mock.calls.every(([path]) => path.endsWith('.bin'))).toBe(
      true,
    )
  })

  it('writes dirty shards sequentially in ascending order, checks dir once, and encodes identical shard bytes', async () => {
    const batchStoreMem = memoryAdapter()
    const incrementalStoreMem = memoryAdapter()
    const batchIndex = await new VectorStore(batchStoreMem.adapter).getIndex(
      model,
    )
    const incrementalIndex = await new VectorStore(
      incrementalStoreMem.adapter,
    ).getIndex(model)

    for (let i = 0; i < 120; i++) {
      const path = `dir-${i % 10}/doc-${i}.md`
      const c = [chunk(`content-${i}`, [1, i * 0.01, 0.5])]
      batchIndex.setFile(path, i, c)
      incrementalIndex.setFile(path, i, c)
      await incrementalIndex.flush()
    }

    const existsSpy = jest.spyOn(batchStoreMem.adapter, 'exists')
    const writePaths: string[] = []
    const origWrite = batchStoreMem.adapter.writeBinary
    jest
      .spyOn(batchStoreMem.adapter, 'writeBinary')
      .mockImplementation(async (path, data) => {
        writePaths.push(path)
        return origWrite(path, data)
      })

    await batchIndex.flush()

    expect(writePaths.length).toBeGreaterThan(10)
    expect(writePaths).toEqual([...writePaths].sort())
    expect(existsSpy).toHaveBeenCalledTimes(1)

    expect([...batchStoreMem.files.keys()].sort()).toEqual(
      [...incrementalStoreMem.files.keys()].sort(),
    )
    for (const [path, bytes] of batchStoreMem.files.entries()) {
      const baselineBytes = incrementalStoreMem.files.get(path)
      expect(baselineBytes).toBeDefined()
      if (baselineBytes) {
        expect(new Uint8Array(bytes)).toEqual(new Uint8Array(baselineBytes))
      }
    }

    const reloaded = await new VectorStore(batchStoreMem.adapter).getIndex(
      model,
    )
    expect(reloaded.chunkCount).toBe(120)
    expect(reloaded.paths().sort()).toEqual(batchIndex.paths().sort())
  })

  it('re-adds all dirty shards in the failed batch when an adapter write throws', async () => {
    const { adapter } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 20; i++) {
      index.setFile(`notes/file-${i}.md`, i, [chunk(`c-${i}`, [1, 0, 0])])
    }

    const origWrite = adapter.writeBinary
    let callCount = 0
    const writeSpy = jest
      .spyOn(adapter, 'writeBinary')
      .mockImplementation(async (path, data) => {
        callCount += 1
        if (callCount === 2) {
          throw new Error('disk full')
        }
        return origWrite(path, data)
      })

    await expect(index.flush()).rejects.toThrow('disk full')

    writeSpy.mockRestore()
    const retryPaths: string[] = []
    jest
      .spyOn(adapter, 'writeBinary')
      .mockImplementation(async (path, data) => {
        retryPaths.push(path)
        return origWrite(path, data)
      })

    await index.flush()
    expect(retryPaths.length).toBeGreaterThan(1)

    const reloaded = await new VectorStore(adapter).getIndex(model)
    expect(reloaded.chunkCount).toBe(20)
  })
})

type InternalIndexedFile = {
  shard: number
  vectors: Float32Array
  norms: Float32Array
}

function getInternalFiles(
  index: Awaited<ReturnType<VectorStore['getIndex']>>,
): Map<string, InternalIndexedFile> {
  return (index as unknown as { files: Map<string, InternalIndexedFile> }).files
}

async function findPathsInSameShard(count: number): Promise<string[]> {
  const { adapter } = memoryAdapter()
  const probe = await new VectorStore(adapter).getIndex(model)
  const internalFiles = getInternalFiles(probe)
  const byShard = new Map<number, string[]>()

  for (let i = 0; i < 1000; i++) {
    const path = `notes/shared-${i}.md`
    probe.setFile(path, i + 1, [chunk(`probe-${i}`, [1, 0, 0])])
    const entry = internalFiles.get(path)
    if (!entry) continue
    const group = byShard.get(entry.shard) ?? []
    group.push(path)
    byShard.set(entry.shard, group)
    if (group.length === count) {
      return group
    }
  }
  throw new Error(`Could not find ${count} paths sharing a shard`)
}

describe('shard decode buffer isolation', () => {
  it('copies each decoded file into an isolated compact Float32Array buffer', async () => {
    const [pathA, pathB, pathC] = await findPathsInSameShard(3)
    const { adapter, files } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)

    index.setFile(pathA, 10, [
      chunk('a-1', [1, 0, 0], 1),
      chunk('a-2', [0, 1, 0], 2),
    ])
    index.setFile(pathB, 20, [chunk('b-1', [0, 0, 1], 1)])
    index.setFile(pathC, 30, [
      chunk('c-1', [0.5, 0.5, 0], 1),
      chunk('c-2', [0, 0.5, 0.5], 2),
      chunk('c-3', [0.5, 0, 0.5], 3),
    ])
    await index.flush()
    expect(files.size).toBe(1)

    const reloaded = await new VectorStore(adapter).getIndex(model)
    const internalFiles = getInternalFiles(reloaded)
    const expectedLengths = new Map<string, { vectors: number; norms: number }>(
      [
        [
          pathA,
          {
            vectors: 2 * model.dimension * Float32Array.BYTES_PER_ELEMENT,
            norms: 2 * Float32Array.BYTES_PER_ELEMENT,
          },
        ],
        [
          pathB,
          {
            vectors: 1 * model.dimension * Float32Array.BYTES_PER_ELEMENT,
            norms: 1 * Float32Array.BYTES_PER_ELEMENT,
          },
        ],
        [
          pathC,
          {
            vectors: 3 * model.dimension * Float32Array.BYTES_PER_ELEMENT,
            norms: 3 * Float32Array.BYTES_PER_ELEMENT,
          },
        ],
      ],
    )
    const seenVectorBuffers = new Set<ArrayBufferLike>()
    const seenNormBuffers = new Set<ArrayBufferLike>()

    for (const [path, expected] of expectedLengths.entries()) {
      const entry = internalFiles.get(path)
      expect(entry).toBeDefined()
      if (!entry) continue
      expect(entry.vectors.byteOffset).toBe(0)
      expect(entry.vectors.byteLength).toBe(expected.vectors)
      expect(entry.vectors.buffer.byteLength).toBe(entry.vectors.byteLength)
      expect(entry.norms.byteOffset).toBe(0)
      expect(entry.norms.byteLength).toBe(expected.norms)
      expect(entry.norms.buffer.byteLength).toBe(entry.norms.byteLength)
      expect(entry.norms.buffer).not.toBe(entry.vectors.buffer)
      seenVectorBuffers.add(entry.vectors.buffer)
      seenNormBuffers.add(entry.norms.buffer)
    }

    expect(seenVectorBuffers.size).toBe(3)
    expect(seenNormBuffers.size).toBe(3)
  })

  it('preserves identical search results after reopening and after deleting or replacing notes in a shared shard', async () => {
    const [pathA, pathB, pathC] = await findPathsInSameShard(3)
    const { adapter, files } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)

    index.setFile(pathA, 10, [
      chunk('a-1', [1, 0, 0], 1),
      chunk('a-2', [0.8, 0.6, 0], 5),
    ])
    index.setFile(pathB, 20, [chunk('b-1', [0.9, 0.43589, 0], 2)])
    index.setFile(pathC, 30, [chunk('c-1', [0.5, 0.866025, 0], 3)])
    await index.flush()
    expect(files.size).toBe(1)

    const stripId = ({
      id: _id,
      ...rest
    }: ReturnType<typeof index.search>[number]) => rest

    const query = [1, 0, 0]
    const beforeReopen = index
      .search(query, { minSimilarity: 0, limit: 10 })
      .map(stripId)

    const reloaded = await new VectorStore(adapter).getIndex(model)
    const afterReopen = reloaded
      .search(query, { minSimilarity: 0, limit: 10 })
      .map(stripId)
    expect(afterReopen).toEqual(beforeReopen)

    const internalFiles = getInternalFiles(reloaded)
    const previousBufferB = internalFiles.get(pathB)?.vectors.buffer
    const previousNormBufferB = internalFiles.get(pathB)?.norms.buffer
    const bufferC = internalFiles.get(pathC)?.vectors.buffer
    const normBufferC = internalFiles.get(pathC)?.norms.buffer
    expect(previousBufferB).toBeDefined()
    expect(previousNormBufferB).toBeDefined()
    expect(bufferC).toBeDefined()
    expect(normBufferC).toBeDefined()

    reloaded.deleteFiles([pathA])
    expect(internalFiles.has(pathA)).toBe(false)
    const afterDelete = reloaded
      .search(query, { minSimilarity: 0, limit: 10 })
      .map(stripId)
    expect(afterDelete).toEqual(
      beforeReopen.filter((result) => result.path !== pathA),
    )

    reloaded.setFile(pathB, 200, [chunk('b-updated', [0, 1, 0], 10)])
    const updatedEntryB = internalFiles.get(pathB)
    expect(updatedEntryB).toBeDefined()
    if (updatedEntryB) {
      expect(updatedEntryB.vectors.byteOffset).toBe(0)
      expect(updatedEntryB.vectors.buffer.byteLength).toBe(
        updatedEntryB.vectors.byteLength,
      )
      expect(updatedEntryB.vectors.buffer).not.toBe(previousBufferB)
      expect(updatedEntryB.vectors.buffer).not.toBe(bufferC)
      expect(updatedEntryB.norms.byteOffset).toBe(0)
      expect(updatedEntryB.norms.buffer.byteLength).toBe(
        updatedEntryB.norms.byteLength,
      )
      expect(updatedEntryB.norms.buffer).not.toBe(previousNormBufferB)
      expect(updatedEntryB.norms.buffer).not.toBe(normBufferC)
    }

    const afterReplaceX = reloaded
      .search(query, { minSimilarity: 0, limit: 10 })
      .map(stripId)
    expect(afterReplaceX).toEqual(
      beforeReopen.filter((result) => result.path === pathC),
    )

    const afterReplaceY = reloaded.search([0, 1, 0], {
      minSimilarity: 0,
      limit: 10,
    })
    expect(
      afterReplaceY.map((r) => ({ path: r.path, content: r.content })),
    ).toEqual([
      { path: pathB, content: 'b-updated' },
      { path: pathC, content: 'c-1' },
    ])
    expect(afterReplaceY[0].similarity).toBeCloseTo(1, 6)
  })
})

const SHARD_MAGIC = 0x53435653
const PREAMBLE_BYTES = 12

function encodeLegacyV1Shard(
  modelId: string,
  dimension: number,
  shardFiles: {
    path: string
    mtime: number
    chunks: {
      content: string
      metadata: { startLine: number; endLine: number }
      embedding: number[]
    }[]
  }[],
): ArrayBuffer {
  const header = {
    model: modelId,
    dimension,
    files: shardFiles.map((file) => ({
      path: file.path,
      mtime: file.mtime,
      chunks: file.chunks.map(({ content, metadata }) => ({
        content,
        metadata,
      })),
    })),
  }
  const headerBytes = new TextEncoder().encode(JSON.stringify(header))
  const vectorOffset = Math.ceil((PREAMBLE_BYTES + headerBytes.length) / 4) * 4
  const chunkCount = shardFiles.reduce(
    (acc, file) => acc + file.chunks.length,
    0,
  )
  const buffer = new ArrayBuffer(
    vectorOffset + chunkCount * dimension * Float32Array.BYTES_PER_ELEMENT,
  )
  const view = new DataView(buffer)
  view.setUint32(0, SHARD_MAGIC, true)
  view.setUint32(4, 1, true)
  view.setUint32(8, headerBytes.length, true)
  new Uint8Array(buffer, PREAMBLE_BYTES, headerBytes.length).set(headerBytes)
  const floats = new Float32Array(buffer, vectorOffset, chunkCount * dimension)
  let offset = 0
  for (const file of shardFiles) {
    for (const c of file.chunks) {
      floats.set(c.embedding, offset)
      offset += dimension
    }
  }
  return buffer
}

describe('bounded shard loading and cooperative yields', () => {
  it('never exceeds 4 concurrent readBinary calls across 64 shards and yields to macrotasks', async () => {
    const { adapter, files } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 600; i++) {
      index.setFile(`notes/shard-fill-${i}.md`, i + 1, [
        chunk(`content-${i}`, [1, (i % 7) * 0.1, 0]),
      ])
    }
    await index.flush()
    expect(files.size).toBe(64)

    const origReadBinary = adapter.readBinary
    let inFlight = 0
    let maxInFlight = 0
    let readCount = 0
    jest
      .spyOn(adapter, 'readBinary')
      .mockImplementation(async (path: string) => {
        inFlight += 1
        readCount += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 1))
        try {
          return await origReadBinary(path)
        } finally {
          inFlight -= 1
        }
      })

    let macrotaskTicksDuringLoad = 0
    let loadingFinished = false
    const scheduleTick = () => {
      setTimeout(() => {
        if (!loadingFinished) {
          macrotaskTicksDuringLoad += 1
          scheduleTick()
        }
      }, 0)
    }
    scheduleTick()

    const reloaded = await new VectorStore(adapter).getIndex(model)
    loadingFinished = true

    expect(readCount).toBe(64)
    expect(maxInFlight).toBeLessThanOrEqual(4)
    expect(maxInFlight).toBe(4)
    expect(macrotaskTicksDuringLoad).toBeGreaterThan(0)
    expect(reloaded.chunkCount).toBe(600)
  })

  it('yields to macrotasks between shards even when readBinary resolves on microtasks', async () => {
    const { adapter, files } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 600; i++) {
      index.setFile(`notes/yield-fill-${i}.md`, i + 1, [
        chunk(`content-${i}`, [1, 0, 0]),
      ])
    }
    await index.flush()
    expect(files.size).toBe(64)

    let macrotaskRanBeforeLoadResolved = false
    const loadPromise = new VectorStore(adapter).getIndex(model)
    setTimeout(() => {
      macrotaskRanBeforeLoadResolved = true
    }, 0)

    const reloaded = await loadPromise
    expect(reloaded.chunkCount).toBe(600)
    expect(macrotaskRanBeforeLoadResolved).toBe(true)
  })
})

describe('v1/v2 shard format compatibility and stored norms', () => {
  it('reads legacy v1 shards, upgrades dirty shards to v2 on flush, and reuses stored v2 norms without recomputing', async () => {
    const { adapter, files, folders } = memoryAdapter()
    const modelDir = '.smtcmp_vector_store/provider%2Fmodel'
    folders.add('.smtcmp_vector_store')
    folders.add(modelDir)

    // Determine the exact shard number for notes/legacy.md using a probe index.
    const probe = await new VectorStore(memoryAdapter().adapter).getIndex(model)
    probe.setFile('notes/legacy.md', 10, [chunk('legacy', [3, 4, 0], 1)])
    const shard = getInternalFiles(probe).get('notes/legacy.md')?.shard
    expect(shard).toBeDefined()
    if (shard === undefined) return

    const shardPath = `${modelDir}/${String(shard).padStart(2, '0')}.bin`
    const v1Buffer = encodeLegacyV1Shard(model.id, model.dimension, [
      {
        path: 'notes/legacy.md',
        mtime: 10,
        chunks: [
          chunk('legacy-a', [3, 4, 0], 1),
          chunk('legacy-b', [0, 0, 2], 5),
        ],
      },
    ])
    files.set(shardPath, v1Buffer)

    // Load v1 shard: norms should be computed on the fly.
    const loadedV1 = await new VectorStore(adapter).getIndex(model)
    const v1Entry = getInternalFiles(loadedV1).get('notes/legacy.md')
    expect(v1Entry).toBeDefined()
    expect(v1Entry?.norms[0]).toBeCloseTo(5, 6)
    expect(v1Entry?.norms[1]).toBeCloseTo(2, 6)

    const v1Search = loadedV1.search([3, 4, 0], {
      minSimilarity: 0.5,
      limit: 5,
    })
    expect(v1Search).toMatchObject([
      {
        path: 'notes/legacy.md',
        content: 'legacy-a',
        similarity: expect.closeTo(1, 5),
      },
    ])

    // Mutate note and flush: shard is written in v2 format with stored norms.
    loadedV1.setFile('notes/legacy.md', 20, [chunk('upgraded', [1, 0, 0], 2)])
    await loadedV1.flush()

    const v2Buffer = files.get(shardPath)
    expect(v2Buffer).toBeDefined()
    if (!v2Buffer) return
    const v2View = new DataView(v2Buffer)
    expect(v2View.getUint32(0, true)).toBe(SHARD_MAGIC)
    expect(v2View.getUint32(4, true)).toBe(2)

    // Overwrite the stored norm in the v2 buffer with a distinct sentinel value
    // to prove decodeShard slices stored norms instead of calling computeNorms.
    const headerLength = v2View.getUint32(8, true)
    const vectorOffset = Math.ceil((PREAMBLE_BYTES + headerLength) / 4) * 4
    const normsOffset =
      vectorOffset + 1 * model.dimension * Float32Array.BYTES_PER_ELEMENT
    expect(v2Buffer.byteLength).toBe(
      normsOffset + 1 * Float32Array.BYTES_PER_ELEMENT,
    )
    const tampered = v2Buffer.slice(0)
    new Float32Array(tampered, normsOffset, 1)[0] = 7.5
    files.set(shardPath, tampered)

    const loadedV2 = await new VectorStore(adapter).getIndex(model)
    const v2Entry = getInternalFiles(loadedV2).get('notes/legacy.md')
    expect(v2Entry).toBeDefined()
    expect(v2Entry?.norms[0]).toBeCloseTo(7.5, 6)
  })

  it('discards truncated or invalid v2 shards cleanly', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { adapter, files } = memoryAdapter()
      const index = await new VectorStore(adapter).getIndex(model)
      index.setFile('notes/a.md', 1, [chunk('a', [1, 0, 0])])
      await index.flush()

      const [shardPath, validBuffer] = [...files.entries()][0]

      // Truncated v2 buffer (missing norm bytes).
      files.set(shardPath, validBuffer.slice(0, validBuffer.byteLength - 4))
      const afterTruncated = await new VectorStore(adapter).getIndex(model)
      expect(afterTruncated.chunkCount).toBe(0)

      // Trailing extra bytes.
      const extended = new Uint8Array(validBuffer.byteLength + 4)
      extended.set(new Uint8Array(validBuffer), 0)
      files.set(shardPath, extended.buffer)
      const afterExtended = await new VectorStore(adapter).getIndex(model)
      expect(afterExtended.chunkCount).toBe(0)

      // Unsupported future version (version 3).
      const futureVersion = validBuffer.slice(0)
      new DataView(futureVersion).setUint32(4, 3, true)
      files.set(shardPath, futureVersion)
      const afterFuture = await new VectorStore(adapter).getIndex(model)
      expect(afterFuture.chunkCount).toBe(0)

      expect(warnSpy).toHaveBeenCalledTimes(3)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('reads both v1 and v2 shards accurately in VectorStore.getStats', async () => {
    const { adapter, files, folders } = memoryAdapter()
    const store = new VectorStore(adapter)

    // Write one v2 shard via flush.
    const index = await store.getIndex(model)
    index.setFile('notes/v2.md', 1, [
      chunk('v2-a', [1, 0, 0]),
      chunk('v2-b', [0, 1, 0]),
    ])
    await index.flush()
    const [v2Path, v2Buffer] = [...files.entries()][0]

    // Pick a different shard filename for a v1 shard in the same model folder.
    const modelDir = v2Path.slice(0, v2Path.lastIndexOf('/'))
    folders.add('.smtcmp_vector_store')
    folders.add(modelDir)
    const v1Path = v2Path.endsWith('00.bin')
      ? `${modelDir}/01.bin`
      : `${modelDir}/00.bin`
    const v1Buffer = encodeLegacyV1Shard(model.id, model.dimension, [
      {
        path: 'notes/v1.md',
        mtime: 2,
        chunks: [chunk('v1-a', [0, 0, 1])],
      },
    ])
    files.set(v1Path, v1Buffer)

    const stats = await store.getStats()
    expect(stats).toEqual([
      {
        model: model.id,
        rowCount: 3,
        totalDataBytes: v2Buffer.byteLength + v1Buffer.byteLength,
      },
    ])
  })
})
