import { App, TFile } from 'obsidian'

import { ReactModal } from '../../common/ReactModal'

import { PatternMatchedFileList } from './PatternMatchedFileList'

type ExcludedFilesModalComponentProps = {
  files: TFile[]
}

export function getExcludedFilesModalTitle(fileCount: number): string {
  return `${fileCount} ${fileCount === 1 ? 'File' : 'Files'} Excluded`
}

export class ExcludedFilesModal extends ReactModal<ExcludedFilesModalComponentProps> {
  constructor(app: App, files: TFile[]) {
    super({
      app: app,
      Component: ExcludedFilesModalComponent,
      props: { files },
      options: {
        title: getExcludedFilesModalTitle(files.length),
      },
    })
  }
}

export function ExcludedFilesModalComponent({
  files,
}: ExcludedFilesModalComponentProps) {
  return files.length === 0 ? (
    <div>No files match the exclusion patterns</div>
  ) : (
    <PatternMatchedFileList files={files} />
  )
}
