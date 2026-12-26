import { getRAGFieldErrors, validateRAGNumericField } from './ragValidation'

describe('validateRAGNumericField', () => {
  describe('chunkSize', () => {
    it('accepts integers between 100 and 10000', () => {
      expect(validateRAGNumericField('chunkSize', '100')).toEqual({
        valid: true,
        value: 100,
      })
      expect(validateRAGNumericField('chunkSize', '1000')).toEqual({
        valid: true,
        value: 1000,
      })
      expect(validateRAGNumericField('chunkSize', '10000')).toEqual({
        valid: true,
        value: 10000,
      })
    })

    it('rejects 0, out-of-range, decimal, and empty values', () => {
      expect(validateRAGNumericField('chunkSize', '0').valid).toBe(false)
      expect(validateRAGNumericField('chunkSize', '99').valid).toBe(false)
      expect(validateRAGNumericField('chunkSize', '10001').valid).toBe(false)
      expect(validateRAGNumericField('chunkSize', '500.5').valid).toBe(false)
      expect(validateRAGNumericField('chunkSize', '').valid).toBe(false)
      expect(validateRAGNumericField('chunkSize', '100abc').valid).toBe(false)
    })
  })

  describe('thresholdTokens', () => {
    it('accepts integers between 0 and 1000000', () => {
      expect(validateRAGNumericField('thresholdTokens', '0')).toEqual({
        valid: true,
        value: 0,
      })
      expect(validateRAGNumericField('thresholdTokens', '8192')).toEqual({
        valid: true,
        value: 8192,
      })
      expect(validateRAGNumericField('thresholdTokens', '1000000')).toEqual({
        valid: true,
        value: 1000000,
      })
    })

    it('rejects negative, out-of-range, decimal, and empty values', () => {
      expect(validateRAGNumericField('thresholdTokens', '-1').valid).toBe(false)
      expect(validateRAGNumericField('thresholdTokens', '1000001').valid).toBe(
        false,
      )
      expect(validateRAGNumericField('thresholdTokens', '10.5').valid).toBe(
        false,
      )
      expect(validateRAGNumericField('thresholdTokens', '').valid).toBe(false)
    })
  })

  describe('minSimilarity', () => {
    it('accepts decimals between 0.0 and 1.0', () => {
      expect(validateRAGNumericField('minSimilarity', '0')).toEqual({
        valid: true,
        value: 0,
      })
      expect(validateRAGNumericField('minSimilarity', '0.0')).toEqual({
        valid: true,
        value: 0,
      })
      expect(validateRAGNumericField('minSimilarity', '0.75')).toEqual({
        valid: true,
        value: 0.75,
      })
      expect(validateRAGNumericField('minSimilarity', '.5')).toEqual({
        valid: true,
        value: 0.5,
      })
      expect(validateRAGNumericField('minSimilarity', '1.0')).toEqual({
        valid: true,
        value: 1,
      })
    })

    it('rejects out-of-range, trailing decimal, negative, and empty values', () => {
      expect(validateRAGNumericField('minSimilarity', '1.5').valid).toBe(false)
      expect(validateRAGNumericField('minSimilarity', '-0.1').valid).toBe(false)
      expect(validateRAGNumericField('minSimilarity', '0.').valid).toBe(false)
      expect(validateRAGNumericField('minSimilarity', '.').valid).toBe(false)
      expect(validateRAGNumericField('minSimilarity', '').valid).toBe(false)
    })
  })

  describe('limit', () => {
    it('accepts integers between 1 and 100', () => {
      expect(validateRAGNumericField('limit', '1')).toEqual({
        valid: true,
        value: 1,
      })
      expect(validateRAGNumericField('limit', '10')).toEqual({
        valid: true,
        value: 10,
      })
      expect(validateRAGNumericField('limit', '100')).toEqual({
        valid: true,
        value: 100,
      })
    })

    it('rejects 0, negative, out-of-range, decimal, and empty values', () => {
      expect(validateRAGNumericField('limit', '0').valid).toBe(false)
      expect(validateRAGNumericField('limit', '-3').valid).toBe(false)
      expect(validateRAGNumericField('limit', '101').valid).toBe(false)
      expect(validateRAGNumericField('limit', '5.5').valid).toBe(false)
      expect(validateRAGNumericField('limit', '').valid).toBe(false)
    })
  })
})

describe('getRAGFieldErrors', () => {
  it('returns an empty object when all field values are valid', () => {
    expect(
      getRAGFieldErrors({
        chunkSize: '1000',
        thresholdTokens: '8192',
        minSimilarity: '0',
        limit: '10',
      }),
    ).toEqual({})
  })

  it('surfaces inline feedback for previously saved out-of-range values', () => {
    const errors = getRAGFieldErrors({
      chunkSize: '50',
      thresholdTokens: '8192',
      minSimilarity: '-0.5',
      limit: '200',
    })

    expect(errors.chunkSize).toContain('100')
    expect(errors.thresholdTokens).toBeUndefined()
    expect(errors.minSimilarity).toContain('0.0')
    expect(errors.limit).toContain('100')
  })
})
