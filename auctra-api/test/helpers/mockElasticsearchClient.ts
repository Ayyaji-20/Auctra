import type { estypes } from '@elastic/elasticsearch'

export type MockDocument = Record<string, any>

const documentStore = new Map<string, Map<string, MockDocument>>()

function getIndexDocuments(index: string): Map<string, MockDocument> {
  let documents = documentStore.get(index)

  if (!documents) {
    documents = new Map<string, MockDocument>()
    documentStore.set(index, documents)
  }

  return documents
}

export function resetMockElasticsearch(): void {
  documentStore.clear()
}

export function getMockElasticsearchDocs(index?: string): MockDocument[] {
  if (index !== undefined) {
    return Array.from(documentStore.get(index)?.values() ?? [])
  }

  return Array.from(documentStore.values()).flatMap((documents) =>
    Array.from(documents.values())
  )
}

function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLon = ((lon2 - lon1) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function matchMultiMatch(doc: MockDocument, queryStr: string): boolean {
  const terms = queryStr.toLowerCase().split(/\s+/).filter(Boolean)
  const combined = [
    doc.title,
    doc.addressLine,
    doc.searchText,
    doc.city,
    doc.locality
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()

  return terms.some((term) => combined.includes(term))
}

function matchesFilter(doc: MockDocument, filter: any): boolean {
  if (!filter || typeof filter !== 'object') {
    return true
  }

  if (filter.term) {
    const [field, expected] = Object.entries(filter.term)[0] ?? []
    if (field) {
      if (Array.isArray(doc[field])) {
        return doc[field].includes(expected)
      }
      return doc[field] === expected
    }
  }

  if (filter.terms) {
    const [field, expected] = Object.entries(filter.terms)[0] ?? []
    if (!field || !Array.isArray(expected)) {
      return false
    }
    const value = doc[field]
    if (Array.isArray(value)) {
      return expected.some((item) => value.includes(item))
    }
    return expected.includes(value)
  }

  if (filter.range) {
    const [field, range] = Object.entries(filter.range)[0] as [
      string,
      { gte?: any; lte?: any; gt?: any; lt?: any }
    ]
    if (field && range) {
      const val = doc[field]
      if (val === undefined || val === null) {
        return false
      }
      if (field === 'auctionStartsAt') {
        const time = new Date(val).getTime()
        if (range.gte && time < new Date(range.gte).getTime()) return false
        if (range.gt && time <= new Date(range.gt).getTime()) return false
        if (range.lte && time > new Date(range.lte).getTime()) return false
        if (range.lt && time >= new Date(range.lt).getTime()) return false
      } else if (typeof val === 'string' && Number.isNaN(Number(val))) {
        // keyword ranges compare text, as Elasticsearch does
        if (range.gte !== undefined && val < range.gte) return false
        if (range.gt !== undefined && val <= range.gt) return false
        if (range.lte !== undefined && val > range.lte) return false
        if (range.lt !== undefined && val >= range.lt) return false
      } else {
        const num = Number(val)
        if (range.gte !== undefined && num < Number(range.gte)) return false
        if (range.gt !== undefined && num <= Number(range.gt)) return false
        if (range.lte !== undefined && num > Number(range.lte)) return false
        if (range.lt !== undefined && num >= Number(range.lt)) return false
      }
    }
    return true
  }

  if (filter.geo_distance) {
    const { distance, location } = filter.geo_distance
    const radiusKm = parseFloat(distance)
    if (!doc.location || typeof doc.location !== 'object') {
      return false
    }
    const docLat = doc.location.lat
    const docLon = doc.location.lon
    if (docLat == null || docLon == null) {
      return false
    }
    const dist = haversineKm(location.lat, location.lon, docLat, docLon)
    return dist <= radiusKm
  }

  if (filter.bool) {
    if (filter.bool.should) {
      const matched = filter.bool.should.some((sub: any) =>
        matchesFilter(doc, sub)
      )
      if (!matched) return false
    }
    if (filter.bool.must_not) {
      const matched = matchesFilter(doc, filter.bool.must_not)
      if (matched) return false
    }
  }

  if (filter.exists) {
    const field = filter.exists.field
    const value = doc[field]
    if (Array.isArray(value)) {
      return value.length > 0
    }
    return value !== undefined && value !== null
  }

  if (filter.wildcard) {
    const [field, config] = Object.entries(filter.wildcard)[0] ?? []
    if (!field || typeof config !== 'object' || config === null) {
      return false
    }
    const rawField = field.endsWith('.keyword')
      ? field.slice(0, -'.keyword'.length)
      : field
    const haystack = String(doc[rawField] ?? '').toLowerCase()
    const pattern = String((config as { value?: string }).value ?? '')
    const needle = pattern.replace(/^\*|\*$/g, '').toLowerCase()
    return haystack.includes(needle)
  }

  return true
}

function matchesQuery(doc: MockDocument, query: any): boolean {
  if (!query || typeof query !== 'object') {
    return true
  }

  if (query.match_all) {
    return true
  }

  if (query.term) {
    return matchesFilter(doc, query)
  }

  if (query.bool) {
    if (query.bool.must) {
      for (const mustClause of query.bool.must) {
        if (mustClause.match_all) {
          continue
        }
        if (mustClause.multi_match?.query) {
          if (!matchMultiMatch(doc, mustClause.multi_match.query)) {
            return false
          }
        }
      }
    }

    if (query.bool.filter) {
      for (const filterClause of query.bool.filter) {
        if (!matchesFilter(doc, filterClause)) {
          return false
        }
      }
    }
  }

  return true
}

export class MockElasticsearchClient {
  public indices = {
    create: async () => ({ acknowledged: true }),
    exists: async () => true,
    existsAlias: async () => true,
    putMapping: async () => ({ acknowledged: true }),
    refresh: async () => ({}),
    delete: async (params: { index: string | string[] }) => {
      const indexes = Array.isArray(params.index)
        ? params.index
        : [params.index]

      for (const index of indexes) {
        documentStore.delete(index)
      }

      return { acknowledged: true }
    }
  }

  async ping(): Promise<boolean> {
    return true
  }

  async index(params: {
    index: string
    id: string
    document: MockDocument
    refresh?: boolean | 'wait_for'
  }): Promise<{ result: string }> {
    const documents = getIndexDocuments(params.index)
    documents.set(params.id, { ...params.document, publicId: params.id })
    return { result: 'created' }
  }

  async get(params: {
    index: string
    id: string
  }): Promise<{ _id: string; _source: MockDocument; found: boolean }> {
    const doc = documentStore.get(params.index)?.get(params.id)
    if (!doc) {
      const err = new Error('Document not found') as any
      err.meta = { statusCode: 404 }
      throw err
    }
    return { _id: params.id, _source: doc, found: true }
  }

  async delete(params: {
    index: string
    id: string
    refresh?: boolean | 'wait_for'
  }): Promise<{ result: string }> {
    const documents = documentStore.get(params.index)

    if (!documents?.has(params.id)) {
      const err = new Error('Document not found') as any
      err.meta = { statusCode: 404 }
      throw err
    }

    documents.delete(params.id)
    return { result: 'deleted' }
  }

  async bulk(params: {
    operations: any[]
    refresh?: boolean | 'wait_for'
  }): Promise<{ items: any[]; errors: boolean }> {
    const items: any[] = []
    const ops = params.operations

    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]
      if (op.index) {
        const doc = ops[i + 1]
        i++

        const indexName = op.index._index
        const id = op.index._id ?? doc?.publicId

        if (indexName && id && doc) {
          const documents = getIndexDocuments(indexName)
          documents.set(id, { ...doc, publicId: id })
          items.push({ index: { _id: id, status: 200 } })
        }
      } else if (op.delete) {
        const indexName = op.delete._index
        const id = op.delete._id

        if (indexName) {
          documentStore.get(indexName)?.delete(id)
        }

        items.push({ delete: { _id: id, status: 200 } })
      }
    }

    return { items, errors: false }
  }

  async deleteByQuery(params: {
    index: string
    query?: any
  }): Promise<{ deleted: number }> {
    const documents = documentStore.get(params.index)
    if (!documents) return { deleted: 0 }
    let deleted = 0
    for (const [id, doc] of documents)
      if (!params.query || matchesQuery(doc, params.query)) {
        documents.delete(id)
        deleted += 1
      }
    return { deleted }
  }

  async search<T = any>(params: {
    index: string
    from?: number
    size?: number
    query?: any
    sort?: any[]
    search_after?: any[]
    track_total_hits?: boolean
    aggs?: Record<
      string,
      { terms?: { field: string; size?: number; order?: { _key?: string } } }
    >
  }): Promise<estypes.SearchResponse<T>> {
    let docs = Array.from(
      (
        documentStore.get(params.index) ?? new Map<string, MockDocument>()
      ).values()
    )

    if (params.query) {
      docs = docs.filter((doc) => matchesQuery(doc, params.query))
    }

    // Sorting
    if (params.sort && Array.isArray(params.sort)) {
      docs.sort((a, b) => {
        for (const sortItem of params.sort!) {
          if (sortItem._geo_distance) {
            const loc = sortItem._geo_distance.location
            const distA =
              a.location?.lat != null
                ? haversineKm(loc.lat, loc.lon, a.location.lat, a.location.lon)
                : Infinity
            const distB =
              b.location?.lat != null
                ? haversineKm(loc.lat, loc.lon, b.location.lat, b.location.lon)
                : Infinity
            const order = sortItem._geo_distance.order === 'desc' ? -1 : 1
            if (distA !== distB) return (distA - distB) * order
          }

          const [field, conf] = Object.entries(sortItem)[0] as [string, any]
          if (field && field !== '_geo_distance') {
            const order = conf?.order === 'desc' ? -1 : 1
            let valA = a[field]
            let valB = b[field]
            if (field === 'auctionStartsAt' || field === 'openedAt') {
              valA = valA ? new Date(valA).getTime() : 0
              valB = valB ? new Date(valB).getTime() : 0
            }
            if (valA !== valB) {
              if (valA == null) return 1
              if (valB == null) return -1
              return valA > valB ? order : -order
            }
          }
        }
        return 0
      })
    }

    const aggregations = params.aggs
      ? buildTermsAggregations(docs, params.aggs)
      : undefined

    const total = docs.length

    // search_after cursor
    if (params.search_after && params.search_after.length > 0) {
      const cursorVal = params.search_after[0]
      const cursorId = params.search_after[1]
      const sortField =
        params.sort?.[0] && typeof params.sort[0] === 'object'
          ? Object.keys(params.sort[0])[0]
          : undefined
      const idx = docs.findIndex((d) => {
        let dVal: string | number | null = null
        if (sortField === 'auctionStartsAt') {
          dVal = d.auctionStartsAt
            ? new Date(d.auctionStartsAt).getTime()
            : null
        } else if (sortField === 'openedAt') {
          dVal = d.openedAt ?? null
        }
        const id = d.reviewCaseId ?? d.publicId
        return (
          (dVal === cursorVal ||
            String(dVal) === String(cursorVal) ||
            (dVal == null && cursorVal == null)) &&
          id === cursorId
        )
      })
      const position =
        idx !== -1
          ? idx
          : docs.findIndex(
              (d) =>
                JSON.stringify(sortValuesOf(d, params.sort)) ===
                JSON.stringify(params.search_after)
            )
      if (position !== -1) {
        docs = docs.slice(position + 1)
      }
    }

    const size = params.size ?? 20
    const from = params.from ?? 0
    const sliced = docs.slice(from, from + size)

    const hits: any[] = sliced.map((doc) => {
      const sortVals = sortValuesOf(doc, params.sort)
      return {
        _id: doc.publicId,
        _score: 1.0,
        _source: doc,
        sort: sortVals.length > 0 ? sortVals : undefined
      }
    })

    return {
      took: 1,
      timed_out: false,
      _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
      hits: {
        total: { value: total, relation: 'eq' },
        max_score: 1.0,
        hits
      },
      ...(aggregations ? { aggregations } : {})
    } as estypes.SearchResponse<T>
  }

  async close(): Promise<void> {
    // no-op
  }
}

