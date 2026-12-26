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
 *
 * When `conservative` is true, returns an upper-bound estimate intended for
 * budget/threshold gating so notes near or above the limit switch to retrieval
 * rather than risking full-text overflow.
 */
function estimateTokenCount(text: string, conservative = false): number {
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
        tokens += conservative ? 3.2 : 2.75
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

      tokens += conservative
        ? Math.ceil(nlRun / 2) * 0.8 +
          (indent > 4 ? Math.ceil((indent - 4) / 6) : 0)
        : Math.ceil(nlRun / 2) * 0.65 +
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
          tokens += conservative ? 0.35 : 0.25
        }
      } else {
        tokens += Math.ceil(run / (conservative ? 4 : 6))
      }
      i += run
      continue
    }

    if (code === 0x09) {
      let run = 1
      while (i + run < len && text.charCodeAt(i + run) === 0x09) {
        run++
      }
      tokens += Math.ceil(run / (conservative ? 1.5 : 2))
      i += run
      continue
    }

    // 3. ASCII words (including contractions like don't and camelCase identifiers)
    if (isAsciiLetter(code)) {
      const prevDigit = i > 0 && isAsciiDigit(text.charCodeAt(i - 1))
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

      if (conservative) {
        const nextDigit =
          i + run < len && isAsciiDigit(text.charCodeAt(i + run))
        if (transitions >= 2 || prevDigit || nextDigit) {
          tokens += Math.max(1.15, (transitions + 1) * 1.25, run / 1.55)
        } else if (transitions > 0) {
          tokens += Math.max(1.15, (transitions + 1) * 1.15, run / 3.0)
        } else if (run <= 5) {
          tokens += 1.15
        } else {
          tokens += 1.15 + (run - 5) / 2.05
        }
      } else if (transitions > 0) {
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
      tokens += conservative ? Math.ceil(run / 2.5) : Math.ceil(run / 3)
      i += run
      continue
    }

    // 5. ASCII punctuation & symbols (group identical repeated runs like ---, ===, ```)
    if (code >= 0x21 && code <= 0x7e) {
      let run = 1
      while (i + run < len && text.charCodeAt(i + run) === code) {
        run++
      }
      tokens += conservative
        ? run === 1
          ? 0.9
          : Math.ceil(run / 2.5)
        : run === 1
          ? 0.72
          : Math.ceil(run / 3)
      i += run
      continue
    }

    // 6. CJK scripts
    if (isHan(code)) {
      tokens += conservative ? 1.5 : 1.18
      i++
      continue
    }
    if (isHangul(code)) {
      tokens += conservative ? 1.45 : 1.15
      i++
      continue
    }
    if (isKana(code) || isCjkPunctuationOrFullwidth(code)) {
      tokens += conservative ? 1.28 : 1.0
      i++
      continue
    }

    // 7. Other major Unicode scripts
    if (isCyrillic(code)) {
      tokens += conservative ? 0.62 : 0.45
      i++
      continue
    }
    if (isGreek(code)) {
      tokens += conservative ? 1.3 : 1.05
      i++
      continue
    }
    if (isHebrew(code)) {
      tokens += conservative ? 1.45 : 1.15
      i++
      continue
    }
    if (isArabic(code)) {
      tokens += conservative ? 1.0 : 0.78
      i++
      continue
    }
    if (isIndic(code)) {
      tokens += conservative ? 1.45 : 1.15
      i++
      continue
    }
    if (isSoutheastAsian(code)) {
      tokens += conservative ? 1.25 : 0.98
      i++
      continue
    }
    if (isLatinExtended(code)) {
      tokens += conservative ? 1.4 : 0.85
      i++
      continue
    }

    // 8. BMP emoji, dingbats, misc symbols, ZWJ, variation selectors
    if (
      (code >= 0x2600 && code <= 0x27bf) ||
      code === 0x200d ||
      code === 0xfe0f
    ) {
      tokens += conservative ? 2.5 : 2.0
      i++
      continue
    }

    // 9. Remaining non-ASCII symbols & scripts
    tokens += conservative ? 1.5 : 1.0
    i++
  }

  return Math.max(1, conservative ? Math.ceil(tokens) : Math.round(tokens))
}

export async function tokenCount(text: string): Promise<number> {
  return estimateTokenCount(text, false)
}

/**
 * Conservative upper-bound token estimate for RAG threshold gating.
 * Errs on the side of switching to retrieval near the boundary so notes whose
 * true BPE token count exceeds `thresholdTokens` are not sent in full.
 */
export async function conservativeTokenCount(text: string): Promise<number> {
  return estimateTokenCount(text, true)
}
