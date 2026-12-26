import { computeClampedMenuLeft } from './LexicalMenu'

describe('computeClampedMenuLeft', () => {
  it('keeps the anchor left position when the menu fits inside root and viewport', () => {
    expect(
      computeClampedMenuLeft({
        left: 100,
        menuWidth: 360,
        rootRight: 1200,
        viewportWidth: 1440,
        pageXOffset: 0,
      }),
    ).toBe(100)
  })

  it('shifts left when overflowing the editor right edge while staying inside the viewport', () => {
    expect(
      computeClampedMenuLeft({
        left: 1000,
        menuWidth: 360,
        rootRight: 1200,
        viewportWidth: 1440,
        pageXOffset: 20,
      }),
    ).toBe(860)
  })

  it('clamps to at least 8px margin when shifting left on a narrow 300px sidebar', () => {
    expect(
      computeClampedMenuLeft({
        left: 180,
        menuWidth: 276,
        rootRight: 280,
        viewportWidth: 300,
        pageXOffset: 0,
      }),
    ).toBe(8)
  })

  it('never returns a negative left coordinate even if the menu is wider than the pane', () => {
    expect(
      computeClampedMenuLeft({
        left: 120,
        menuWidth: 276,
        rootRight: 200,
        viewportWidth: 300,
        pageXOffset: 10,
      }),
    ).toBe(18)
  })
})
