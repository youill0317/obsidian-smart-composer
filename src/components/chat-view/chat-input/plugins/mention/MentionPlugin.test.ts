import { checkForAtSignMentions } from './MentionPlugin'

describe('checkForAtSignMentions', () => {
  it('matches empty @ trigger and standard file/folder queries', () => {
    expect(checkForAtSignMentions('@', 0)).toEqual({
      leadOffset: 0,
      matchingString: '',
      replaceableString: '@',
    })
    expect(checkForAtSignMentions('See @paper.pdf', 0)).toEqual({
      leadOffset: 4,
      matchingString: 'paper.pdf',
      replaceableString: '@paper.pdf',
    })
    expect(checkForAtSignMentions('Check @Papers/research.pdf', 0)).toEqual({
      leadOffset: 6,
      matchingString: 'Papers/research.pdf',
      replaceableString: '@Papers/research.pdf',
    })
  })

  it('matches tag queries with # and nested subtags with /', () => {
    expect(checkForAtSignMentions('@#', 0)).toEqual({
      leadOffset: 0,
      matchingString: '#',
      replaceableString: '@#',
    })
    expect(checkForAtSignMentions('@#project', 0)).toEqual({
      leadOffset: 0,
      matchingString: '#project',
      replaceableString: '@#project',
    })
    expect(checkForAtSignMentions('Summarize @#project/alpha', 0)).toEqual({
      leadOffset: 10,
      matchingString: '#project/alpha',
      replaceableString: '@#project/alpha',
    })
    expect(checkForAtSignMentions('Notes @#project/', 0)).toEqual({
      leadOffset: 6,
      matchingString: '#project/',
      replaceableString: '@#project/',
    })
  })
})
