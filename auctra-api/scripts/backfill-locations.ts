import { PrismaClient } from '@prisma/client'
import { toLocationSlug } from '../src/modules/discovery/locationSlug'

const prisma = new PrismaClient()

const STATE_CODE_MAP: Record<string, string> = {
  'tamil nadu': 'TN',
  maharashtra: 'MH',
  telangana: 'TG',
  'madhya pradesh': 'MP',
  karnataka: 'KA',
  delhi: 'DL',
  'delhi ncr': 'DL',
  haryana: 'HR',
  'uttar pradesh': 'UP',
  'west bengal': 'WB',
  gujarat: 'GJ',
  rajasthan: 'RJ',
  kerala: 'KL',
  punjab: 'PB',
  'andhra pradesh': 'AP',
  bihar: 'BR',
  odisha: 'OD',
  assam: 'AS',
  goa: 'GA',
  jharkhand: 'JH',
  chhattisgarh: 'CG',
  uttarakhand: 'UK',
  'himachal pradesh': 'HP'
}

const slugify = toLocationSlug

function resolveStateCode(rawState: string): string {
  const normalized = rawState.trim().toLowerCase()
  if (STATE_CODE_MAP[normalized]) {
    return STATE_CODE_MAP[normalized]
  }
  // If it's already a 2-letter code
  if (rawState.trim().length === 2) {
    return rawState.trim().toUpperCase()
  }
  return rawState.trim().slice(0, 2).toUpperCase()
}

function toTitleCase(text: string): string {
  return text
    .trim()
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')
}

async function backfillLocationsFromProperties(): Promise<void> {
  console.log('--- Cleaning up existing location tables ---')

  // Unlink properties first
  await prisma.property.updateMany({
    data: { locationId: null }
  })

  // Delete all existing locations (cities first, then parent states)
  await prisma.location.deleteMany({
    where: { parentId: { not: null } }
  })
  await prisma.location.deleteMany({})

  console.log('Cleaned up location table completely.')
  console.log('--- Reading properties from database ---')

  const properties = await prisma.property.findMany({
    select: {
      id: true,
      city: true,
      stateCode: true,
      status: true
    }
  })

  if (properties.length === 0) {
    console.log('No properties found in database.')
    return
  }

  console.log(`Found ${properties.length} properties in database.`)

  // Step 1: Discover distinct states from properties
  const stateMap = new Map<string, string>() // stateSlug -> stateId

  for (const prop of properties) {
    const rawState = prop.stateCode?.trim()
    if (!rawState) continue

    const stateSlug = slugify(rawState)
    if (!stateMap.has(stateSlug)) {
      const stateName = toTitleCase(rawState)
      const code = resolveStateCode(rawState)

      const stateRow = await prisma.location.create({
        data: {
          name: stateName,
          slug: stateSlug,
          type: 'STATE',
          stateCode: code,
          isActive: true
        }
      })
      stateMap.set(stateSlug, stateRow.id)
      console.log(`Created STATE: ${stateName} (${code}) -> ${stateSlug}`)
    }
  }

  // Step 2: Discover distinct cities from properties and link them
  const cityMap = new Map<string, { id: string; name: string }>() // citySlug -> { id, name }
  let linkedCount = 0

  let sortOrder = 1
  for (const prop of properties) {
    const rawCity = prop.city?.trim()
    if (!rawCity) continue

    const citySlug = slugify(rawCity)
    const rawState = prop.stateCode?.trim()
    const parentId = rawState ? stateMap.get(slugify(rawState)) : null

    let cityInfo = cityMap.get(citySlug)

    if (!cityInfo) {
      const cityName = toTitleCase(rawCity)
      const cityRow = await prisma.location.create({
        data: {
          name: cityName,
          slug: citySlug,
          type: 'CITY',
          parentId: parentId ?? null,
          aliases: [rawCity.toLowerCase().trim()],
          isActive: true,
          isPopular: true, // Auto-mark real cities as popular
          sortOrder: sortOrder++
        }
      })
      cityInfo = { id: cityRow.id, name: cityName }
      cityMap.set(citySlug, cityInfo)
      console.log(
        `Created CITY: ${cityName} (linked to parent state: ${parentId ? 'YES' : 'NONE'})`
      )
    }

    // Link the property to its newly created city
    await prisma.property.update({
      where: { id: prop.id },
      data: { locationId: cityInfo.id }
    })
    linkedCount++
  }

  console.log('============================================')
  console.log('Backfill Summary:')
  console.log(`Total properties inspected: ${properties.length}`)
  console.log(`Distinct states created:    ${stateMap.size}`)
  console.log(`Distinct cities created:    ${cityMap.size}`)
  console.log(`Properties successfully linked: ${linkedCount}`)
  console.log('============================================')
}

async function main(): Promise<void> {
  await backfillLocationsFromProperties()
}

main()
  .catch((err) => {
    console.error('Error during location backfill:', err)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
