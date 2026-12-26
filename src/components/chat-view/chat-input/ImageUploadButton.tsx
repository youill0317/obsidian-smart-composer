import { ImageIcon } from 'lucide-react'
import { useRef } from 'react'

import { ChatActionButton } from './ChatActionButton'

export function ImageUploadButton({
  onUpload,
}: {
  onUpload: (files: File[]) => void
}) {
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    if (files.length > 0) {
      onUpload(files)
    }
    event.target.value = ''
  }

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handleFileChange}
        style={{ display: 'none' }}
        tabIndex={-1}
        aria-hidden="true"
      />
      <ChatActionButton
        className="smtcmp-chat-user-input-compact-action"
        onClick={() => fileInputRef.current?.click()}
        aria-label="Upload image"
        icon={<ImageIcon size={12} aria-hidden="true" />}
        label="Image"
      />
    </>
  )
}
