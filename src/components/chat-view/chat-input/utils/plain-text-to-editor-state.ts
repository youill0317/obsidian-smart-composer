import {
  SerializedEditorState,
  SerializedElementNode,
  SerializedLineBreakNode,
  SerializedTextNode,
} from 'lexical'

function createTextNode(text: string): SerializedTextNode {
  return {
    detail: 0,
    format: 0,
    mode: 'normal',
    style: '',
    text,
    type: 'text',
    version: 1,
  }
}

function createLineBreakNode(): SerializedLineBreakNode {
  return {
    type: 'linebreak',
    version: 1,
  }
}

export function plainTextToEditorState(text: string): SerializedEditorState {
  const lines = text.split(/\r?\n/)
  const paragraphChildren: (SerializedTextNode | SerializedLineBreakNode)[] = []

  lines.forEach((line, index) => {
    if (index > 0) {
      paragraphChildren.push(createLineBreakNode())
    }
    if (line) {
      paragraphChildren.push(createTextNode(line))
    }
  })

  return {
    root: {
      children: [
        {
          children: paragraphChildren,
          direction: 'ltr',
          format: '',
          indent: 0,
          type: 'paragraph',
          version: 1,
          textFormat: 0,
          textStyle: '',
        } as SerializedElementNode<
          SerializedTextNode | SerializedLineBreakNode
        >,
      ],
      direction: 'ltr',
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  }
}
