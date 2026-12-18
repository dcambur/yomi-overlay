// NDJSON off a child's stdout. Chunks split anywhere, so the trailing partial
// line is carried forward.

const { StringDecoder } = require('string_decoder');

/** A `data` handler calling `onObject` per complete JSON line; bad lines are skipped. */
function lineSplitter(onObject) {
  // Decoded as a stream: a chunk boundary can fall inside a multi-byte character.
  const utf8 = new StringDecoder('utf8');
  let buf = '';
  return (chunk) => {
    buf += utf8.write(chunk);
    const parts = buf.split('\n');
    buf = parts.pop();          // the trailing partial line, carried forward
    for (const line of parts) {
      if (!line.trim()) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      onObject(obj);
    }
  };
}

module.exports = { lineSplitter };
