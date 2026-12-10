/**
 * Text lines of a PDF, top to bottom, server-side only. The file stays in
 * memory: it is never written to disk.
 *
 * pdfjs-dist is pinned to 5.6.205 because 5.7 needs Node 22.13+ and the server
 * runs Node 20. It is in next.config's serverComponentsExternalPackages.
 */

type Word = { x: number; y: number; text: string }

export function isPdf(buf: Uint8Array): boolean {
  return buf.length > 8 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46
}

export async function pdfTextLines(buf: Uint8Array): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  // Copied, because pdf.js takes ownership of the buffer it is given.
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    isEvalSupported: false,
    useSystemFonts: true,
    verbosity: 0,
  })
  try {
    const doc = await task.promise
    const lines: string[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const content = await page.getTextContent()
      // Statement pages are stored sideways; the viewport puts them upright
      // (x to the right, y down).
      const [a, b, c, d, e, f] = page.getViewport({ scale: 1 }).transform
      const words: Word[] = []
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue
        const [, , , , tx, ty] = item.transform
        words.push({ x: a * tx + c * ty + e, y: b * tx + d * ty + f, text: item.str.trim() })
      }
      words.sort((l, r) => l.y - r.y || l.x - r.x)

      // Words within 2.5 points of each other vertically are one printed line.
      const rows: Word[][] = []
      for (const word of words) {
        const row = rows[rows.length - 1]
        if (row && Math.abs(row[0].y - word.y) <= 2.5) row.push(word)
        else rows.push([word])
      }
      for (const row of rows) {
        row.sort((l, r) => l.x - r.x)
        lines.push(row.map((w) => w.text).join(' '))
      }
    }
    return lines
  } finally {
    await task.destroy()
  }
}
