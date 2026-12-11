// Phone layout gate. Builds nothing: run `pnpm build` first, then `pnpm test:phone`.
// For every built week it opens the page in Chromium and checks the four gates from issue #10.
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import test, { after, before } from "node:test"
import { chromium } from "playwright"

const root = path.resolve(import.meta.dirname, "..")
const site = path.join(root, "site")
const BASE = "/gruesome-spooky-cackle"
const FOLD = 844
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".ico": "image/x-icon" }

const weeks = fs.readdirSync(path.join(site, "reports")).sort()
assert.ok(weeks.length > 0, "site/reports has no weeks. Run `pnpm build` first.")

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname)
  let file = url.startsWith(`${BASE}/`) ? path.join(site, url.slice(BASE.length)) : null
  if (file && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html")
  if (!file || !file.startsWith(site) || !fs.existsSync(file)) return void res.writeHead(404).end()
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(fs.readFileSync(file))
})
let origin
let browser

before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  origin = `http://127.0.0.1:${server.address().port}${BASE}`
  browser = await chromium.launch()
})
after(async () => {
  await browser?.close()
  server.close()
})

/** Run `check(page)` on one week page in a fresh context. */
async function onWeek(week, context, check) {
  const ctx = await browser.newContext(context)
  try {
    const page = await ctx.newPage()
    await page.goto(`${origin}/reports/${week}/`, { waitUntil: "load" })
    return await check(page)
  } finally {
    await ctx.close()
  }
}

const overflow = (page) => page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))

for (const week of weeks) {
  test(`${week} phone layout`, async (t) => {
    await t.test("375px: no sideways scroll", async () => {
      const { scroll, client } = await onWeek(week, { viewport: { width: 375, height: FOLD } }, overflow)
      assert.ok(scroll <= client, `page is ${scroll}px wide in a ${client}px viewport`)
    })

    await t.test("375px at 200% root font: no sideways scroll", async () => {
      const { scroll, client } = await onWeek(week, { viewport: { width: 375, height: FOLD } }, async (page) => {
        await page.addStyleTag({ content: "html { font-size: 200% !important }" })
        return overflow(page)
      })
      assert.ok(scroll <= client, `page is ${scroll}px wide in a ${client}px viewport`)
    })

    for (const width of [375, 390]) {
      await t.test(`${width}px: top 3 themes end above y=${FOLD}`, async () => {
        const { count, bottom } = await onWeek(week, { viewport: { width, height: FOLD } }, (page) =>
          page.evaluate(() => {
            const shown = [...document.querySelectorAll(".lead-card")].filter((card) => card.getClientRects().length > 0)
            const bottoms = shown.map((card) => card.getBoundingClientRect().bottom + window.scrollY)
            return { count: shown.length, bottom: Math.max(0, ...bottoms) }
          }),
        )
        assert.ok(count > 0, "no top theme card is shown")
        assert.ok(bottom <= FOLD, `the last of ${count} top theme cards ends at y=${Math.round(bottom)}`)
      })
    }

    await t.test("reduced motion: every animation and transition lasts 0s", async () => {
      const moving = await onWeek(week, { viewport: { width: 375, height: FOLD }, reducedMotion: "reduce" }, (page) =>
        page.evaluate(() => {
          const seconds = (value) => value.split(",").map((part) => Number.parseFloat(part))
          const found = new Set()
          for (const el of document.querySelectorAll("*")) {
            for (const pseudo of [null, "::before", "::after", "::details-content"]) {
              const style = getComputedStyle(el, pseudo)
              const longest = Math.max(...seconds(style.animationDuration), ...seconds(style.transitionDuration))
              if (longest > 0) found.add(`${el.localName}${el.className ? `.${String(el.className).trim().split(/\s+/).join(".")}` : ""}${pseudo ?? ""} ${longest}s`)
            }
          }
          return [...found]
        }),
      )
      assert.deepEqual(moving.slice(0, 10), [], `${moving.length} selectors still move`)
    })
  })
}
