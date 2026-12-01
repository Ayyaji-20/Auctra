import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { env } from '../../config/env'

/** Templates are a fixed set of files, read once per process. */
const templates = new Map<string, Promise<string>>()

export function loadEmailTemplate(fileName: string): Promise<string> {
  let template = templates.get(fileName)
  if (!template) {
    template = readFile(path.join(env.EMAIL_TEMPLATE_DIR, fileName), 'utf8')
    template.catch(() => templates.delete(fileName))
    templates.set(fileName, template)
  }
  return template
}

export function renderEmailTemplate(
  template: string,
  values: Record<string, string>
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) =>
    key in values ? values[key]! : match
  )
}
