import { Command } from 'obsidian'

import { Template } from '../../database/json/template/types'

export type TemplateCommandHost = {
  addCommand: (command: Command) => Command
  removeCommand?: (commandId: string) => void
}

export function getTemplateCommandId(templateId: string): string {
  return `run-template-${templateId}`
}

export function getTemplateCommandName(templateName: string): string {
  return `Run template: ${templateName}`
}

export class TemplateCommandManager {
  private registeredTemplateIds = new Set<string>()
  private disposed = false

  constructor(
    private host: TemplateCommandHost,
    private onRunTemplate: (templateId: string) => void | Promise<void>,
  ) {}

  public syncAll(templates: Template[]): void {
    if (this.disposed) return

    const enabledIds = new Set<string>()
    for (const template of templates) {
      if (template.registerInCommandPalette) {
        enabledIds.add(template.id)
      }
    }

    for (const existingId of [...this.registeredTemplateIds]) {
      if (!enabledIds.has(existingId)) {
        this.removeTemplate(existingId)
      }
    }

    for (const template of templates) {
      if (template.registerInCommandPalette) {
        this.syncTemplate(template)
      }
    }
  }

  public syncTemplate(template: Template): void {
    if (this.disposed) return

    const commandId = getTemplateCommandId(template.id)
    if (!template.registerInCommandPalette) {
      this.removeTemplate(template.id)
      return
    }

    if (this.registeredTemplateIds.has(template.id)) {
      this.host.removeCommand?.(commandId)
    }

    this.host.addCommand({
      id: commandId,
      name: getTemplateCommandName(template.name),
      callback: () => {
        void this.onRunTemplate(template.id)
      },
    })
    this.registeredTemplateIds.add(template.id)
  }

  public removeTemplate(templateId: string): void {
    if (!this.registeredTemplateIds.has(templateId)) return
    this.host.removeCommand?.(getTemplateCommandId(templateId))
    this.registeredTemplateIds.delete(templateId)
  }

  public cleanup(): void {
    this.disposed = true
    for (const templateId of [...this.registeredTemplateIds]) {
      this.host.removeCommand?.(getTemplateCommandId(templateId))
    }
    this.registeredTemplateIds.clear()
  }
}
