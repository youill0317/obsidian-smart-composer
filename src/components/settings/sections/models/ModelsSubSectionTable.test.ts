import { canDeleteCustomModel } from './ModelsSubSectionTable'

describe('canDeleteCustomModel', () => {
  const defaultModels = [{ id: 'default-chat' }, { id: 'default-embed' }]

  it('returns false for default models', () => {
    expect(canDeleteCustomModel('default-chat', defaultModels)).toBe(false)
    expect(canDeleteCustomModel('default-embed', defaultModels)).toBe(false)
  })

  it('returns true for non-default custom models', () => {
    expect(canDeleteCustomModel('my-custom-model', defaultModels)).toBe(true)
  })

  it('returns true when there are no default models', () => {
    expect(canDeleteCustomModel('any-model', [])).toBe(true)
  })
})