function aggregationField(doc: MockDocument, field: string): unknown {
  if (field.endsWith('.keyword')) {
    return doc[field.slice(0, -'.keyword'.length)]
  }
  return doc[field]
}

function buildTermsAggregations(
  docs: MockDocument[],
  aggs: Record<
    string,
    { terms?: { field: string; size?: number; order?: { _key?: string } } }
  >
): Record<string, { buckets: Array<{ key: string; doc_count: number }> }> {
  const result: Record<
    string,
    { buckets: Array<{ key: string; doc_count: number }> }
  > = {}
  for (const [name, spec] of Object.entries(aggs)) {
    if (!spec.terms) {
      continue
    }
    const counts = new Map<string, number>()
    for (const doc of docs) {
      const value = aggregationField(doc, spec.terms.field)
      if (typeof value !== 'string' || value.length === 0) {
        continue
      }
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    let buckets = [...counts.entries()].map(([key, doc_count]) => ({
      key,
      doc_count
    }))
    if (spec.terms.order?._key === 'asc') {
      buckets.sort((left, right) => left.key.localeCompare(right.key))
    }
    const size = spec.terms.size ?? 10
    buckets = buckets.slice(0, size)
    result[name] = { buckets }
  }
  return result
}

function sortValuesOf(doc: MockDocument, sort: any[] | undefined): any[] {
  const sortVals: any[] = []
  for (const sortItem of sort ?? []) {
    const [field] = Object.entries(sortItem)[0] as [string, any]
    if (field === 'auctionStartsAt') {
      sortVals.push(
        doc.auctionStartsAt ? new Date(doc.auctionStartsAt).getTime() : null
      )
    } else if (field === 'reviewCaseId' || field === 'publicId') {
      sortVals.push(doc.reviewCaseId ?? doc.publicId)
    } else if (field !== '_geo_distance') {
      sortVals.push(doc[field] ?? null)
    }
  }
  return sortVals
}

export function createMockElasticsearchClient(): MockElasticsearchClient {
  return new MockElasticsearchClient()
}
