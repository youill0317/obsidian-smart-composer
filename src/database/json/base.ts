import { App, normalizePath } from 'obsidian'
import path from 'path-browserify'

// Last operation queued on each data directory. Repositories are created per
// view, so the queue is shared by all instances.
const lastOperations = new Map<string, Promise<unknown>>()

export abstract class AbstractJsonRepository<T, M> {
  protected dataDir: string
  protected app: App

  constructor(app: App, dataDir: string) {
    this.app = app
    this.dataDir = normalizePath(dataDir)
    this.ensureDirectory()
  }

  private async ensureDirectory(): Promise<void> {
    if (!(await this.app.vault.adapter.exists(this.dataDir))) {
      await this.app.vault.adapter.mkdir(this.dataDir)
    }
  }

  // Each subclass implements how to generate a file name from a data row.
  protected abstract generateFileName(row: T): string

  // Each subclass implements how to parse a file name into metadata.
  protected abstract parseFileName(fileName: string): M | null

  // Runs the operation after every operation queued before it on this data
  // directory. Queue a read-modify-write as one operation: update writes the
  // new file before deleting the old one, so two interleaved updates of a
  // record would leave two files.
  protected enqueue<R>(operation: () => Promise<R>): Promise<R> {
    const previous = lastOperations.get(this.dataDir) ?? Promise.resolve()
    const result = previous.then(operation)
    lastOperations.set(
      this.dataDir,
      result.catch(() => {}),
    )
    return result
  }

  // File names embed ids read from JSON bodies, so keep every path inside
  // dataDir and in the subclass's own file-name format.
  private resolvePath(fileName: string): string {
    if (
      fileName.includes('/') ||
      fileName.includes('\\') ||
      this.parseFileName(fileName) === null
    ) {
      throw new Error(`Invalid file name: ${fileName}`)
    }
    return normalizePath(path.join(this.dataDir, fileName))
  }

  public async create(row: T): Promise<void> {
    const fileName = this.generateFileName(row)
    const filePath = this.resolvePath(fileName)
    const content = JSON.stringify(row, null, 2)

    if (await this.app.vault.adapter.exists(filePath)) {
      throw new Error(`File already exists: ${filePath}`)
    }

    await this.app.vault.adapter.write(filePath, content)
  }

  public async update(oldRow: T, newRow: T): Promise<void> {
    const oldFileName = this.generateFileName(oldRow)
    const newFileName = this.generateFileName(newRow)
    const content = JSON.stringify(newRow, null, 2)

    if (oldFileName === newFileName) {
      // Simple update - filename hasn't changed
      const filePath = this.resolvePath(oldFileName)
      await this.app.vault.adapter.write(filePath, content)
    } else {
      // Filename has changed - create new file and delete old one
      const newFilePath = this.resolvePath(newFileName)
      await this.app.vault.adapter.write(newFilePath, content)
      await this.delete(oldFileName)
    }
  }

  // List metadata for all records by parsing file names.
  public async listMetadata(): Promise<(M & { fileName: string })[]> {
    const files = await this.app.vault.adapter.list(this.dataDir)
    return files.files
      .map((filePath) => path.basename(filePath))
      .filter((fileName) => fileName.endsWith('.json'))
      .map((fileName) => {
        const metadata = this.parseFileName(fileName)
        return metadata ? { ...metadata, fileName } : null
      })
      .filter(
        (metadata): metadata is M & { fileName: string } => metadata !== null,
      )
  }

  public async read(fileName: string): Promise<T | null> {
    const filePath = this.resolvePath(fileName)
    if (!(await this.app.vault.adapter.exists(filePath))) return null

    const content = await this.app.vault.adapter.read(filePath)
    return JSON.parse(content) as T
  }

  protected async writeFile(fileName: string, row: T): Promise<void> {
    const filePath = this.resolvePath(fileName)
    const content = JSON.stringify(row, null, 2)
    await this.app.vault.adapter.write(filePath, content)
  }

  protected async deleteIfExists(fileName: string): Promise<boolean> {
    const filePath = this.resolvePath(fileName)
    if (!(await this.app.vault.adapter.exists(filePath))) return false
    await this.app.vault.adapter.remove(filePath)
    return true
  }

  public async delete(fileName: string): Promise<void> {
    const filePath = this.resolvePath(fileName)
    if (await this.app.vault.adapter.exists(filePath)) {
      await this.app.vault.adapter.remove(filePath)
    }
  }
}
