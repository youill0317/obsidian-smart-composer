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
    list: async (dir) => ({
      files: [...files.keys()].filter((path) => path.startsWith(`${dir}/`)),
      folders: [],
    }),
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

  it('writes 64 dirty shards with bounded concurrency in ascending order and checks dir once', async () => {
    const { adapter, getStats, resetStats } = delayedMemoryAdapter(5)
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 400; i++) {
      index.setFile(`dir-${i % 16}/doc-${i}.md`, i, [
        chunk(`content-${i}`, [1, i * 0.001, 0.5]),
      ])
    }

    resetStats()
    const existsSpy = jest.spyOn(adapter, 'exists')
    const writePaths: string[] = []
    const origWrite = adapter.writeBinary
    jest
      .spyOn(adapter, 'writeBinary')
      .mockImplementation(async (path, data) => {
        writePaths.push(path)
        return origWrite(path, data)
      })

    await index.flush()

    const stats = getStats()
    expect(writePaths).toHaveLength(64)
    expect(writePaths).toEqual([...writePaths].sort())
    expect(existsSpy).toHaveBeenCalledTimes(1)
    expect(stats.maxConcurrency).toBeGreaterThan(1)
    expect(stats.maxConcurrency).toBeLessThanOrEqual(8)
  })

  it('clears and flushes 64 shards with bounded concurrency and skips dir checks', async () => {
    const { adapter, files, getStats, resetStats } = delayedMemoryAdapter(5)
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 400; i++) {
      index.setFile(`dir-${i % 16}/doc-${i}.md`, i, [
        chunk(`content-${i}`, [1, i * 0.001, 0.5]),
      ])
    }
    await index.flush()
    expect(files.size).toBe(64)

    resetStats()
    const existsSpy = jest.spyOn(adapter, 'exists')
    index.clear()
    await index.flush()

    const stats = getStats()
    expect(files.size).toBe(0)
    expect(existsSpy.mock.calls.every(([path]) => path.endsWith('.bin'))).toBe(
      true,
    )
    expect(stats.maxConcurrency).toBeGreaterThan(1)
    expect(stats.maxConcurrency).toBeLessThanOrEqual(8)
  })

  it('waits for in-flight shard writes to settle before rejecting and recovers on retry', async () => {
    const { adapter } = delayedMemoryAdapter(0)
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 120; i++) {
      index.setFile(`dir-${i % 10}/doc-${i}.md`, i, [
        chunk(`content-${i}`, [1, 0, 0]),
      ])
    }

    const origWrite = adapter.writeBinary
    let inFlight = 0
    let callCount = 0
    const writeSpy = jest
      .spyOn(adapter, 'writeBinary')
      .mockImplementation(async (path, data) => {
        callCount += 1
        const currentCall = callCount
        inFlight += 1
        try {
          if (currentCall === 2) {
            await new Promise((resolve) => setTimeout(resolve, 5))
            throw new Error('disk full')
          }
          await new Promise((resolve) => setTimeout(resolve, 25))
          return await origWrite(path, data)
        } finally {
          inFlight -= 1
        }
      })

    await expect(index.flush()).rejects.toThrow('disk full')
    expect(inFlight).toBe(0)

    writeSpy.mockRestore()
    await index.flush()

    const reloaded = await new VectorStore(adapter).getIndex(model)
    expect(reloaded.chunkCount).toBe(120)
  })
})

