function isAsciiLetter(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
}

function isAsciiDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39
}

function isHan(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff)
  )
}

function isHangul(code: number): boolean {
  return (
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x3130 && code <= 0x318f)
  )
}

function isKana(code: number): boolean {
  return code >= 0x3040 && code <= 0x30ff
}

function isCjkPunctuationOrFullwidth(code: number): boolean {
  return (
    (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)
  )
}

function isCyrillic(code: number): boolean {
  return code >= 0x0400 && code <= 0x052f
}

function isGreek(code: number): boolean {
  return (
    (code >= 0x0370 && code <= 0x03ff) || (code >= 0x1f00 && code <= 0x1fff)
  )
}

function isHebrew(code: number): boolean {
  return code >= 0x0590 && code <= 0x05ff
}

function isArabic(code: number): boolean {
  return (
    (code >= 0x0600 && code <= 0x06ff) ||
    (code >= 0x0750 && code <= 0x077f) ||
    (code >= 0x08a0 && code <= 0x08ff)
  )
}

function isIndic(code: number): boolean {
  return code >= 0x0900 && code <= 0x0dff
}

function isSoutheastAsian(code: number): boolean {
  return (
    (code >= 0x0e00 && code <= 0x109f) || (code >= 0x1780 && code <= 0x17ff)
  )
}

function isLatinExtended(code: number): boolean {
  return (
    (code >= 0x00c0 && code <= 0x024f) || (code >= 0x1e00 && code <= 0x1eff)
  )
}

/**
 * Deterministic, linear-time, zero-dependency Unicode token estimator
 * calibrated against cl100k_base across English prose, Markdown, source code,
 * European accented Latin, Cyrillic, Greek, Arabic, Hebrew, Indic, Southeast
 * Asian, CJK scripts (Han, Hiragana, Katakana, Hangul), numbers, punctuation,
 * and emoji.
 */
