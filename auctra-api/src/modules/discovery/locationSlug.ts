import type { DbClient } from '../../infra/db'

export function toLocationSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/** Only cities are selectable; states are parents, never a filter. */
export function findCityLocation(db: DbClient, rawValue: string) {
  const slug = toLocationSlug(rawValue)
  const text = rawValue.trim().toLowerCase().replace(/\s+/g, ' ')
  return db.location.findFirst({
    where: {
      type: 'CITY',
      isActive: true,
      OR: [
        { slug },
        { aliases: { hasSome: [slug, text] } },
        { name: { equals: rawValue.trim(), mode: 'insensitive' } }
      ]
    },
    include: { parent: { select: { stateCode: true } } }
  })
}
