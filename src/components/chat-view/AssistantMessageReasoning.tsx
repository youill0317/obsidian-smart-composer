import { ReactNode, memo, useEffect, useRef, useState } from 'react'

import { Disclosure } from '../common/Disclosure'
import DotLoader from '../common/DotLoader'

import { ObsidianMarkdown } from './ObsidianMarkdown'

const AssistantMessageReasoning = memo(function AssistantMessageReasoning({
  reasoning,
  stats,
}: {
  reasoning: string
  // Shown next to the label while the response is generated
  stats?: ReactNode
}) {
  const [showLoader, setShowLoader] = useState(false)
  const previousReasoning = useRef(reasoning)

  useEffect(() => {
    if (
      previousReasoning.current !== reasoning &&
      previousReasoning.current !== ''
    ) {
      setShowLoader(true)
      const timer = setTimeout(() => {
        setShowLoader(false)
      }, 1000)
      return () => clearTimeout(timer)
    }
    previousReasoning.current = reasoning
  }, [reasoning])

  return (
    <Disclosure
      className="smtcmp-assistant-message-metadata"
      triggerClassName="smtcmp-assistant-message-metadata-toggle"
      panelClassName="smtcmp-assistant-message-metadata-content"
      chevron="trailing"
      chevronClassName="smtcmp-assistant-message-metadata-toggle-icon"
      trigger={
        <span>
          Reasoning {showLoader && <DotLoader />}
          {stats}
        </span>
      }
    >
      <ObsidianMarkdown content={reasoning} scale="xs" />
    </Disclosure>
  )
})

export default AssistantMessageReasoning