function estimateTokenCount(text: string): number {
  const len = text.length
  if (len === 0) {
    return 0
  }

  let tokens = 0
  let i = 0

  while (i < len) {
    const code = text.charCodeAt(i)

    // 1. UTF-16 surrogate pair (astral plane: emoji, rare CJK extensions, symbols)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        tokens += 2.75
        i += 2
        continue
      }
    }

    // 2. Whitespace (newlines + indentation, spaces, tabs)
    if (code === 0x0a || code === 0x0d) {
      let nlRun = 0
      while (
        i + nlRun < len &&
        (text.charCodeAt(i + nlRun) === 0x0a ||
          text.charCodeAt(i + nlRun) === 0x0d)
      ) {
        nlRun++
      }
      i += nlRun

      let indent = 0
      while (i + indent < len && text.charCodeAt(i + indent) === 0x20) {
        indent++
      }
      i += indent

      tokens +=
        Math.ceil(nlRun / 2) * 0.65 +
        (indent > 8 ? Math.ceil((indent - 8) / 8) : 0)
      continue
    }

    if (code === 0x20) {
      let run = 1
      while (i + run < len && text.charCodeAt(i + run) === 0x20) {
        run++
      }
      if (run === 1) {
        const next = i + 1 < len ? text.charCodeAt(i + 1) : 0
        if (!isAsciiLetter(next) && !isAsciiDigit(next)) {
          tokens += 0.25
        }
      } else {
        tokens += Math.ceil(run / 6)
      }
      i += run
      continue
    }

    if (code === 0x09) {
      let run = 1
      while (i + run < len && text.charCodeAt(i + run) === 0x09) {
        run++
      }
      tokens += Math.ceil(run / 2)
      i += run
      continue
    }

    // 3. ASCII words (including contractions like don't and camelCase identifiers)
    if (isAsciiLetter(code)) {
      let run = 1
      let transitions = 0
      let prevLower = code >= 0x61 && code <= 0x7a

      while (i + run < len) {
        const c = text.charCodeAt(i + run)
        if (isAsciiLetter(c)) {
          const isLower = c >= 0x61 && c <= 0x7a
          if (prevLower && !isLower) {
            transitions++
          }
          prevLower = isLower
          run++
        } else if (
          c === 0x27 &&
          i + run + 1 < len &&
          isAsciiLetter(text.charCodeAt(i + run + 1))
        ) {
          run++
        } else {
          break
        }
      }

      if (transitions > 0) {
        tokens += Math.max(1, (transitions + 1) * 0.85, run / 5.5)
      } else if (run <= 7) {
        tokens += 1
      } else {
        tokens += 1 + (run - 7) / 4.5
      }
      i += run
      continue
    }

    // 4. ASCII digits (cl100k_base chunks numbers in groups of up to 3 digits)
    if (isAsciiDigit(code)) {
      let run = 1
      while (i + run < len && isAsciiDigit(text.charCodeAt(i + run))) {
        run++
      }
      tokens += Math.ceil(run / 3)
      i += run
      continue
    }

    // 5. ASCII punctuation & symbols (group identical repeated runs like ---, ===, ```)
    if (code >= 0x21 && code <= 0x7e) {
      let run = 1
      while (i + run < len && text.charCodeAt(i + run) === code) {
        run++
      }
      tokens += run === 1 ? 0.72 : Math.ceil(run / 3)
      i += run
      continue
    }

    // 6. CJK scripts
    if (isHan(code)) {
      tokens += 1.18
      i++
      continue
    }
    if (isHangul(code)) {
      tokens += 1.15
      i++
      continue
    }
    if (isKana(code) || isCjkPunctuationOrFullwidth(code)) {
      tokens += 1.0
      i++
      continue
    }

    // 7. Other major Unicode scripts
    if (isCyrillic(code)) {
      tokens += 0.45
      i++
      continue
    }
    if (isGreek(code)) {
      tokens += 1.05
      i++
      continue
    }
    if (isHebrew(code)) {
      tokens += 1.15
      i++
      continue
    }
    if (isArabic(code)) {
      tokens += 0.78
      i++
      continue
    }
    if (isIndic(code)) {
      tokens += 1.15
      i++
      continue
    }
    if (isSoutheastAsian(code)) {
      tokens += 0.98
      i++
      continue
    }
    if (isLatinExtended(code)) {
      tokens += 0.85
      i++
      continue
    }

    // 8. BMP emoji, dingbats, misc symbols, ZWJ, variation selectors
    if (
      (code >= 0x2600 && code <= 0x27bf) ||
      code === 0x200d ||
      code === 0xfe0f
    ) {
      tokens += 2.0
      i++
      continue
    }

    // 9. Remaining non-ASCII symbols & scripts
    tokens += 1.0
    i++
  }

  return Math.max(1, Math.round(tokens))
}

/**
 * Computes the exact UTF-8 byte length of a string (matching `TextEncoder`
 * semantics: surrogate pairs encode to 4 bytes; unpaired surrogates encode
 * to U+FFFD = 3 bytes).
 *
 * Because byte-level BPE tokenizers such as `cl100k_base` and `o200k_base`
 * encode each pre-tokenized piece as UTF-8 bytes and only reduce token count
 * via pair merges starting from the 256 single-byte base tokens, the UTF-8
 * byte length is a provable universal upper bound on the exact BPE token
 * count for every possible input string.
 */
function utf8ByteLength(text: string): number {
  let bytes = 0
  const len = text.length
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i)
    if (code <= 0x7f) {
      bytes += 1
    } else if (code <= 0x7ff) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i++
      } else {
        // Unpaired high surrogate -> U+FFFD (3 UTF-8 bytes)
        bytes += 3
      }
    } else {
      // BMP 0x0800..0xFFFF (including unpaired low surrogate -> U+FFFD)
      bytes += 3
    }
  }
  return bytes
}

export async function tokenCount(text: string): Promise<number> {
  return estimateTokenCount(text)
}

/**
 * Provable upper-bound token count for RAG threshold gating.
 *
 * Returns the exact UTF-8 byte length of `text`, which is mathematically
 * guaranteed to be `>= cl100k_base.encode(text).length` for every input
 * string (including synthetic and adversarial Unicode inputs). Notes whose
 * true BPE token count exceeds `thresholdTokens` can never undercount into
 * full-text mode.
 */
export async function conservativeTokenCount(text: string): Promise<number> {
  return utf8ByteLength(text)
}
