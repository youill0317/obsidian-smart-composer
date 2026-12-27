import {
  CHAT_PROTOCOL_ACTION,
  buildChatLink,
  parseChatProtocolId,
} from './chat-link'

describe('chat-link utilities', () => {
  describe('buildChatLink', () => {
    it('builds an obsidian:// URI with encoded vault name and conversation id', () => {
      expect(
        buildChatLink(
          '123e4567-e89b-12d3-a456-426614174000',
          'My Research Vault',
        ),
      ).toBe(
        `obsidian://${CHAT_PROTOCOL_ACTION}?vault=My%20Research%20Vault&id=123e4567-e89b-12d3-a456-426614174000`,
      )
    })

    it('omits vault parameter when vault name is missing or blank', () => {
      expect(buildChatLink('conv-1')).toBe(
        `obsidian://${CHAT_PROTOCOL_ACTION}?id=conv-1`,
      )
      expect(buildChatLink('conv-1', '   ')).toBe(
        `obsidian://${CHAT_PROTOCOL_ACTION}?id=conv-1`,
      )
    })
  })

  describe('parseChatProtocolId', () => {
    it('accepts valid conversation IDs and trims whitespace', () => {
      expect(
        parseChatProtocolId({
          id: '  123e4567-e89b-12d3-a456-426614174000  ',
        }),
      ).toBe('123e4567-e89b-12d3-a456-426614174000')
    })

    it('rejects missing, empty, or unsafe IDs', () => {
      expect(parseChatProtocolId({})).toBeNull()
      expect(parseChatProtocolId({ id: '   ' })).toBeNull()
      expect(parseChatProtocolId({ id: '../secret' })).toBeNull()
      expect(parseChatProtocolId({ id: 'a/b' })).toBeNull()
      expect(parseChatProtocolId({ id: 'a\\b' })).toBeNull()
      expect(parseChatProtocolId({ id: 'id with spaces' })).toBeNull()
    })
  })
})
