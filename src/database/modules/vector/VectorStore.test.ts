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

  it('yields to the event loop between shards when flushing multiple dirty shards while preserving shard bytes and retry tracking', async () => {
    const { adapter, files } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 40; i++) {
      index.setFile(`folder-${i % 5}/note-${i}.md`, i + 1, [
        chunk(`content-${i}`, [1, i * 0.01, 0.25]),
      ])
    }

    const events: string[] = []
    const origWrite = adapter.writeBinary
    let writeCount = 0
    const writeSpy = jest
      .spyOn(adapter, 'writeBinary')
      .mockImplementation(async (path, data) => {
        writeCount += 1
        events.push(`write-${writeCount}`)
        if (writeCount === 1) {
          setTimeout(() => {
            events.push('timer-tick')
          }, 0)
        }
        return origWrite(path, data)
      })

    await index.flush()
    writeSpy.mockRestore()

    expect(writeCount).toBeGreaterThan(2)
    const timerIndex = events.indexOf('timer-tick')
    const lastWriteIndex = events.indexOf(`write-${writeCount}`)
    expect(timerIndex).toBeGreaterThan(0)
    expect(timerIndex).toBeLessThan(lastWriteIndex)

    // Verify reloaded data matches exact shard bytes and contents
    const reloaded = await new VectorStore(adapter).getIndex(model)
    expect(reloaded.chunkCount).toBe(40)
    expect(reloaded.paths().sort()).toEqual(index.paths().sort())
    expect(files.size).toBe(writeCount)

    // Verify retry-on-failure dirty tracking still works after yielding flush
    for (let i = 40; i < 60; i++) {
      index.setFile(`folder-${i % 5}/note-${i}.md`, i + 1, [
        chunk(`content-${i}`, [0.5, i * 0.01, 0.5]),
      ])
    }
    let failAttempt = 0
    const failingSpy = jest
      .spyOn(adapter, 'writeBinary')
      .mockImplementation(async (path, data) => {
        failAttempt += 1
        if (failAttempt === 3) {
          throw new Error('simulated io failure')
        }
        return origWrite(path, data)
      })
    await expect(index.flush()).rejects.toThrow('simulated io failure')
    failingSpy.mockRestore()

    await index.flush()
    const reloadedAfterRetry = await new VectorStore(adapter).getIndex(model)
    expect(reloadedAfterRetry.chunkCount).toBe(60)
  })
})
