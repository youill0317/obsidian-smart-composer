/**
 * Mistral OCR REST API shapes (snake_case, as returned on the wire).
 * Only the fields this plugin uses are typed.
 */
export type MistralOcrImage = {
  id: string
  image_base64?: string | null
}

export type MistralOcrPage = {
  index: number
  markdown: string
  images?: MistralOcrImage[] | null
}

export type MistralOcrResponse = {
  pages: MistralOcrPage[]
}
