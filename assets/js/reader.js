/* Reader Experience pure logic: TOC heading extraction, in-notebook
   search matching, and the boot run-queue. No DOM/browser imports, so
   this module is unit-testable under Node as-is. */

/** Strip inline Markdown formatting from a heading's display text. */
export function cleanHeadingText(raw){
  return String(raw || "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")        // images -> alt
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")          // links -> text
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")         // ref links
    .replace(/<[^>]+>/g, "")                           // inline HTML
    .replace(/(\*\*|__)(.*?)\1/g, "$2")               // bold
    .replace(/(\*|_)(.*?)\1/g, "$2")                  // italic
    .replace(/~~(.*?)~~/g, "$1")                      // strikethrough
    .replace(/`+([^`]*)`+/g, "$1")                    // inline code
    .replace(/\s+#+\s*$/, "")                          // closing ATX #'s
    .trim();
}

/**
 * Extract # / ## / ### headings from Markdown cells, in notebook order.
 * Headings inside fenced code blocks (``` or ~~~) are ignored.
 * Returns [{level, text, cell}] where cell is the cell object itself.
 */
export function extractHeadings(cells){
  const out = [];
  for (const cell of cells || []) {
    if (!cell || cell.type !== "markdown") continue;
    let fence = null;  // "`" or "~" while inside a fenced block
    for (const line of String(cell.source || "").split("\n")) {
      const fenceMatch = line.match(/^\s*(```+|~~~+)/);
      if (fenceMatch) {
        const mark = fenceMatch[1][0];
        if (fence === null) fence = mark;
        else if (fence === mark) fence = null;
        continue;
      }
      if (fence !== null) continue;
      const m = line.match(/^\s{0,3}(#{1,3})\s+(.+?)\s*$/);
      if (!m) continue;
      const text = cleanHeadingText(m[2]);
      if (text) out.push({level: m[1].length, text, cell});
    }
  }
  return out;
}

/** Text of a cell that search looks at: source + textual outputs. */
export function cellSearchText(cell){
  const parts = [String((cell && cell.source) || "")];
  for (const o of (cell && cell.outputs) || []) {
    if (o && (o.kind === "stdout" || o.kind === "result"
              || o.kind === "error"))
      parts.push(String(o.text || ""));
  }
  return parts.join("\n");
}

/**
 * Every case-insensitive occurrence of query, in notebook order.
 * Returns [{cell, at}] — one entry per match, so the counter and
 * prev/next navigation step match by match, even within one cell.
 */
export function findMatches(cells, query){
  const q = String(query || "").trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const cell of cells || []) {
    const hay = cellSearchText(cell).toLowerCase();
    let from = 0;
    for (;;) {
      const at = hay.indexOf(q, from);
      if (at < 0) break;
      out.push({cell, at});
      from = at + Math.max(1, q.length);
    }
  }
  return out;
}

/**
 * Queue of runs requested before the Python kernel is ready.
 * enqueue(item, key) dedupes by key; items execute sequentially once
 * isReady() is true, after awaiting bootPromise(). If the kernel
 * failed to boot, the queue is dropped and onFailed fires once —
 * nothing stays pending forever.
 */
export function makeBootQueue({isReady, bootPromise, execute,
                               onQueued, onFailed}){
  const queue = [];
  let processing = false;
  async function process(){
    if (processing) return;
    processing = true;
    try {
      while (queue.length) {
        if (!isReady()) {
          try { await bootPromise(); } catch(e) { /* checked below */ }
          if (!isReady()) {
            queue.length = 0;
            if (onFailed) onFailed();
            break;
          }
        }
        const {item} = queue.shift();
        await execute(item);
      }
    } finally {
      processing = false;
    }
  }
  return {
    enqueue(item, key){
      if (queue.some(q => q.key === key)) return false;
      queue.push({item, key});
      if (onQueued) onQueued();
      process();
      return true;
    },
    get size(){ return queue.length; },
  };
}
