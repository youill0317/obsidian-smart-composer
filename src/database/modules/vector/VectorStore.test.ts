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
  const results = await reloaded.search([0, 1, 0], {
    minSimilarity: 0.5,
    limit: 10,
  })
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

    const results = await index.search([1, 0, 0], {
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

    const results = await index.search([1, 0, 0], {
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

    await expect(
      index.search([1, 0], { minSimilarity: 0, limit: 0 }),
    ).rejects.toThrow('Query embedding has 2 dimensions, expected 3')
    expect(
      await index.search([1, 0, 0], { minSimilarity: 0, limit: 0 }),
    ).toEqual([])
    expect(
      await index.search([1, 0, 0], { minSimilarity: 0, limit: -3 }),
    ).toEqual([])
    expect(
      await index.search([0, 0, 0], { minSimilarity: -1, limit: 5 }),
    ).toEqual([])

    const results = await index.search([1, 0, 0], {
      minSimilarity: -1,
      limit: 5,
    })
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
      const results = await index.search(query, { minSimilarity: 0.2, limit })
      const expected = reference.slice(0, limit)
      expect(results).toHaveLength(expected.length)
      results.forEach((result, idx) => {
        expect(result.path).toBe(expected[idx].path)
        expect(result.content).toBe(expected[idx].content)
        expect(result.similarity).toBeCloseTo(expected[idx].similarity, 5)
      })
    }
  })

  it('yields to the event loop when scanning a corpus that exceeds sliceBudgetMs', async () => {
    const { adapter } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 64; i++) {
      index.setFile(`notes/note-${i}.md`, i, [
        chunk(`chunk-${i}`, [Math.cos(i * 0.1), Math.sin(i * 0.1), 0.5]),
      ])
    }

    let timerRanBeforeSearchCompleted = false
    let searchCompleted = false

    const searchPromise = index
      .search([1, 0, 0], {
        minSimilarity: -1,
        limit: 10,
        sliceBudgetMs: 0,
      })
      .then((res) => {
        searchCompleted = true
        return res
      })

    const timerPromise = new Promise<void>((resolve) => {
      setTimeout(() => {
        if (!searchCompleted) {
          timerRanBeforeSearchCompleted = true
        }
        resolve()
      }, 0)
    })

    const [results] = await Promise.all([searchPromise, timerPromise])
    expect(results).toHaveLength(10)
    expect(timerRanBeforeSearchCompleted).toBe(true)
  })

  it('preserves 100% top-K ranking parity with a full-sort reference across global, file-only, folder, and mixed scopes while yielding', async () => {
    const { adapter } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    const query = [0.6, 0.7, 0.4]
    const queryNorm = Math.hypot(...query)

    const allChunks: { path: string; content: string; similarity: number }[] =
      []
    for (let i = 0; i < 80; i++) {
      const folder = i % 4 === 0 ? 'work' : i % 4 === 1 ? 'work-extra' : 'notes'
      const path = `${folder}/note-${i}.md`
      const fileChunks = []
      for (let c = 0; c < 2; c++) {
        const angle = (i * 2 + c + 1) * 0.021
        const vec = [Math.cos(angle), Math.sin(angle), ((i + c) % 9) * 0.08]
        const content = `chunk-${i}-${c}`
        fileChunks.push(chunk(content, vec, c + 1))

        const f32 = new Float32Array(vec)
        const dot = f32[0] * query[0] + f32[1] * query[1] + f32[2] * query[2]
        const norm = Math.sqrt(
          f32[0] * f32[0] + f32[1] * f32[1] + f32[2] * f32[2],
        )
        const similarity = dot / (norm * queryNorm)
        allChunks.push({ path, content, similarity })
      }
      index.setFile(path, i, fileChunks)
    }

    const scopes = [
      undefined,
      {
        files: [
          'notes/note-2.md',
          'work/note-4.md',
          'notes/note-10.md',
          'work-extra/note-5.md',
        ],
        folders: [],
      },
      { files: [], folders: ['work'] },
      { files: ['notes/note-2.md', 'notes/note-6.md'], folders: ['work'] },
    ]

    for (const scope of scopes) {
      const matchesScope = createScopeMatcher(scope)
      const expected = allChunks
        .filter((item) => matchesScope(item.path) && item.similarity > 0.1)
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, 10)

      const results = await index.search(query, {
        minSimilarity: 0.1,
        limit: 10,
        scope,
        sliceBudgetMs: 0,
      })

      expect(results).toHaveLength(expected.length)
      results.forEach((result, idx) => {
        expect(result.path).toBe(expected[idx].path)
        expect(result.content).toBe(expected[idx].content)
        expect(result.similarity).toBeCloseTo(expected[idx].similarity, 6)
      })
    }
  })

  it('restarts and excludes deleted or replaced note content when setFile and deleteFiles run between slices', async () => {
    const { adapter } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 64; i++) {
      index.setFile(`notes/note-${i}.md`, i, [
        chunk(`original-${i}`, [1, i * 0.01, 0]),
      ])
    }

    const searchPromise = index.search([1, 0, 0], {
      minSimilarity: 0,
      limit: 5,
      sliceBudgetMs: 0,
    })

    // Mutate top-ranked notes while the search is yielding between slices
    setTimeout(() => {
      index.setFile('notes/note-0.md', 999, [chunk('replaced-0', [1, 0, 0])])
      index.setFile('notes/note-1.md', 999, [chunk('demoted-1', [0, 0, 1])])
      index.deleteFiles(['notes/note-2.md'])
    }, 0)

    const results = await searchPromise
    const expectedAfterMutation = await index.search([1, 0, 0], {
      minSimilarity: 0,
      limit: 5,
      sliceBudgetMs: Infinity,
    })

    expect(results).toEqual(expectedAfterMutation)
    expect(results).toHaveLength(5)
    expect(results[0]).toMatchObject({
      path: 'notes/note-0.md',
      content: 'replaced-0',
    })
    expect(results.map((r) => r.content)).not.toContain('original-0')
    expect(results.map((r) => r.content)).not.toContain('original-1')
    expect(results.map((r) => r.content)).not.toContain('original-2')
    expect(results.map((r) => r.path)).not.toContain('notes/note-1.md')
    expect(results.map((r) => r.path)).not.toContain('notes/note-2.md')
  })

  it('returns empty results when clear runs between slices', async () => {
    const { adapter } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 64; i++) {
      index.setFile(`notes/note-${i}.md`, i, [
        chunk(`original-${i}`, [1, i * 0.01, 0]),
      ])
    }

    const searchPromise = index.search([1, 0, 0], {
      minSimilarity: 0,
      limit: 10,
      sliceBudgetMs: 0,
    })

    setTimeout(() => {
      index.clear()
    }, 0)

    const results = await searchPromise
    expect(results).toEqual([])
    expect(index.chunkCount).toBe(0)
  })

  it('terminates and still excludes deleted or replaced content under continuous mutations exceeding max restarts', async () => {
    const { adapter } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 64; i++) {
      index.setFile(`notes/note-${i}.md`, i, [
        chunk(`original-${i}`, [1, i * 0.01, 0]),
      ])
    }

    const deletedPaths = new Set<string>()
    const replacedOldContents = new Set<string>()
    let tick = 0
    let done = false

    const scheduleMutation = () => {
      setTimeout(() => {
        if (done) return
        const targetIndex = tick++
        if (targetIndex < 20) {
          const path = `notes/note-${targetIndex}.md`
          if (targetIndex % 2 === 0) {
            index.deleteFiles([path])
            deletedPaths.add(path)
          } else {
            index.setFile(path, 1000 + targetIndex, [
              chunk(`replaced-${targetIndex}`, [0, 0, 1]),
            ])
            replacedOldContents.add(`original-${targetIndex}`)
          }
          scheduleMutation()
        }
      }, 0)
    }

    const searchPromise = index.search([1, 0, 0], {
      minSimilarity: 0,
      limit: 10,
      sliceBudgetMs: 0,
    })
    scheduleMutation()

    const results = await searchPromise
    done = true

    expect(tick).toBeGreaterThan(2)
    for (const result of results) {
      expect(deletedPaths.has(result.path)).toBe(false)
      expect(replacedOldContents.has(result.content)).toBe(false)
    }
  })

  it('rejects with AbortError when signal is already aborted or aborts between slices', async () => {
    const { adapter } = memoryAdapter()
    const index = await new VectorStore(adapter).getIndex(model)
    for (let i = 0; i < 64; i++) {
      index.setFile(`notes/note-${i}.md`, i, [chunk(`chunk-${i}`, [1, 0, 0])])
    }

    const preAborted = new AbortController()
    preAborted.abort()
    await expect(
      index.search([1, 0, 0], {
        minSimilarity: 0,
        limit: 10,
        signal: preAborted.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })

    const midScanController = new AbortController()
    const searchPromise = index.search([1, 0, 0], {
      minSimilarity: 0,
      limit: 10,
      signal: midScanController.signal,
      sliceBudgetMs: 0,
    })
    midScanController.abort()

    await expect(searchPromise).rejects.toMatchObject({ name: 'AbortError' })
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
    const expectedLengths = new Map<string, number>([
      [pathA, 2 * model.dimension * Float32Array.BYTES_PER_ELEMENT],
      [pathB, 1 * model.dimension * Float32Array.BYTES_PER_ELEMENT],
      [pathC, 3 * model.dimension * Float32Array.BYTES_PER_ELEMENT],
    ])
    const seenBuffers = new Set<ArrayBufferLike>()

    for (const [path, expectedByteLength] of expectedLengths.entries()) {
      const entry = internalFiles.get(path)
      expect(entry).toBeDefined()
      if (!entry) continue
      expect(entry.vectors.byteOffset).toBe(0)
      expect(entry.vectors.byteLength).toBe(expectedByteLength)
      expect(entry.vectors.buffer.byteLength).toBe(entry.vectors.byteLength)
      seenBuffers.add(entry.vectors.buffer)
    }

    expect(seenBuffers.size).toBe(3)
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
    }: Awaited<ReturnType<typeof index.search>>[number]) => rest

    const query = [1, 0, 0]
    const beforeReopen = (
      await index.search(query, { minSimilarity: 0, limit: 10 })
    ).map(stripId)

    const reloaded = await new VectorStore(adapter).getIndex(model)
    const afterReopen = (
      await reloaded.search(query, { minSimilarity: 0, limit: 10 })
    ).map(stripId)
    expect(afterReopen).toEqual(beforeReopen)

    const internalFiles = getInternalFiles(reloaded)
    const previousBufferB = internalFiles.get(pathB)?.vectors.buffer
    const bufferC = internalFiles.get(pathC)?.vectors.buffer
    expect(previousBufferB).toBeDefined()
    expect(bufferC).toBeDefined()

    reloaded.deleteFiles([pathA])
    expect(internalFiles.has(pathA)).toBe(false)
    const afterDelete = (
      await reloaded.search(query, { minSimilarity: 0, limit: 10 })
    ).map(stripId)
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
    }

    const afterReplaceX = (
      await reloaded.search(query, { minSimilarity: 0, limit: 10 })
    ).map(stripId)
    expect(afterReplaceX).toEqual(
      beforeReopen.filter((result) => result.path === pathC),
    )

    const afterReplaceY = await reloaded.search([0, 1, 0], {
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
