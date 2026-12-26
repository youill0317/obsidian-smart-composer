import { TFile, TFolder } from 'obsidian'

export type MentionableFile = {
  type: 'file'
  file: TFile
}
export type MentionableFolder = {
  type: 'folder'
  folder: TFolder
}
export type MentionableVault = {
  type: 'vault'
}
export type MentionableCurrentFile = {
  type: 'current-file'
  file: TFile | null
}
export type MentionableBlockData = {
  content: string
  file: TFile
  startLine: number
  endLine: number
}
export type MentionableBlock = MentionableBlockData & {
  type: 'block'
}
export type MentionableHeading = {
  type: 'heading'
  file: TFile
  heading: string
  level: number
  startLine?: number
}
export type MentionableUrl = {
  type: 'url'
  url: string
}
export type MentionableImage = {
  type: 'image'
  name: string
  mimeType: string
  data: string // base64
}
export type Mentionable =
  | MentionableFile
  | MentionableFolder
  | MentionableVault
  | MentionableCurrentFile
  | MentionableBlock
  | MentionableHeading
  | MentionableUrl
  | MentionableImage
type SerializedMentionableFile = {
  type: 'file'
  file: string
}
type SerializedMentionableFolder = {
  type: 'folder'
  folder: string
}
type SerializedMentionableVault = MentionableVault
type SerializedMentionableCurrentFile = {
  type: 'current-file'
  file: string | null
}
type SerializedMentionableBlock = {
  type: 'block'
  content: string
  file: string
  startLine: number
  endLine: number
}
type SerializedMentionableHeading = {
  type: 'heading'
  file: string
  heading: string
  level: number
  startLine?: number
}
type SerializedMentionableUrl = MentionableUrl
type SerializedMentionableImage = MentionableImage
export type SerializedMentionable =
  | SerializedMentionableFile
  | SerializedMentionableFolder
  | SerializedMentionableVault
  | SerializedMentionableCurrentFile
  | SerializedMentionableBlock
  | SerializedMentionableHeading
  | SerializedMentionableUrl
  | SerializedMentionableImage
