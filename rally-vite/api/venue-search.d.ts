export interface VenueSearchResponse {
  origin: { latitude: number; longitude: number; label?: string }
  results: unknown[]
  total: number
  offset: number
  limit: number
  source: string
  attribution: string
}

export function geocodeVenue(query: string): Promise<any[]>
export function searchVenues(options: {
  query: string
  sport?: string
  latitude?: number | string | null
  longitude?: number | string | null
  radiusKm?: number | string
  offset?: number | string
  limit?: number | string
}): Promise<VenueSearchResponse>

declare function handler(req: any, res: any): Promise<void>
export default handler
