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

/**
 * Deterministic, linear-time, zero-dependency Unicode token estimator
 * calibrated against cl100k_base across English prose, Markdown, source code,
 * CJK scripts (Han, Hiragana, Katakana, Hangul), numbers, punctuation, and emoji.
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
      tokens += 1.1
      i++
      continue
    }
    if (isHangul(code)) {
      tokens += 1.12
      i++
      continue
    }
    if (isKana(code) || isCjkPunctuationOrFullwidth(code)) {
      tokens += 1.0
      i++
      continue
    }

    // 7. BMP emoji, dingbats, misc symbols, ZWJ, variation selectors
    if (
      (code >= 0x2600 && code <= 0x27bf) ||
      code === 0x200d ||
      code === 0xfe0f
    ) {
      tokens += 2.0
      i++
      continue
    }

    // 8. Other non-ASCII scripts (Latin extended, Cyrillic, Greek, Arabic, etc.)
    tokens += 0.65
    i++
  }

  return Math.max(1, Math.round(tokens))
}

export async function tokenCount(text: string): Promise<number> {
  return estimateTokenCount(text)
}
