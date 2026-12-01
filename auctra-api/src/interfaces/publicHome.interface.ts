import type { PublicPropertyListItemOut } from './publicProperty.interface'

export type HomeLocationOut = {
  slug: string
  name: string
}

export type HomeNewInMarketOut = {
  count: number
  periodDays: number
}

export type HomeAuctionCalendarOut = {
  count: number
  month: string
}

export type HomeHighlightsOut = {
  newInMarket: HomeNewInMarketOut
  auctionCalendar: HomeAuctionCalendarOut
}

export type HomeAuctionListOut = {
  items: PublicPropertyListItemOut[]
  total: number
  totalCapped: boolean
  nextCursor: string | null
}

export type PublicHomeOut = {
  location: HomeLocationOut
  highlights: HomeHighlightsOut
  auctions: HomeAuctionListOut
}