function delayedMemoryAdapter(delayMs: number) {
  const files = new Map<string, ArrayBuffer>()
  const folders = new Set<string>()
  let active = 0
  let maxConcurrency = 0
  let readBinaryCalls = 0

  async function track<T>(fn: () => T): Promise<T> {
    active += 1
    if (active > maxConcurrency) {
      maxConcurrency = active
    }
    try {
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
      return fn()
    } finally {
      active -= 1
    }
  }

  const adapter: VectorStorageAdapter = {
    exists: (path) => track(() => folders.has(path) || files.has(path)),
    mkdir: (path) =>
      track(() => {
        const parts = path.split('/')
        for (let i = 1; i <= parts.length; i++) {
          folders.add(parts.slice(0, i).join('/'))
        }
      }),
    list: (dir) =>
      track(() => {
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
            childFolders.add(`${prefix}${rest.slice(0, slash)}`)
          }
        }
        for (const folder of folders) {
          if (!folder.startsWith(prefix)) continue
          const rest = folder.slice(prefix.length)
          if (rest && !rest.includes('/')) {
            childFolders.add(folder)
          }
        }
        return { files: childFiles, folders: [...childFolders] }
      }),
    writeBinary: (path, data) =>
      track(() => {
        files.set(path, data.slice(0))
      }),
    readBinary: (path) =>
      track(() => {
        readBinaryCalls += 1
        const data = files.get(path)
        if (!data) throw new Error(path)
        return data.slice(0)
      }),
    remove: (path) =>
      track(() => {
        files.delete(path)
      }),
  }

  return {
    adapter,
    files,
    folders,
    resetStats: () => {
      active = 0
      maxConcurrency = 0
      readBinaryCalls = 0
    },
    getStats: () => ({ maxConcurrency, readBinaryCalls }),
  }
}

