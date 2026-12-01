/**
 * Playwright PDF Generation
 *
 * Singleton browser instance for PDF generation using Playwright Chromium.
 * Reuses browser instance to avoid slow startup times.
 * Resilient: resets stale promise on launch failure and retries on crash.
 */

import { chromium, Browser } from 'playwright'
import { randomBytes } from 'crypto'

let browserInstance: Browser | null = null
let browserPromise: Promise<Browser> | null = null

const CRASH_MESSAGES = ['Target closed', 'Browser closed', 'browser has been closed', 'Session closed', 'Connection closed']

function isBrowserCrashError(err: any): boolean {
  const msg = err?.message ?? ''
  return CRASH_MESSAGES.some(s => msg.includes(s))
}

async function getBrowser(): Promise<Browser> {
  if (browserInstance?.isConnected()) {
    return browserInstance
  }

  if (browserPromise) {
    return browserPromise
  }

  browserPromise = (async () => {
    console.log('[PLAYWRIGHT_PDF] Launching Chromium browser...')
    let browser: Browser
    try {
      browser = await chromium.launch({
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
        ],
      })
    } catch (launchErr) {
      // Reset so next call can retry a fresh launch
      browserPromise = null
      console.error('[PLAYWRIGHT_PDF] Browser launch failed:', launchErr)
      throw launchErr
    }

    console.log('[PLAYWRIGHT_PDF] Browser launched successfully')

    browser.on('disconnected', () => {
      console.log('[PLAYWRIGHT_PDF] Browser disconnected, resetting singleton')
      browserInstance = null
      browserPromise = null
    })

    browserInstance = browser
    return browser
  })()

  return browserPromise
}

export async function closeBrowser(): Promise<void> {
  if (browserInstance) {
    console.log('[PLAYWRIGHT_PDF] Closing browser instance')
    try { await browserInstance.close() } catch (_) {}
    browserInstance = null
    browserPromise = null
  }
}

export async function generatePDFFromHTML(
  html: string,
  correlationId?: string
): Promise<Buffer> {
  const corrId = correlationId || `pdf-${Date.now()}-${randomBytes(4).toString('hex')}`
  const startTime = Date.now()
  console.log(`[PLAYWRIGHT_PDF] ${corrId} Starting PDF generation`)

  const attemptGenerate = async (): Promise<Buffer> => {
    const browser = await getBrowser()
    const page = await browser.newPage()
    try {
      await page.setContent(html, { waitUntil: 'load' })
      const pdfBuffer = await page.pdf({
        format: 'Letter',
        printBackground: true,
        margin: { top: '0.5in', bottom: '0.5in', left: '0.5in', right: '0.5in' },
      })
      const duration = Date.now() - startTime
      console.log(`[PLAYWRIGHT_PDF] ${corrId} PDF generated in ${duration}ms (${pdfBuffer.length} bytes)`)
      return Buffer.from(pdfBuffer)
    } finally {
      try { await page.close() } catch (_) {}
    }
  }

  try {
    return await attemptGenerate()
  } catch (err: any) {
    if (isBrowserCrashError(err)) {
      console.warn(`[PLAYWRIGHT_PDF] ${corrId} Browser crash on first attempt — resetting and retrying`)
      await closeBrowser()
      try {
        return await attemptGenerate()
      } catch (retryErr: any) {
        console.error(`[PLAYWRIGHT_PDF] ${corrId} Retry also failed`, { error: retryErr?.message })
        throw retryErr
      }
    }
    console.error(`[PLAYWRIGHT_PDF] ${corrId} PDF generation failed`, { error: err?.message })
    throw err
  }
}
