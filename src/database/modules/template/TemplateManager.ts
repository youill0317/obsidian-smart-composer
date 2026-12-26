import type { LegacyPgliteClient } from '../../DatabaseManager'

import { SelectTemplate, TemplateRepository } from './TemplateRepository'

export class LegacyTemplateManager {
  private repository: TemplateRepository

  constructor(db: LegacyPgliteClient) {
    this.repository = new TemplateRepository(db)
  }

  async findAllTemplates(): Promise<SelectTemplate[]> {
    return await this.repository.findAll()
  }

  async deleteTemplate(id: string): Promise<boolean> {
    return await this.repository.delete(id)
  }
}
