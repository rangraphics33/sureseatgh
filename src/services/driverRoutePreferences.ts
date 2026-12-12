import { getSupabaseClient } from './supabaseClient.ts'
import { toUserFacingError } from './userFacingErrors.ts'

export type DepartureWindow = 'Morning' | 'Evening'

export interface DriverRoutePreference {
  route_id: string
  route_name: string
  via: string
}

function throwIfError(error: { message: string } | null, action: string) {
  if (error) throw toUserFacingError(error, 'Your preferred routes could not be updated. Please try again.', action)
}

export const driverRoutePreferenceService = {
  async listMine(): Promise<DriverRoutePreference[]> {
    const { data, error } = await getSupabaseClient().rpc('list_my_transport_route_preferences')
    throwIfError(error, 'Could not load preferred routes')
    return (data ?? []) as DriverRoutePreference[]
  },

  async save(routeIds: string[]): Promise<void> {
    if (routeIds.length !== 1 || new Set(routeIds).size !== 1) throw new Error('Choose exactly one published route.')
    const { error } = await getSupabaseClient().rpc('set_my_transport_route_preferences', {
      p_route_ids: routeIds,
    })
    throwIfError(error, 'Could not save preferred routes')
  },

  async listAvailability(): Promise<DepartureWindow[]> {
    const { data, error } = await getSupabaseClient().rpc('list_my_transport_availability')
    throwIfError(error, 'Could not load driver availability')
    return (data ?? []) as DepartureWindow[]
  },

  async setAvailability(windows: DepartureWindow[]): Promise<void> {
    const { error } = await getSupabaseClient().rpc('set_my_transport_availability', {
      p_departure_windows: windows,
    })
    throwIfError(error, 'Could not update driver availability')
  },
}
