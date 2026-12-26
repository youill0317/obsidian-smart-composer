import type { OpenAIClient } from './openaiClient'
import { PerplexityMessageAdapter } from './perplexityMessageAdapter'

describe('PerplexityMessageAdapter citation URL filtering', () => {
  const adapter = new PerplexityMessageAdapter()

  it('drops non-HTTP(S) citations in non-streaming responses', async () => {
    const client = {
      responses: {
        create: jest.fn().mockResolvedValue({
          id: 'resp-1',
          created_at: 123,
          model: 'sonar',
          status: 'completed',
          output: [
            {
              type: 'search_results',
              results: [
                { url: 'https://example.com/valid', title: 'Valid' },
                { url: 'javascript:alert(1)', title: 'Bad JS' },
                { url: 'file:///etc/passwd', title: 'Bad File' },
              ],
            },
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: 'Answer',
                  annotations: [
                    {
                      type: 'url_citation',
                      url: 'http://example.com/also-valid',
                      title: 'Also Valid',
                    },
                    {
                      type: 'url_citation',
                      url: 'obsidian://open?vault=secret',
                      title: 'Bad Obsidian',
                    },
                  ],
                },
              ],
            },
          ],
        }),
      },
    } as unknown as OpenAIClient

    const response = await adapter.generateResponse(client, {
      model: 'sonar',
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
    })

    expect(response.choices[0].message.annotations).toEqual([
      {
        type: 'url_citation',
        url_citation: { url: 'https://example.com/valid', title: 'Valid' },
      },
      {
        type: 'url_citation',
        url_citation: {
          url: 'http://example.com/also-valid',
          title: 'Also Valid',
        },
      },
    ])
  })

  it('drops non-HTTP(S) citations across streaming events', async () => {
    async function* fakeStream() {
      yield {
        type: 'response.created',
        response: { id: 'resp-2', created_at: 456, model: 'sonar', output: [] },
      }
      yield {
        type: 'response.reasoning.search_results',
        results: [
          { url: 'https://example.com/search', title: 'Search' },
          { url: '  JAVASCRIPT:void(0) ', title: 'Bad JS' },
        ],
      }
      yield {
        type: 'response.output_text.annotation.added',
        annotation: {
          type: 'url_citation',
          url: 'file:///tmp/bad',
          title: 'Bad File',
        },
      }
      yield {
        type: 'response.output_text.annotation.added',
        annotation: {
          type: 'url_citation',
          url: 'https://example.com/added',
          title: 'Added',
        },
      }
      yield {
        type: 'response.completed',
        response: {
          id: 'resp-2',
          created_at: 456,
          model: 'sonar',
          status: 'completed',
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: 'Done',
                  annotations: [
                    {
                      type: 'url_citation',
                      url: 'data:text/html,boom',
                      title: 'Bad Data',
                    },
                    {
                      type: 'url_citation',
                      url: 'https://example.com/final',
                      title: 'Final',
                    },
                  ],
                },
              ],
            },
          ],
        },
      }
    }

    const client = {
      responses: {
        create: jest.fn().mockResolvedValue(fakeStream()),
      },
    } as unknown as OpenAIClient

    const stream = await adapter.streamResponse(client, {
      model: 'sonar',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
    })

    const collectedUrls: string[] = []
    for await (const chunk of stream) {
      for (const annotation of chunk.choices[0]?.delta?.annotations ?? []) {
        collectedUrls.push(annotation.url_citation.url)
      }
    }

    expect(collectedUrls).toEqual([
      'https://example.com/search',
      'https://example.com/added',
      'https://example.com/final',
    ])
  })
})
