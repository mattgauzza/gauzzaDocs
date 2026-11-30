export type CommentImageType = 'image/png' | 'image/jpeg' | 'image/webp'

export interface CommentImage {
  id: string
  type: CommentImageType
  size: number
}

export interface CommentImageInput {
  type: CommentImageType
  bytes: Uint8Array
}

export const MAX_COMMENT_IMAGES = 8
export const MAX_COMMENT_IMAGE_SIZE = 8 * 1024 * 1024
export const MAX_COMMENT_IMAGES_SIZE = 24 * 1024 * 1024

export function isCommentImageType(type: string): type is CommentImageType {
  return type === 'image/png' || type === 'image/jpeg' || type === 'image/webp'
}
