import { IndexProgress } from '../../chat-view/QueryProgress'

export function getIndexProgressPercent(progress?: IndexProgress): number {
  if (!progress || progress.totalChunks <= 0) {
    return 0
  }
  return Math.min(
    100,
    Math.round((progress.completedChunks / progress.totalChunks) * 100),
  )
}
