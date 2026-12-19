import { isPublicHttpUrl } from './fetch-utils'

it('only fetches public web links from notes', () => {
  expect(isPublicHttpUrl('https://example.com/page')).toBe(true)
  expect(isPublicHttpUrl('http://2130706433/')).toBe(false)
  expect(isPublicHttpUrl('http://[::1]/')).toBe(false)
  expect(isPublicHttpUrl('http://192.168.1.1/')).toBe(false)
  expect(isPublicHttpUrl('http://169.254.169.254/latest/meta-data/')).toBe(
    false,
  )
  expect(isPublicHttpUrl('file:///etc/passwd')).toBe(false)
})
