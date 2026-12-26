import { generateUuid } from './uuid'

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('generateUuid', () => {
  const originalCryptoDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'crypto',
  )

  afterEach(() => {
    if (originalCryptoDescriptor) {
      Object.defineProperty(globalThis, 'crypto', originalCryptoDescriptor)
    } else {
      Reflect.deleteProperty(globalThis, 'crypto')
    }
    jest.restoreAllMocks()
  })

  it('uses native crypto.randomUUID when available', () => {
    const mockRandomUUID = jest.fn(function (this: unknown) {
      expect(this).toBe(mockCrypto)
      return '12345678-1234-4123-8123-123456789abc'
    })
    const mockCrypto = {
      randomUUID: mockRandomUUID,
      getRandomValues: jest.fn(),
    }

    Object.defineProperty(globalThis, 'crypto', {
      value: mockCrypto,
      configurable: true,
    })

    expect(generateUuid()).toBe('12345678-1234-4123-8123-123456789abc')
    expect(mockRandomUUID).toHaveBeenCalledTimes(1)
    expect(mockCrypto.getRandomValues).not.toHaveBeenCalled()
  })

  it('falls back to crypto.getRandomValues when randomUUID is unavailable', () => {
    const getRandomValues = jest.fn((bytes: Uint8Array) => {
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = i
      }
      return bytes
    })

    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues },
      configurable: true,
    })

    const uuid = generateUuid()

    expect(getRandomValues).toHaveBeenCalledTimes(1)
    expect(uuid).toMatch(UUID_V4_REGEX)
    // bytes[6] = (0x06 & 0x0f) | 0x40 = 0x46, bytes[8] = (0x08 & 0x3f) | 0x80 = 0x88
    expect(uuid).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f')
  })

  it('falls back to Math.random when crypto is unavailable', () => {
    Object.defineProperty(globalThis, 'crypto', {
      value: undefined,
      configurable: true,
    })

    const ids = new Set(Array.from({ length: 20 }, () => generateUuid()))

    expect(ids.size).toBe(20)
    for (const id of ids) {
      expect(id).toMatch(UUID_V4_REGEX)
    }
  })

  it('generates unique valid v4 UUIDs with default runtime crypto', () => {
    const ids = new Set(Array.from({ length: 20 }, () => generateUuid()))

    expect(ids.size).toBe(20)
    for (const id of ids) {
      expect(id).toMatch(UUID_V4_REGEX)
    }
  })
})
