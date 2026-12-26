import { App, Notice, TFile } from 'obsidian'

import { MentionableImage } from '../../types/mentionable'

// Larger files are read fully into memory as base64 and stored in chat
// history; providers reject images this big anyway.
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024

const VAULT_IMAGE_MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

export function getVaultImageMimeType(extension: string): string | null {
  return VAULT_IMAGE_MIME_TYPES[extension.toLowerCase()] ?? null
}

export function parseImageDataUrl(dataUrl: string): {
  mimeType: string
  base64Data: string
} {
  const matches = dataUrl.match(/^data:([^;]+);base64,(.+)/)
  if (!matches) {
    throw new Error('Invalid image data URL format')
  }
  const [, mimeType, base64Data] = matches
  return { mimeType, base64Data }
}

export async function filesToMentionableImages(
  files: File[],
): Promise<MentionableImage[]> {
  const accepted = files.filter((file) => file.size <= MAX_IMAGE_BYTES)
  if (accepted.length < files.length) {
    new Notice('Skipped images larger than 20 MB.')
  }
  return Promise.all(accepted.map(fileToMentionableImage))
}

export async function vaultFilesToMentionableImages(
  files: TFile[],
  app: App,
): Promise<MentionableImage[]> {
  let skippedOversized = false
  const accepted: { file: TFile; mimeType: string }[] = []

  for (const file of files) {
    const mimeType = getVaultImageMimeType(file.extension)
    if (!mimeType) continue

    const statSize = file.stat?.size ?? 0
    if (statSize > MAX_IMAGE_BYTES) {
      skippedOversized = true
      continue
    }
    accepted.push({ file, mimeType })
  }

  const results: MentionableImage[] = []
  for (const { file, mimeType } of accepted) {
    const buffer = await app.vault.readBinary(file)
    if (buffer.byteLength > MAX_IMAGE_BYTES) {
      skippedOversized = true
      continue
    }
    const base64 = arrayBufferToBase64(buffer)
    results.push({
      type: 'image',
      name: file.name,
      mimeType,
      data: `data:${mimeType};base64,${base64}`,
    })
  }

  if (skippedOversized) {
    new Notice('Skipped images larger than 20 MB.')
  }

  return results
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  const chunks: string[] = []
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)))
  }
  return btoa(chunks.join(''))
}

async function fileToMentionableImage(file: File): Promise<MentionableImage> {
  const base64Data = await fileToBase64(file)
  return {
    type: 'image',
    name: file.name,
    mimeType: file.type,
    data: base64Data,
  }
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.readAsDataURL(file)
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('Failed to read file'))
  })
}
