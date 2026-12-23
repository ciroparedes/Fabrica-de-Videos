'use strict';

// For generators that draw their own captions into a precalculated picture.
// Keep the same partition and absolute clock as media.caption_groups.
function captionGroups(words, groups, pauses = []) {
  if (!Array.isArray(groups)) throw new TypeError('captionGroups debe ser una lista');
  const indices = new Map(words.map((word, i) => [word.id, i]));
  const boundaries = [...new Set(pauses.map(p => p.afterWord))].sort((a, b) => a - b);
  let cursor = 0;
  const result = groups.flatMap(group => {
    if (!group || Object.keys(group).length !== 2 ||
        typeof group.firstWordId !== 'string' || typeof group.lastWordId !== 'string') {
      throw new TypeError('Cada grupo de captionGroups requiere solo firstWordId y lastWordId');
    }
    const first = indices.get(group.firstWordId);
    const last = indices.get(group.lastWordId);
    if (first !== cursor || last === undefined || last < cursor) {
      throw new RangeError('captionGroups debe seguir las palabras en orden, sin saltos ni solapamientos');
    }
    const stops = boundaries.filter(n => first < n && n <= last);
    return [...stops, last + 1].map(stop => {
      const parts = words.slice(cursor, stop);
      cursor = stop;
      return {
        firstWordId: parts[0].id, lastWordId: parts.at(-1).id,
        words: parts, text: parts.map(w => w.text).join(' '),
        startMs: parts[0].startMs, endMs: parts.at(-1).endMs,
      };
    });
  });
  if (cursor !== words.length) throw new RangeError('captionGroups debe cubrir todas las palabras del reloj');
  return result;
}

module.exports = {captionGroups};
