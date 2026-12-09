const MAX_CHARS = 1400;
const OVERLAP_CHARS = 200;

/**
 * Split page text into overlapping chunks on paragraph boundaries,
 * so numbered steps usually stay together.
 */
export function chunkText(text) {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks = [];
  let current = '';

  for (const para of paragraphs) {
    if (para.length > MAX_CHARS) {
      if (current) { chunks.push(current); current = ''; }
      for (let i = 0; i < para.length; i += MAX_CHARS - OVERLAP_CHARS) {
        chunks.push(para.slice(i, i + MAX_CHARS));
      }
      continue;
    }
    if ((current + '\n\n' + para).length > MAX_CHARS && current) {
      chunks.push(current);
      const tail = current.slice(-OVERLAP_CHARS);
      current = `${tail}\n\n${para}`;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}
