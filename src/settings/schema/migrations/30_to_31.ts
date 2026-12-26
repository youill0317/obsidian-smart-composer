import { SettingMigration } from '../setting.types'

/**
 * Adds moveOriginalPdf (default true) to ocr options while preserving existing
 * OCR preferences.
 */
export const migrateFrom30To31: SettingMigration['migrate'] = (data) => {
  const newData: Record<string, unknown> = { ...data, version: 31 }
  const ocr =
    data.ocr && typeof data.ocr === 'object'
      ? (data.ocr as Record<string, unknown>)
      : {}

  newData.ocr = {
    ...ocr,
    moveOriginalPdf:
      typeof ocr.moveOriginalPdf === 'boolean' ? ocr.moveOriginalPdf : true,
  }

  return newData
}
