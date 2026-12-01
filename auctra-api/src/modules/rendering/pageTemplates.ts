import Handlebars from 'handlebars'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { env } from '../../config/env'

const TEMPLATES_ROOT = path.join(process.cwd(), 'templates')
const PAGES_DIR = path.join(TEMPLATES_ROOT, 'pages')
const PARTIALS_DIR = path.join(TEMPLATES_ROOT, 'partials')

const pageCache = new Map<string, HandlebarsTemplateDelegate>()
let partialsLoaded = false

function loadPartials(force = false) {
  if (partialsLoaded && !force) return

  for (const file of readdirSync(PARTIALS_DIR)) {
    if (!file.endsWith('.hbs')) continue
    const name = path.basename(file, '.hbs')
    Handlebars.registerPartial(name, readFileSync(path.join(PARTIALS_DIR, file), 'utf8'))
  }
  partialsLoaded = true
}

export function renderPageTemplate(page: string, data: object): string {
  const isProduction = env.NODE_ENV === 'production'

  // In dev, reload partials on each request; in prod, load once on first request
  loadPartials(!isProduction)

  let compiled = isProduction ? pageCache.get(page) : undefined
  if (!compiled) {
    const src = readFileSync(path.join(PAGES_DIR, `${page}.hbs`), 'utf8')
    compiled = Handlebars.compile(src)
    if (isProduction) {
      pageCache.set(page, compiled)
    }
  }

  return compiled(data)
}
