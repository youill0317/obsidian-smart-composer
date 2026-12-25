import { VectorStorageAdapter, VectorStore } from './VectorStore'

const model = { id: 'provider/model', dimension: 3 }

function chunk(content: string, embedding: number[], startLine = 1) {
  return { content, metadata: { startLine, endLine: startLine }, embedding }
}

function memoryAdapter(): VectorStorageAdapter {
  const files = new Map<string, ArrayBuffer>()
  const folders = new Set<string>()
  return {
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
}

it('finds the right note and line after reopening an index', async () => {
  const adapter = memoryAdapter()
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

it('finds related chunks from stored file vectors while excluding the active file', async () => {
  const adapter = memoryAdapter()
  const index = await new VectorStore(adapter).getIndex(model)
  index.setFile('notes/active.md', 10, [
    chunk('active chunk 1', [1, 0, 0], 1),
    chunk('active chunk 2', [1, 0.2, 0], 10),
  ])
  index.setFile('notes/close.md', 20, [chunk('close match', [0.95, 0.1, 0], 3)])
  index.setFile('archive/far.md', 30, [chunk('orthogonal', [0, 0, 1], 1)])

  const related = index.findRelatedByFile('notes/active.md', {
    minSimilarity: 0.5,
    limit: 5,
  })

  expect(related).toHaveLength(1)
  expect(related[0]).toMatchObject({
    path: 'notes/close.md',
    content: 'close match',
    metadata: { startLine: 3 },
  })
  expect(related[0].similarity).toBeGreaterThan(0.95)
  expect(
    index.findRelatedByFile('notes/missing.md', {
      minSimilarity: 0,
      limit: 5,
    }),
  ).toEqual([])
})

it('excludes specified paths during similarity search', async () => {
  const adapter = memoryAdapter()
  const index = await new VectorStore(adapter).getIndex(model)
  index.setFile('a.md', 10, [chunk('alpha', [1, 0, 0])])
  index.setFile('b.md', 20, [chunk('beta', [0.9, 0.1, 0])])

  const results = index.search([1, 0, 0], {
    minSimilarity: 0.5,
    limit: 10,
    excludePaths: ['a.md'],
  })

  expect(results.map((r) => r.path)).toEqual(['b.md'])
})
