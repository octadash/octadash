import { describe, expect, it } from 'vitest'
import { postmortemMarkdown } from './postmortem-markdown'

describe('postmortemMarkdown', () => {
  it('writes the parts in order and leaves out the empty ones', () => {
    const md = postmortemMarkdown({
      title: 'Checkout is down',
      status: 'In review',
      facts: ['Started: 10:02', 'Lasted: 20 min'],
      sections: [
        { heading: 'Summary', body: 'It failed.\n\n\n## Not a heading' },
        { heading: 'Impact', body: '   ' },
      ],
      actions: {
        heading: 'Actions',
        items: [
          { text: 'Alert on the pool', done: true },
          { text: 'Load test', done: false },
        ],
      },
      timeline: { heading: 'Timeline', lines: ['10:02 First failure'] },
    })
    expect(md).toBe(
      [
        '# Checkout is down',
        '',
        '_In review_',
        '',
        '- Started: 10:02',
        '- Lasted: 20 min',
        '',
        '## Summary',
        '',
        'It failed.',
        '',
        'Not a heading',
        '',
        '## Actions',
        '',
        '- [x] Alert on the pool',
        '- [ ] Load test',
        '',
        '## Timeline',
        '',
        '- 10:02 First failure',
        '',
      ].join('\n'),
    )
  })
})
