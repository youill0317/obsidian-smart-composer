import { memo } from 'react'

import { Annotation } from '../../types/llm/response'
import { Disclosure } from '../common/Disclosure'

const AssistantMessageAnnotations = memo(function AssistantMessageAnnotations({
  annotations,
}: {
  annotations: Annotation[]
}) {
  return (
    <Disclosure
      defaultOpen
      className="smtcmp-assistant-message-metadata"
      triggerClassName="smtcmp-assistant-message-metadata-toggle"
      panelClassName="smtcmp-assistant-message-metadata-content"
      chevron="trailing"
      chevronClassName="smtcmp-assistant-message-metadata-toggle-icon"
      trigger={<span>View Sources ({annotations.length})</span>}
    >
      <div className="smtcmp-assistant-message-metadata-annotations">
        {annotations.map((annotation, index) => {
          return (
            <div key={annotation.url_citation.url}>
              <span
                style={{
                  wordBreak: 'break-all',
                }}
              >
                [{index + 1}]{' '}
                <a
                  href={annotation.url_citation.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {annotation.url_citation.title ?? annotation.url_citation.url}
                </a>
              </span>
            </div>
          )
        })}
      </div>
    </Disclosure>
  )
})

export default AssistantMessageAnnotations
