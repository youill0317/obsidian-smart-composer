import { SerializedLexicalNode } from 'lexical'

import type { LegacyPgliteClient } from '../../DatabaseManager'
import { DatabaseNotInitializedException } from '../../exception'

export type LegacyTemplateContent = {
  nodes: SerializedLexicalNode[]
}

export type SelectTemplate = {
  id: string
  name: string
  content: LegacyTemplateContent
  createdAt: Date
  updatedAt: Date
}

export class TemplateRepository {
  private db: LegacyPgliteClient | null

  constructor(db: LegacyPgliteClient | null) {
    this.db = db
  }

  async findAll(): Promise<SelectTemplate[]> {
    if (!this.db) {
      throw new DatabaseNotInitializedException()
    }
    const { rows } = await this.db.query<SelectTemplate>(
      'SELECT id, name, content, created_at AS "createdAt", updated_at AS "updatedAt" FROM "template"',
    )
    return rows
  }

  async delete(id: string): Promise<boolean> {
    if (!this.db) {
      throw new DatabaseNotInitializedException()
    }
    const { rows } = await this.db.query<{ id: string }>(
      'DELETE FROM "template" WHERE id = $1 RETURNING id',
      [id],
    )
    return rows.length > 0
  }
}
