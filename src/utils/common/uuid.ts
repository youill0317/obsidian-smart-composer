const HEX_CHARS = Array.from({ length: 256 }, (_, i) =>
  (i + 0x100).toString(16).slice(1),
)

function formatUuidV4(bytes: Uint8Array): string {
  // RFC 4122 section 4.4: set version (4) and variant (10xx) bits
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80

  return (
    HEX_CHARS[bytes[0]] +
    HEX_CHARS[bytes[1]] +
    HEX_CHARS[bytes[2]] +
    HEX_CHARS[bytes[3]] +
    '-' +
    HEX_CHARS[bytes[4]] +
    HEX_CHARS[bytes[5]] +
    '-' +
    HEX_CHARS[bytes[6]] +
    HEX_CHARS[bytes[7]] +
    '-' +
    HEX_CHARS[bytes[8]] +
    HEX_CHARS[bytes[9]] +
    '-' +
    HEX_CHARS[bytes[10]] +
    HEX_CHARS[bytes[11]] +
    HEX_CHARS[bytes[12]] +
    HEX_CHARS[bytes[13]] +
    HEX_CHARS[bytes[14]] +
    HEX_CHARS[bytes[15]]
  )
}

export function generateUuid(): string {
  const webCrypto = globalThis.crypto

  if (typeof webCrypto?.randomUUID === 'function') {
    return webCrypto.randomUUID()
  }

  const bytes = new Uint8Array(16)
  if (typeof webCrypto?.getRandomValues === 'function') {
    webCrypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }

  return formatUuidV4(bytes)
}
