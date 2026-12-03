import { describe, expect, test } from 'bun:test'
import { forSpeaking, gist, SAY_AS, sayable, TOO_LONG } from '../../src/lib/speech.js'

const long = 'Volcanoes form where magma reaches the surface. Most sit where tectonic plates meet. ' +
  'Some, like Hawaii, sit over hot spots in the middle of a plate. ' + 'The magma builds up in a chamber until the pressure is too much. '.repeat(5)

describe('what is said of a reply', () => {
  test('a short reply is said whole, with no card', () => {
    expect(forSpeaking('Ribbit! It is sunny.', 'Weather?')).toEqual({ spoken: 'Ribbit! It is sunny.', card: null })
    expect(forSpeaking('x'.repeat(TOO_LONG)).card).toBeNull()
  })

  test('a long one: the first sentences said, and all of it on a card titled with the question', () => {
    const { spoken, card } = forSpeaking(long, 'How do volcanoes work?')
    expect(spoken).toBe('Volcanoes form where magma reaches the surface. Most sit where tectonic plates meet. ' +
      'Some, like Hawaii, sit over hot spots in the middle of a plate. The rest is on the screen.')
    expect(card).toEqual({ emoji: '📝', title: 'How do volcanoes work?', text: long, seconds: 300 })
    expect(forSpeaking(long, 'q'.repeat(80)).card.title).toBe('q'.repeat(59) + '…')
    expect(forSpeaking(long).card.title).toBeUndefined()
  })

  test('at least one sentence, cut at a word if it goes on and on', () => {
    expect(gist('A very long first sentence that goes on. Then more.')).toBe('A very long first sentence that goes on. Then more.')
    const rambling = 'and then '.repeat(60).trim()
    const said = gist(rambling)
    expect(said.length).toBeLessThanOrEqual(201)
    expect(said).toEndWith('then…')
  })
})

describe('sayable', () => {
  test('says lmao as "ler mayo", in any case, whole words only', () => {
    expect(sayable('that was so funny lmao')).toBe('that was so funny ler mayo')
    expect(sayable('LMAO!')).toBe('ler mayo!')
    expect(sayable('lmaooo')).toBe('lmaooo')
  })
  test('leaves everything else alone', () => {
    expect(sayable('Hello there.')).toBe('Hello there.')
  })
})

describe("a personality's own pronunciations", () => {
  const own = [
    { word: 'Nimbus', say: 'Nim-buss' },
    { word: 'frog hub', say: 'frog hubb' },
    { word: 'C++', say: 'see plus plus' },
    { word: 'café', say: 'caff' },
  ]

  test('whole words in any case, multi-word phrases and words with symbols', () => {
    expect(sayable('NIMBUS likes nimbus clouds, not nimbuses.', own)).toBe('Nim-buss likes Nim-buss clouds, not nimbuses.')
    expect(sayable('Welcome to Frog   Hub!', own)).toBe('Welcome to frog hubb!')
    expect(sayable('I write C++ and C.', own)).toBe('I write see plus plus and C.')
    expect(sayable('A café, not a cafés.', own)).toBe('A caff, not a cafés.')
  })

  test('the usual ones still apply, and a personality can say them its own way', () => {
    expect(sayable('lmao Nimbus', own)).toBe('ler mayo Nim-buss')
    expect(sayable('lmao', [{ word: 'LMAO', say: 'laughing' }])).toBe('laughing')
    expect(SAY_AS.length).toBeGreaterThan(0)
  })

  test('one pass: a respelling is never respelled again, and the longest phrase wins', () => {
    expect(sayable('lol', [{ word: 'lol', say: 'lmao' }])).toBe('lmao')
    expect(sayable('ice cream and ice', [{ word: 'ice', say: 'eyes' }, { word: 'ice cream', say: 'eyes kreem' }])).toBe('eyes kreem and eyes')
  })

  test('replacements are text, not patterns; broken entries are ignored', () => {
    expect(sayable('cost', [{ word: 'cost', say: '$1 $& pounds' }])).toBe('$1 $& pounds')
    expect(sayable('a.b axb', [{ word: 'a.b', say: 'dot' }])).toBe('dot axb')
    expect(sayable('hello', [null, { word: '' }, { word: 'hello' }, 'x', { word: '  ', say: 'y' }])).toBe('hello')
    expect(sayable('hello', 'not a list')).toBe('hello')
  })
})
