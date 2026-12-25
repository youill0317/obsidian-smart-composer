import { CliExecution } from '../../types/cli.types'

const BATCH_FILE_PATTERN = /\.(cmd|bat)$/i
export const UNSAFE_DIRECT_BATCH_ARG_PATTERN = /["&|<>%^!()]/

export function isBatchCommand(command: string): boolean {
  return BATCH_FILE_PATTERN.test(command)
}

export function validateBatchArgs(
  command: string,
  args: string[],
  batchArgumentMode: CliExecution['batchArgumentMode'],
): void {
  if (!isBatchCommand(command)) return
  if (args.some((arg) => /[\r\n]/.test(arg))) {
    throw new Error(
      'Batch arguments cannot contain line breaks. Use stdin if the CLI supports it.',
    )
  }
  if (
    batchArgumentMode === 'direct' &&
    args.some((arg) => UNSAFE_DIRECT_BATCH_ARG_PATTERN.test(arg))
  ) {
    throw new Error(
      'Direct batch arguments cannot contain quotes or shell metacharacters. Pass structured text via stdin or use an .exe/.com executable.',
    )
  }
}