describe('VectorStore.getStats', () => {
  it('serves exact persisted stats from memory for loaded models with zero readBinary calls', async () => {
    const { adapter, getStats, resetStats } = delayedMemoryAdapter(0)
    const store = new VectorStore(adapter)
    const modelA = { id: 'provider/model-a', dimension: 3 }
    const modelB = { id: 'provider/model-b', dimension: 3 }

    const indexA = await store.getIndex(modelA)
    indexA.setFile('notes/1.md', 1, [
      chunk('a1', [1, 0, 0]),
      chunk('a2', [0, 1, 0]),
    ])
    await indexA.flush()

    const indexB = await store.getIndex(modelB)
    indexB.setFile('notes/2.md', 2, [chunk('b1', [0, 0, 1])])
    await indexB.flush()

    // Unflushed mutations must not change persisted stats.
    indexA.setFile('notes/unflushed.md', 3, [chunk('u1', [1, 0, 0])])
    indexB.clear()

    const freshStore = new VectorStore(adapter)
    const expectedFromDisk = await freshStore.getStats()

    resetStats()
    const loadedStats = await store.getStats()
    expect(loadedStats).toEqual(expectedFromDisk)
    expect(getStats().readBinaryCalls).toBe(0)

    // After flushing mutations, loaded stats reflect the new on-disk state.
    await indexA.flush()
    await indexB.flush()

    const expectedAfterFlush = await new VectorStore(adapter).getStats()
    resetStats()
    const loadedStatsAfterFlush = await store.getStats()
    expect(loadedStatsAfterFlush).toEqual(expectedAfterFlush)
    expect(loadedStatsAfterFlush.map((s) => s.model)).toEqual([modelA.id])
    expect(loadedStatsAfterFlush[0].rowCount).toBe(3)
    expect(getStats().readBinaryCalls).toBe(0)
  })

  it('reads unloaded models concurrently within bounds and matches disk stats for mixed and corrupt directories', async () => {
    const { adapter, files, folders, getStats, resetStats } =
      delayedMemoryAdapter(4)
    const writerStore = new VectorStore(adapter)
    const models = [
      { id: 'provider/model-z', dimension: 3 },
      { id: 'provider/model-a', dimension: 3 },
      { id: 'provider/model-m', dimension: 3 },
    ]

    for (const m of models) {
      const idx = await writerStore.getIndex(m)
      for (let i = 0; i < 80; i++) {
        idx.setFile(`folder-${i % 8}/note-${i}.md`, i, [
          chunk(`${m.id}-${i}`, [1, i * 0.01, 0]),
        ])
      }
      await idx.flush()
    }

    // Add a corrupt shard in model-a and a directory with only a corrupt shard.
    const modelADir = '.smtcmp_vector_store/provider%2Fmodel-a'
    files.set(`${modelADir}/63.bin`, new Uint8Array([1, 2, 3, 4]).buffer)
    const corruptOnlyDir = '.smtcmp_vector_store/provider%2Fcorrupt-only'
    folders.add(corruptOnlyDir)
    files.set(`${corruptOnlyDir}/00.bin`, new Uint8Array([9, 9, 9]).buffer)

    // Unloaded store reads all models with bounded concurrency.
    const unloadedStore = new VectorStore(adapter)
    resetStats()
    const unloadedStats = await unloadedStore.getStats()
    const unloadedCounters = getStats()

    expect(unloadedStats.map((s) => s.model)).toEqual([
      'provider/model-a',
      'provider/model-m',
      'provider/model-z',
    ])
    expect(unloadedCounters.maxConcurrency).toBeGreaterThan(1)
    expect(unloadedCounters.maxConcurrency).toBeLessThanOrEqual(8)

    // Mixed store: load model-a (which has a corrupt shard), leave model-m and model-z unloaded.
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const mixedStore = new VectorStore(adapter)
      await mixedStore.getIndex(models[1]) // model-a

      resetStats()
      const mixedStats = await mixedStore.getStats()
      const mixedCounters = getStats()

      expect(mixedStats).toEqual(unloadedStats)
      expect(mixedCounters.readBinaryCalls).toBeLessThan(
        unloadedCounters.readBinaryCalls,
      )
      expect(mixedCounters.maxConcurrency).toBeGreaterThan(1)
      expect(mixedCounters.maxConcurrency).toBeLessThanOrEqual(8)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('refreshes loaded stats from disk when { refresh: true } is passed after external vault sync', async () => {
    const { adapter, files, folders, getStats, resetStats } =
      delayedMemoryAdapter(0)
    const store = new VectorStore(adapter)
    const model = { id: 'provider/model-sync', dimension: 3 }

    const index = await store.getIndex(model)
    index.setFile('notes/a.md', 1, [chunk('a1', [1, 0, 0])])
    index.setFile('notes/b.md', 1, [chunk('b1', [0, 1, 0])])
    await index.flush()

    // Simulate external vault sync via a separate writer sharing the adapter.
    const externalStore = new VectorStore(adapter)
    const externalIndex = await externalStore.getIndex(model)
    externalIndex.deleteFiles(['notes/b.md'])
    externalIndex.setFile('notes/c.md', 2, [
      chunk('c1', [0, 0, 1]),
      chunk('c2', [1, 1, 0]),
    ])
    await externalIndex.flush()

    const expectedFromDisk = await new VectorStore(adapter).getStats()

    // Explicit refresh re-reads from disk and reconciles cached stats.
    resetStats()
    const refreshedStats = await store.getStats({ refresh: true })
    expect(refreshedStats).toEqual(expectedFromDisk)
    expect(refreshedStats[0].rowCount).toBe(3)
    expect(getStats().readBinaryCalls).toBeGreaterThan(0)

    // Subsequent non-refresh call serves the reconciled stats from memory.
    resetStats()
    const cachedAfterRefresh = await store.getStats()
    expect(cachedAfterRefresh).toEqual(expectedFromDisk)
    expect(getStats().readBinaryCalls).toBe(0)

    // External deletion of the model directory is reflected on refresh.
    const modelDir = '.smtcmp_vector_store/provider%2Fmodel-sync'
    for (const path of [...files.keys()]) {
      if (path.startsWith(`${modelDir}/`)) {
        files.delete(path)
      }
    }
    folders.delete(modelDir)

    expect(await store.getStats({ refresh: true })).toEqual([])
    expect(await store.getStats()).toEqual([])
  })

  it('automatically detects external vault sync changes via adapter.stat without re-reading unchanged shards', async () => {
    const files = new Map<string, { data: ArrayBuffer; mtime: number }>()
    const folders = new Set<string>()
    let clock = 1000
    let readBinaryCalls = 0
    let statCalls = 0

    const adapter: VectorStorageAdapter = {
      exists: async (path) => folders.has(path) || files.has(path),
      mkdir: async (path) => {
        const parts = path.split('/')
        for (let i = 1; i <= parts.length; i++) {
          folders.add(parts.slice(0, i).join('/'))
        }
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
            childFolders.add(`${prefix}${rest.slice(0, slash)}`)
          }
        }
        for (const folder of folders) {
          if (!folder.startsWith(prefix)) continue
          const rest = folder.slice(prefix.length)
          if (rest && !rest.includes('/')) {
            childFolders.add(folder)
          }
        }
        return { files: childFiles, folders: [...childFolders] }
      },
      writeBinary: async (path, data) => {
        clock += 10
        files.set(path, { data: data.slice(0), mtime: clock })
      },
      readBinary: async (path) => {
        readBinaryCalls += 1
        const entry = files.get(path)
        if (!entry) throw new Error(path)
        return entry.data.slice(0)
      },
      remove: async (path) => {
        files.delete(path)
      },
      stat: async (path) => {
        statCalls += 1
        const entry = files.get(path)
        if (!entry) return null
        return {
          type: 'file',
          ctime: entry.mtime,
          mtime: entry.mtime,
          size: entry.data.byteLength,
        }
      },
    }

    const store = new VectorStore(adapter)
    const model = { id: 'provider/model-stat', dimension: 3 }
    const index = await store.getIndex(model)
    for (let i = 0; i < 20; i++) {
      index.setFile(`notes/note-${i}.md`, 1, [chunk(`c-${i}`, [1, i * 0.1, 0])])
    }
    await index.flush()
    const totalShards = files.size

    // No external changes: stat validates all shards, zero readBinary calls.
    readBinaryCalls = 0
    statCalls = 0
    const initialStats = await store.getStats()
    expect(initialStats[0].rowCount).toBe(20)
    expect(statCalls).toBe(totalShards)
    expect(readBinaryCalls).toBe(0)

    // External vault sync modifies one note and removes another.
    const externalStore = new VectorStore(adapter)
    const externalIndex = await externalStore.getIndex(model)
    externalIndex.setFile('notes/note-0.md', 2, [
      chunk('c-0-v1', [1, 0, 0]),
      chunk('c-0-v2', [0, 1, 0]),
    ])
    externalIndex.deleteFiles(['notes/note-1.md'])
    await externalIndex.flush()

    const expectedFromDisk = await new VectorStore(adapter).getStats()

    // Non-refresh getStats automatically detects the external sync changes
    // and only re-reads the changed shard(s), not all shards.
    readBinaryCalls = 0
    const syncedStats = await store.getStats()
    expect(syncedStats).toEqual(expectedFromDisk)
    expect(syncedStats[0].rowCount).toBe(20)
    expect(readBinaryCalls).toBeGreaterThan(0)
    expect(readBinaryCalls).toBeLessThan(totalShards)

    // Following getStats call has 0 readBinary calls again.
    readBinaryCalls = 0
    const cachedAgain = await store.getStats()
    expect(cachedAgain).toEqual(expectedFromDisk)
    expect(readBinaryCalls).toBe(0)
  })

  it('does not clobber newer flushed stats when a flush overlaps with getStats({ refresh: true })', async () => {
    const { adapter } = delayedMemoryAdapter(5)
    const store = new VectorStore(adapter)
    const model = { id: 'provider/model-race', dimension: 3 }

    const index = await store.getIndex(model)
    index.setFile('notes/1.md', 1, [chunk('c1', [1, 0, 0])])
    await index.flush()

    // Trigger a refresh and a concurrent flush adding a second file.
    const refreshPromise = store.getStats({ refresh: true })
    index.setFile('notes/2.md', 2, [
      chunk('c2', [0, 1, 0]),
      chunk('c3', [0, 0, 1]),
    ])
    const flushPromise = index.flush()

    await Promise.all([refreshPromise, flushPromise])

    // After both complete, cached stats must reflect the newer flush (3 chunks).
    const finalStats = await store.getStats()
    const diskStats = await new VectorStore(adapter).getStats()
    expect(finalStats).toEqual(diskStats)
    expect(finalStats[0].rowCount).toBe(3)
  })
})
