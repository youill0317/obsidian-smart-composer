export const CHAT_PROTOCOL_ACTION = 'smart-composer-chat'

const VALID_CONVERSATION_ID_REGEX = /^[a-zA-Z0-9-]+$/

export function buildChatLink(
  conversationId: string,
  vaultName?: string,
): string {
  const params: string[] = []
  const trimmedVault = vaultName?.trim()
  if (trimmedVault) {
    params.push(`vault=${encodeURIComponent(trimmedVault)}`)
  }
  params.push(`id=${encodeURIComponent(conversationId)}`)
  return `obsidian://${CHAT_PROTOCOL_ACTION}?${params.join('&')}`
}

export function parseChatProtocolId(
  params: Record<string, string | undefined>,
): string | null {
  const rawId = params.id?.trim()
  if (!rawId) return null
  if (!VALID_CONVERSATION_ID_REGEX.test(rawId)) return null
  return rawId
}
