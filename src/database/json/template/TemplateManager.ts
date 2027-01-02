import fuzzysort from 'fuzzysort'
import { App, normalizePath } from 'obsidian'
import { v4 as uuidv4 } from 'uuid'

import { AbstractJsonRepository } from '../base'
import {
  DEFAULT_TEMPLATES_SEEDED_MARKER,
  ROOT_DIR,
  TEMPLATE_DIR,
} from '../constants'
import {
  DuplicateTemplateException,
  EmptyTemplateNameException,
} from '../exception'

import {
  DEFAULT_TEMPLATES,
  createDefaultTemplateNodes,
} from './defaultTemplates'
import { TEMPLATE_SCHEMA_VERSION, Template, TemplateMetadata } from './types'

export class TemplateManager extends AbstractJsonRepository<
  Template,
  TemplateMetadata
> {
  constructor(app: App) {
    super(app, `${ROOT_DIR}/${TEMPLATE_DIR}`)
  }

  protected generateFileName(template: Template): string {
    // Format: v{schemaVersion}_name_id.json (with name encoded)
    const encodedName = encodeURIComponent(template.name)
    return `v${TEMPLATE_SCHEMA_VERSION}_${encodedName}_${template.id}.json`
  }

  protected parseFileName(fileName: string): TemplateMetadata | null {
    const match = fileName.match(
      new RegExp(`^v${TEMPLATE_SCHEMA_VERSION}_(.+)_([0-9a-f-]+)\\.json$`),
    )
    if (!match) return null

    const encodedName = match[1]
    const id = match[2]
    const name = decodeURIComponent(encodedName)

    return { id, name, schemaVersion: TEMPLATE_SCHEMA_VERSION }
  }

  public async listTemplates(): Promise<
    (TemplateMetadata & { fileName: string })[]
  > {
    return this.enqueue(async () => {
      await this.ensureTemplateDirectories()
      return this.listMetadata()
    })
  }

  public async createTemplate(
    template: Omit<
      Template,
      'id' | 'createdAt' | 'updatedAt' | 'schemaVersion'
    >,
  ): Promise<Template> {
    if (template.name !== undefined && template.name.length === 0) {
      throw new EmptyTemplateNameException()
    }

    return this.enqueue(async () => {
      await this.ensureTemplateDirectories()

      const existingTemplate = await this.readByName(template.name)
      if (existingTemplate) {
        throw new DuplicateTemplateException(template.name)
      }

      const newTemplate: Template = {
        id: uuidv4(),
        ...template,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        schemaVersion: TEMPLATE_SCHEMA_VERSION,
      }

      await this.create(newTemplate)
      return newTemplate
    })
  }

  public async findById(id: string): Promise<Template | null> {
    return this.enqueue(async () => {
      await this.ensureTemplateDirectories()
      return this.readById(id)
    })
  }

  public async findByName(name: string): Promise<Template | null> {
    return this.enqueue(async () => {
      await this.ensureTemplateDirectories()
      return this.readByName(name)
    })
  }

  public async updateTemplate(
    id: string,
    updates: Partial<
      Omit<Template, 'id' | 'createdAt' | 'updatedAt' | 'schemaVersion'>
    >,
  ): Promise<Template | null> {
    if (updates.name !== undefined && updates.name.length === 0) {
      throw new EmptyTemplateNameException()
    }

    return this.enqueue(async () => {
      await this.ensureTemplateDirectories()

      const template = await this.readById(id)
      if (!template) return null

      if (updates.name && updates.name !== template.name) {
        const existingTemplate = await this.readByName(updates.name)
        if (existingTemplate) {
          throw new DuplicateTemplateException(updates.name)
        }
      }

      const updatedTemplate: Template = {
        ...template,
        ...updates,
        updatedAt: Date.now(),
      }

      await this.update(template, updatedTemplate)
      return updatedTemplate
    })
  }

  public async deleteTemplate(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureTemplateDirectories()

      const template = await this.readById(id)
      if (!template) return false

      const fileName = this.generateFileName(template)
      await this.delete(fileName)
      return true
    })
  }

  public async searchTemplates(query: string): Promise<Template[]> {
    return this.enqueue(async () => {
      await this.ensureTemplateDirectories()

      const allMetadata = await this.listMetadata()
      const results = fuzzysort.go(query, allMetadata, {
        keys: ['name'],
        threshold: 0.2,
        limit: 20,
        all: true,
      })

      const templates = (
        await Promise.all(
          results.map(async (result) => this.read(result.obj.fileName)),
        )
      ).filter((template): template is Template => template !== null)

      return templates
    })
  }

  public async seedDefaultTemplates(): Promise<Template[]> {
    return this.enqueue(async () => {
      const seededIds = await this.readSeededTemplateIds()
      const unseededDefaults = DEFAULT_TEMPLATES.filter(
        (template) => !seededIds.has(template.id),
      )
      if (unseededDefaults.length === 0) {
        return []
      }

      await this.ensureTemplateDirectories()
      const existingMetadata = await this.listMetadata()
      const created: Template[] = []
      let markerChanged = false

      try {
        for (const defaultTemplate of unseededDefaults) {
          const alreadyExists = existingMetadata.some(
            (meta) =>
              meta.id === defaultTemplate.id ||
              meta.name === defaultTemplate.name,
          )
          if (alreadyExists) {
            seededIds.add(defaultTemplate.id)
            markerChanged = true
            continue
          }

          const now = Date.now()
          const newTemplate: Template = {
            id: defaultTemplate.id,
            name: defaultTemplate.name,
            content: {
              nodes: createDefaultTemplateNodes(defaultTemplate.content),
            },
            createdAt: now,
            updatedAt: now,
            schemaVersion: TEMPLATE_SCHEMA_VERSION,
          }

          await this.create(newTemplate)
          created.push(newTemplate)
          existingMetadata.push({
            id: newTemplate.id,
            name: newTemplate.name,
            schemaVersion: TEMPLATE_SCHEMA_VERSION,
            fileName: this.generateFileName(newTemplate),
          })
          seededIds.add(defaultTemplate.id)
          markerChanged = true
        }
      } finally {
        if (markerChanged) {
          await this.writeSeededTemplateIds(seededIds)
        }
      }

      return created
    })
  }

  public async restoreDefaultTemplate(
    defaultTemplateId: string,
  ): Promise<Template | null> {
    const defaultTemplate = DEFAULT_TEMPLATES.find(
      (template) => template.id === defaultTemplateId,
    )
    if (!defaultTemplate) {
      return null
    }

    return this.enqueue(async () => {
      await this.ensureTemplateDirectories()
      const existingMetadata = await this.listMetadata()
      const alreadyExists = existingMetadata.some(
        (meta) =>
          meta.id === defaultTemplate.id || meta.name === defaultTemplate.name,
      )
      if (alreadyExists) {
        return null
      }

      const now = Date.now()
      const newTemplate: Template = {
        id: defaultTemplate.id,
        name: defaultTemplate.name,
        content: {
          nodes: createDefaultTemplateNodes(defaultTemplate.content),
        },
        createdAt: now,
        updatedAt: now,
        schemaVersion: TEMPLATE_SCHEMA_VERSION,
      }

      await this.create(newTemplate)

      const seededIds = await this.readSeededTemplateIds()
      if (!seededIds.has(defaultTemplate.id)) {
        seededIds.add(defaultTemplate.id)
        await this.writeSeededTemplateIds(seededIds)
      }

      return newTemplate
    })
  }

  private getSeededMarkerPath(): string {
    return normalizePath(`${ROOT_DIR}/${DEFAULT_TEMPLATES_SEEDED_MARKER}`)
  }

  private async ensureRootDirectory(): Promise<void> {
    const rootDir = normalizePath(ROOT_DIR)
    if (!(await this.app.vault.adapter.exists(rootDir))) {
      await this.app.vault.adapter.mkdir(rootDir)
    }
  }

  private async ensureTemplateDirectories(): Promise<void> {
    await this.ensureRootDirectory()
    await this.ensureDirectory()
  }

  // Runs inside a queued operation; queuing it again would wait for itself.
  private async readById(id: string): Promise<Template | null> {
    const allMetadata = await this.listMetadata()
    const targetMetadata = allMetadata.find((meta) => meta.id === id)

    if (!targetMetadata) return null

    return this.read(targetMetadata.fileName)
  }

  // Runs inside a queued operation; queuing it again would wait for itself.
  private async readByName(name: string): Promise<Template | null> {
    const allMetadata = await this.listMetadata()
    const targetMetadata = allMetadata.find((meta) => meta.name === name)

    if (!targetMetadata) return null

    return this.read(targetMetadata.fileName)
  }

  private async readSeededTemplateIds(): Promise<Set<string>> {
    const markerPath = this.getSeededMarkerPath()
    if (!(await this.app.vault.adapter.exists(markerPath))) {
      return new Set<string>()
    }

    try {
      const content = await this.app.vault.adapter.read(markerPath)
      const parsed: unknown = JSON.parse(content)
      if (
        parsed &&
        typeof parsed === 'object' &&
        Array.isArray((parsed as { seededIds?: unknown }).seededIds)
      ) {
        const ids = (parsed as { seededIds: unknown[] }).seededIds.filter(
          (id): id is string => typeof id === 'string',
        )
        return new Set(ids)
      }
      console.warn(
        `Invalid default templates marker format at "${markerPath}". Treating as empty.`,
      )
      return new Set<string>()
    } catch (error) {
      console.warn(
        `Failed to parse default templates marker at "${markerPath}". Treating as empty.`,
        error,
      )
      return new Set<string>()
    }
  }

  private async writeSeededTemplateIds(seededIds: Set<string>): Promise<void> {
    await this.ensureRootDirectory()
    const markerPath = this.getSeededMarkerPath()
    await this.app.vault.adapter.write(
      markerPath,
      JSON.stringify({ seededIds: Array.from(seededIds) }, null, 2),
    )
  }
}
