import { createContext, useContext } from 'react'

export const ChatBusyContext = createContext<boolean>(false)

export function useChatBusy(): boolean {
  return useContext(ChatBusyContext)
}
