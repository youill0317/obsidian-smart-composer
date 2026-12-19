import { RequestUrlParam } from 'obsidian'
import { v4 as uuidv4 } from 'uuid'

import { MultipartField, buildMultipartBody } from '../../utils/request-url'

import { AudioPayload } from './transcriptionTypes'

export function multipartRequest(
  fields: MultipartField[],
  fileFieldName: string,
  audio: AudioPayload,
): Pick<RequestUrlParam, 'contentType' | 'body'> {
  const boundary = `----smtcmp-${uuidv4()}`
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: buildMultipartBody(boundary, fields, {
      name: fileFieldName,
      fileName: audio.fileName,
      contentType: audio.mimeType,
      data: audio.data,
    }),
  }
}
