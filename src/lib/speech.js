// What to say out loud of a reply. A long one (more than about 25 seconds of speech) is shown in full on a card, and
// only its first sentence or two are said, then that the rest is on the screen.

export const TOO_LONG = 350 // characters
const GIST = 200

/** The opening sentences of `text`, up to about GIST characters (at least one sentence, cut at a word if that's huge). */
export function gist(text) {
  const sentences = text.replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]+["”’)]*\s*|[^.!?]+$/g) || [text]
  let said = ''
  for (const s of sentences) {
    if (said && (said + s).length > GIST) break
    said += s
  }
  said = said.trim()
  if (said.length > GIST + 50) said = said.slice(0, GIST).replace(/\s+\S*$/, '') + '…'
  return said
}

/** { spoken, card }: what to say, and the card to show the whole reply on (null when it's short enough to say). */
export function forSpeaking(text, question = '') {
  if (text.length <= TOO_LONG) return { spoken: text, card: null }
  return {
    spoken: `${gist(text)} The rest is on the screen.`,
    card: { emoji: '📝', ...(question ? { title: question.length > 60 ? question.slice(0, 59) + '…' : question } : {}), text, seconds: 300 },
  }
}

// Words Piper says wrongly, and how to spell them so it says them right. Whole words only, any case. A personality can
// have its own as well (the admin page's voice editor), which win over these.
export const SAY_AS = [
  ['lmao', 'ler mayo'],
]

const WORD = 'A-Za-z0-9_\\u00C0-\\u024F' // what counts as part of a word (Chrome 59 has no \p{L} or lookbehind)
const key = (word) => word.trim().replace(/\s+/g, ' ').toLowerCase()
const pattern = (word) => key(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')

/** The respellings for a personality's own list (`[{ word, say }]`) and the ones above, as one replacer. */
export function respeller(own) {
  const said = new Map()
  for (const entry of [...(Array.isArray(own) ? own : []), ...SAY_AS]) {
    const [word, say] = Array.isArray(entry) ? entry : [entry && entry.word, entry && entry.say]
    if (typeof word !== 'string' || typeof say !== 'string' || !key(word) || said.has(key(word))) continue
    said.set(key(word), say)
  }
  if (!said.size) return (text) => text
  // Longest first, so "ice cream" wins over "ice"; one pass, so a respelling is never respelled again
  const words = [...said.keys()].sort((a, b) => b.length - a.length)
  const re = new RegExp(`(^|[^${WORD}])(${words.map(pattern).join('|')})(?![${WORD}])`, 'gi')
  return (text) => text.replace(re, (_, before, word) => before + said.get(key(word)))
}

/** `text` respelled for the text-to-speech voice (only what's said: the screen still shows the original), with a
 * personality's own respellings (`[{ word, say }]`) if it has any. */
export function sayable(text, own) {
  return respeller(own)(text)
}
