import { jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { SerializedLexicalNode } from 'lexical'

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

/* Template Table */
export type TemplateContent = {
  nodes: SerializedLexicalNode[]
}

export const templateTable = pgTable('template', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull().unique(),
  content: jsonb('content').notNull().$type<TemplateContent>(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
})

export type SelectTemplate = typeof templateTable.$inferSelect
