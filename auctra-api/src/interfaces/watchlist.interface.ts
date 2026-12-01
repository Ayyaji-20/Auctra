import type {
  PublicPropertyAreaOut,
  PublicPropertyAssetOut
} from './publicProperty.interface'

// Response returned by PUT /api/v1/me/watchlist/:propertyPublicId
export type WatchlistSelectionOut = {
  id: string
  addedAt: string
}

//Property Card fields needed by the WatchList

export type WatchlistPropertyOut = {
  publicId: string
  title: string
  address: {
    locality: string | null
    city: string
    stateCode: string
  }
  reservePrice: string
  emdAmount: string | null
  auctionStartsAt: string | null
  bankName: string | null
  possessionStatus: string | null
  area: PublicPropertyAreaOut | null
  thumbnail: PublicPropertyAssetOut | null
}

// Single item inside GET /api/v1/me/watchlist
export type WatchlistItemOut = {
  id: string
  addedAt: string
  property: WatchlistPropertyOut
}

// Response returned by GET /api/v1/me/watchlist
export type WatchListOut = {
  items: WatchlistItemOut[]
}
