import { ReactNode, createContext, useContext } from 'react'

import { ChatView } from '../ChatView'

const ChatViewContext = createContext<ChatView | undefined>(undefined)

export const ChatViewProvider = ({
  children,
  chatView,
}: {
  children: ReactNode
  chatView: ChatView
}) => {
  return (
    <ChatViewContext.Provider value={chatView}>
      {children}
    </ChatViewContext.Provider>
  )
}

export const useOptionalChatView = () => {
  return useContext(ChatViewContext)
}

export const useChatView = () => {
  const chatView = useContext(ChatViewContext)
  if (!chatView) {
    throw new Error('useChatView must be used within a ChatViewProvider')
  }
  return chatView
}
