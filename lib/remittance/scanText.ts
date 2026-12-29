/**
 * Text lines of a scanned PDF, server-side only: every page is drawn as a
 * picture and read with tesseract.js. The language model ships in node_modules
 * (@tesseract.js-data/eng), so nothing is downloaded, the file never leaves
 * this server, and nothing is written to disk.
 *
 * One reading is not reliable enough for money, so the same pages can be read
 * again with the picture prepared another way (`readAgain`), and scanParse.ts
 * compares the readings.
 *
 * Plain npm packages on purpose: no system tools are needed on the server. They
 * are in next.config's serverComponentsExternalPackages (a native module and
 * worker threads cannot be bundled).
 */
import path from 'node:path'
import type { Image } from '@napi-rs/canvas'
import { withPdfjs } from './pdfText'
import type { ScanPage, ScanRow } from './scanParse'

const MAX_SCAN_PAGES = 40
const WORKERS = 4
/** 300 dpi, what these statements are scanned at. */
const SCALE = 300 / 72
const CHARACTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,/-:$' "
/** Printed on every page of a statement; seen only when the page is upright. */
const HEADINGS = /REMITT|PROV|MEDICA|STATEMENT|DATE|TOTAL|PAID/g

/** How the picture is prepared, one per reading. `ink`: darker than this is black (0 = keep the greys). */
const LOOKS = [
  { ink: 0, zoom: 1 },
  { ink: 190, zoom: 1.32 },
  { ink: 170, zoom: 1 },
  { ink: 0, zoom: 1.25 },
  { ink: 140, zoom: 1.15 },
]
export const MAX_READINGS = LOOKS.length

export interface Scan {
  pages: ScanPage[]
  readAgain(): Promise<void>
  close(): Promise<void>
}

interface Word {
  left: number
  right: number
  /** Middle of the word. */
  y: number
  height: number
  text: string
}

const placed = (
  w: { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } },
  scale: number
): Word => ({
  left: w.bbox.x0 / scale,
  right: w.bbox.x1 / scale,
  y: (w.bbox.y0 + w.bbox.y1) / 2 / scale,
  height: (w.bbox.y1 - w.bbox.y0) / scale,
  text: w.text,
})

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0

/**
 * Printed lines from what was recognised as lines. A wide line is sometimes
 * recognised as two, left and right, so pieces at the same height are joined
 * again. A sheet is never perfectly straight in the scanner: heights are
 * compared after taking the page's tilt out.
 */
export function rowsOf(recognised: Word[][]): ScanRow[] {
  // Specks and stray marks have other heights than print. But a word crossed by
  // a mark or a fold in the paper only looks taller: it is kept, at the height
  // of the word beside it.
  const height = middle(recognised.flat().map((w) => w.height))
  const pieces = recognised
    .map((words) => {
      const print = words.filter((w) => w.height > height * 0.6 && w.height < height * 1.6)
      const crossed = words.filter((w) => w.height >= height * 1.6 && w.height < height * 4 && /[0-9A-Z]{4}/.test(w.text))
      return [
        ...print,
        ...crossed.flatMap((w) => {
          const beside = [...print].sort((a, b) => Math.abs(a.left - w.left) - Math.abs(b.left - w.left))[0]
          return beside ? [{ ...w, y: beside.y }] : []
        }),
      ].sort((a, b) => a.left - b.left)
    })
    .filter((words) => words.length > 0)
  const tilt = middle(
    pieces.flatMap((words) => {
      const [first, last] = [words[0], words[words.length - 1]]
      return last.left - first.left > 200 ? [(last.y - first.y) / (last.left - first.left)] : []
    })
  )
  const level = (w: Word) => w.y - tilt * w.left
  const mean = (words: Word[]) => words.reduce((n, w) => n + level(w), 0) / words.length
  /** Height difference to the words beside it on the row; Infinity when they overlap. */
  const gap = (row: Word[], piece: Word[]) => {
    const [from, to] = [piece[0].left, piece[piece.length - 1].right]
    const away = (w: Word) => Math.max(from - w.right, w.left - to)
    if (row.some((w) => piece.some((p) => w.left < p.right - 1 && w.right > p.left + 1))) return Infinity
    const beside = [...row].sort((a, b) => away(a) - away(b)).slice(0, 3)
    return Math.abs(mean(beside) - mean(piece))
  }
  // Longest first, so that every short piece finds the line it belongs to.
  const rows: Word[][] = []
  for (const words of [...pieces].sort((a, b) => b.length - a.length)) {
    const best = rows.map((row) => ({ row, by: gap(row, words) })).sort((a, b) => a.by - b.by)[0]
    if (best && best.by <= 3) {
      best.row.push(...words)
      best.row.sort((a, b) => a.left - b.left)
    } else {
      rows.push([...words])
    }
  }
  return rows
    .map((words) => ({ y: middle(words.slice(0, 5).map(level)), text: words.map((w) => w.text).join(' ') }))
    .sort((a, b) => a.y - b.y)
}

type Turn = 0 | 90 | 180 | 270

interface Drawn {
  /** The page as scanned, as a PNG: grey, with coloured marks taken out. */
  png: Buffer
  /** How many dark points it has; next to none on a blank back side. */
  ink: number
}

