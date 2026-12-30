import { PgliteDatabase } from 'drizzle-orm/pglite'

import { SelectTemplate } from '../../schema'

import { TemplateRepository } from './TemplateRepository'

export class LegacyTemplateManager {
  private repository: TemplateRepository

  constructor(db: PgliteDatabase) {
    this.repository = new TemplateRepository(db)
  }

  async findAllTemplates(): Promise<SelectTemplate[]> {
    return await this.repository.findAll()
  }
}
