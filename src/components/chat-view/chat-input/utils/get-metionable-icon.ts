import {
  FileIcon,
  FolderClosedIcon,
  FoldersIcon,
  HeadingIcon,
  ImageIcon,
  LayoutDashboardIcon,
  LinkIcon,
} from 'lucide-react'

import { Mentionable } from '../../../../types/mentionable'
import { isCanvasFile } from '../../../../utils/chat/canvas'

export const getMentionableIcon = (mentionable: Mentionable) => {
  switch (mentionable.type) {
    case 'file':
      return isCanvasFile(mentionable.file) ? LayoutDashboardIcon : FileIcon
    case 'folder':
      return FolderClosedIcon
    case 'vault':
      return FoldersIcon
    case 'current-file':
      return isCanvasFile(mentionable.file) ? LayoutDashboardIcon : FileIcon
    case 'block':
      return FileIcon
    case 'heading':
      return HeadingIcon
    case 'url':
      return LinkIcon
    case 'image':
      return ImageIcon
    default:
      return null
  }
}