/** Every page, drawn once at the start: pdf.js has to be free again for other uploads. */
const drawPages = (buf: Uint8Array): Promise<Drawn[]> =>
  withPdfjs(async () => {
    const [pdfjs, { createCanvas }] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('@napi-rs/canvas'),
    ])
    // Copied, because pdf.js takes ownership of the buffer it is given.
    const task = pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, verbosity: 0 })
    try {
      const doc = await task.promise
      if (doc.numPages > MAX_SCAN_PAGES) throw new Error(`Scan has ${doc.numPages} pages`)
      const drawn: Drawn[] = []
      for (let n = 1; n <= doc.numPages; n++) {
        const page = await doc.getPage(n)
        const viewport = page.getViewport({ scale: SCALE })
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
        const context = canvas.getContext('2d')
        context.fillStyle = '#fff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        await page.render({ canvas: canvas as any, canvasContext: context as any, viewport }).promise
        page.cleanup()
        const image = context.getImageData(0, 0, canvas.width, canvas.height)
        const px = image.data
        let ink = 0
        for (let i = 0; i < px.length; i += 4) {
          // The brightest channel: black print stays black, highlighter turns white.
          const v = Math.max(px[i], px[i + 1], px[i + 2])
          if (v < 128) ink++
          px[i] = px[i + 1] = px[i + 2] = v
        }
        context.setTransform(1, 0, 0, 1, 0, 0)
        context.putImageData(image, 0, 0)
        drawn.push({ png: await canvas.encode('png'), ink })
      }
      return drawn
    } finally {
      await task.destroy()
    }
  })

export async function openScan(buf: Uint8Array): Promise<Scan> {
  const [{ createCanvas, loadImage }, { createWorker, PSM }] = await Promise.all([
    import('@napi-rs/canvas'),
    import('tesseract.js'),
  ])
  const drawn = await drawPages(buf)
  const workers: Awaited<ReturnType<typeof createWorker>>[] = []
  const close = async () => {
    await Promise.all(workers.map((w) => w.terminate()))
  }

  try {
    const langPath = path.join(process.cwd(), 'node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int')
    for (let i = 0; i < Math.min(WORKERS, drawn.length); i++) {
      // Without an errorHandler a failure is thrown where nothing can catch it
      // (and stops the app); a model that does not load would be waited for forever.
      const worker = await new Promise<Awaited<ReturnType<typeof createWorker>>>((resolve, reject) => {
        const errorHandler = (error: unknown) => reject(error instanceof Error ? error : new Error(String(error)))
        createWorker('eng', 1, { langPath, cacheMethod: 'none', gzip: true, errorHandler }).then(resolve, reject)
      })
      workers.push(worker)
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
        tessedit_char_whitelist: CHARACTERS,
        preserve_interword_spaces: '1',
      })
    }

    /** The picture turned upright and prepared for reading. */
    const prepare = (source: Image, turn: Turn, zoom: number, ink: number): Buffer => {
      const w = Math.round(source.width * zoom)
      const h = Math.round(source.height * zoom)
      const canvas = createCanvas(turn % 180 ? h : w, turn % 180 ? w : h)
      const context = canvas.getContext('2d')
      context.translate(canvas.width / 2, canvas.height / 2)
      context.rotate((turn * Math.PI) / 180)
      context.drawImage(source, -w / 2, -h / 2, w, h)
      if (ink > 0) {
        const image = context.getImageData(0, 0, canvas.width, canvas.height)
        const px = image.data
        for (let i = 0; i < px.length; i += 4) px[i] = px[i + 1] = px[i + 2] = px[i] < ink ? 0 : 255
        // This library moves and turns putImageData too, unlike a browser.
        context.setTransform(1, 0, 0, 1, 0, 0)
        context.putImageData(image, 0, 0)
      }
      return canvas.toBuffer('image/png')
    }

    const pages: ScanPage[] = Array.from({ length: drawn.length }, () => ({ readings: [] }))
    // null: a blank back side, or a page that shows no statement heading.
    const turns: (Turn | null | undefined)[] = Array.from({ length: drawn.length })
    let readings = 0

    const findTurn = async (worker: (typeof workers)[number], source: Image): Promise<Turn | null> => {
      for (const turn of [90, 0, 270, 180] as const) {
        const { data } = await worker.recognize(prepare(source, turn, 0.5, 0))
        if ((data.text.match(HEADINGS) ?? []).length >= 3) return turn
      }
      return null
    }

    const readAgain = async () => {
      const look = LOOKS[readings++]
      let next = 0
      await Promise.all(
        workers.map(async (worker) => {
          while (next < drawn.length) {
            const i = next++
            if (turns[i] === null) continue
            const source = await loadImage(drawn[i].png)
            if (turns[i] === undefined) turns[i] = drawn[i].ink < 2000 ? null : await findTurn(worker, source)
            const turn = turns[i]
            if (turn == null) continue
            const { data } = await worker.recognize(prepare(source, turn, look.zoom, look.ink), {}, { blocks: true })
            const printed = (data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((p) => p.lines))
            pages[i].readings.push(rowsOf(printed.map((l) => l.words.map((w) => placed(w, SCALE * look.zoom)))))
          }
        })
      )
    }

    return { pages, readAgain, close }
  } catch (error) {
    await close()
    throw error
  }
}
