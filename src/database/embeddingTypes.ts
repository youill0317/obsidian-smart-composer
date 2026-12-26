export type VectorMetaData = {
  startLine: number
  endLine: number
}

// important: dimensions must be less than 2000!
export const supportedDimensionsForIndex = [
  128, 256, 384, 512, 768, 1024, 1280, 1536, 1792,
]

export type SelectEmbedding = {
  id: number
  path: string
  mtime: number
  content: string
  model: string
  dimension: number
  embedding: number[] | null
  metadata: VectorMetaData
}
