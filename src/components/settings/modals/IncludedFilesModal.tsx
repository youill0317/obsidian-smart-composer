import { App, TFile } from 'obsidian'

import { ReactModal } from '../../common/ReactModal'

import { PatternMatchedFileList } from './PatternMatchedFileList'

type IncludedFilesModalComponentProps = {
  files: TFile[]
  patterns: string[]
}

export function getIncludedFilesModalTitle(
  fileCount: number,
  patterns: string[],
): string {
  if (patterns.length === 0) {
    return 'All Files Included'
  }
  return `${fileCount} ${fileCount === 1 ? 'File' : 'Files'} Included`
}

export class IncludedFilesModal extends ReactModal<IncludedFilesModalComponentProps> {
  constructor(app: App, files: TFile[], patterns: string[]) {
    super({
      app: app,
      Component: IncludedFilesModalComponent,
      props: { files, patterns },
      options: {
        title: getIncludedFilesModalTitle(files.length, patterns),
      },
    })
  }
}

export function IncludedFilesModalComponent({
  files,
  patterns,
}: IncludedFilesModalComponentProps) {
  return patterns.length === 0 ? (
    <div>
      No inclusion patterns specified - all files will be included (except those
      matching exclusion patterns)
    </div>
  ) : files.length === 0 ? (
    <div>No files match the inclusion patterns</div>
  ) : (
    <PatternMatchedFileList files={files} />
  )
}
