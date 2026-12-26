import { migrateFrom30To31 } from './30_to_31'

describe('migrateFrom30To31', () => {
  it('adds moveOriginalPdf defaulting to true while preserving existing ocr options', () => {
    const result = migrateFrom30To31({
      version: 30,
      ocr: {
        providerId: 'mistral-custom',
        enabled: false,
      },
    })

    expect(result).toEqual({
      version: 31,
      ocr: {
        providerId: 'mistral-custom',
        enabled: false,
        moveOriginalPdf: true,
      },
    })
  })

  it('preserves existing moveOriginalPdf when already present', () => {
    const result = migrateFrom30To31({
      version: 30,
      ocr: {
        providerId: 'mistral',
        enabled: true,
        moveOriginalPdf: false,
      },
    })

    expect(result.ocr).toMatchObject({
      providerId: 'mistral',
      enabled: true,
      moveOriginalPdf: false,
    })
  })

  it('creates ocr object with moveOriginalPdf true when ocr is missing', () => {
    const result = migrateFrom30To31({
      version: 30,
    })

    expect(result).toEqual({
      version: 31,
      ocr: {
        moveOriginalPdf: true,
      },
    })
  })
})
