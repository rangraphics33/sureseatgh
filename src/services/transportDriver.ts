import { getSupabaseClient } from './supabaseClient.ts'
import { toUserFacingError } from './userFacingErrors.ts'

export type DepartureStatus = 'scheduled' | 'boarding' | 'in_progress' | 'completed' | 'cancelled'
export type JourneyStatus = 'not_boarded' | 'boarded' | 'completion_requested' | 'completed'

export interface DriverDeparture {
  id: string
  routeId: string
  routeName: string
  routeVia: string
  travelDate: string
  departureTime: string
  status: DepartureStatus
  capacity: number
  vehicleRegistration: string
  vehicleType: string
  confirmedPassengers: number
  boardedPassengers: number
  completionRequests: number
}

export interface DriverManifestEntry {
  bookingId: string
  passengerName: string
  pickupStop: string
  dropoffStop: string
  bookingStatus: string
  journeyStatus: JourneyStatus
}

export interface BoardingVerification {
  responseCode: 'VERIFIED' | 'INVALID_CODE' | 'RATE_LIMITED' | 'ALREADY_BOARDED' | 'BOOKING_UNAVAILABLE' | 'DEPARTURE_UNAVAILABLE' | 'UNAUTHORIZED' | 'TEMPORARILY_UNAVAILABLE'
  retryAfterSeconds: number
  bookingId: string
  bookingReference: string
  passengerName: string
  passengerCount: number
  pickupStop: string
  dropoffStop: string
  paymentStatus: string
  bookingStatus: string
  boardingStatus: JourneyStatus
  eligible: boolean
  reason: string | null
}

interface BoardingVerificationRow {
  response_code: BoardingVerification['responseCode']
  retry_after_seconds: number
  booking_id: string | null
  booking_reference: string | null
  passenger_name: string | null
  passenger_count: number | null
  pickup_stop: string | null
  dropoff_stop: string | null
  payment_status: string | null
  booking_status: string | null
  boarding_status: JourneyStatus | null
  eligible: boolean
  reason: string | null
}

interface DepartureRow {
  departure_id: string
  route_id: string
  route_name: string
  route_via: string
  travel_date: string
  departure_time: string
  status: DepartureStatus
  capacity: number
  vehicle_registration: string
  vehicle_type: string
  confirmed_passengers: number
  boarded_passengers: number
  completion_requests: number
}

interface ManifestRow {
  booking_id: string
  passenger_name: string
  pickup_stop: string
  dropoff_stop: string
  booking_status: string
  journey_status: JourneyStatus
}

function throwOnError(error: { message: string } | null, operation: string) {
  if (error) throw toUserFacingError(error, 'We couldn’t complete this trip operation. Please try again.', operation)
}

export const transportDriverService = {
  async listMyDepartures(): Promise<DriverDeparture[]> {
    const { data, error } = await getSupabaseClient().rpc('list_my_transport_departures')
    throwOnError(error, 'Could not load assigned departures')
    return ((data ?? []) as DepartureRow[]).map((row) => ({
      id: row.departure_id,
      routeId: row.route_id,
      routeName: row.route_name,
      routeVia: row.route_via,
      travelDate: row.travel_date,
      departureTime: row.departure_time,
      status: row.status,
      capacity: row.capacity,
      vehicleRegistration: row.vehicle_registration,
      vehicleType: row.vehicle_type,
      confirmedPassengers: Number(row.confirmed_passengers),
      boardedPassengers: Number(row.boarded_passengers),
      completionRequests: Number(row.completion_requests),
    }))
  },

  async listManifest(departureId: string): Promise<DriverManifestEntry[]> {
    const { data, error } = await getSupabaseClient().rpc('list_transport_departure_manifest', {
      p_departure_id: departureId,
    })
    throwOnError(error, 'Could not load the passenger manifest')
    return ((data ?? []) as ManifestRow[]).map((row) => ({
      bookingId: row.booking_id,
      passengerName: row.passenger_name,
      pickupStop: row.pickup_stop,
      dropoffStop: row.dropoff_stop,
      bookingStatus: row.booking_status,
      journeyStatus: row.journey_status,
    }))
  },

  async openBoarding(departureId: string): Promise<void> {
    const { error } = await getSupabaseClient().rpc('driver_begin_transport_boarding', {
      p_departure_id: departureId,
    })
    throwOnError(error, 'Could not open boarding')
  },

  async verifyBoardingCode(departureId: string, token: string): Promise<BoardingVerification> {
    const { data, error } = await getSupabaseClient().rpc('verify_transport_boarding_token', {
      p_departure_id: departureId,
      p_token: token.trim(),
    })
    throwOnError(error, 'Could not verify boarding code')
    const row = Array.isArray(data) ? data[0] as BoardingVerificationRow | undefined : undefined
    if (!row?.response_code) throw new Error('Boarding verification is temporarily unavailable. Please try again.')
    return {
      responseCode: row.response_code,
      retryAfterSeconds: Number(row.retry_after_seconds ?? 0),
      bookingId: row.booking_id ?? '',
      bookingReference: row.booking_reference ?? '',
      passengerName: row.passenger_name ?? '',
      passengerCount: Number(row.passenger_count ?? 0),
      pickupStop: row.pickup_stop ?? '',
      dropoffStop: row.dropoff_stop ?? '',
      paymentStatus: row.payment_status ?? '',
      bookingStatus: row.booking_status ?? '',
      boardingStatus: row.boarding_status ?? 'not_boarded',
      eligible: row.eligible,
      reason: row.reason,
    }
  },

  async getBoardingVerificationStatus(departureId: string): Promise<{ responseCode: string; retryAfterSeconds: number }> {
    const { data, error } = await getSupabaseClient().rpc('get_transport_boarding_verification_status', {
      p_departure_id: departureId,
    })
    throwOnError(error, 'Could not load boarding verification status')
    const row = Array.isArray(data) ? data[0] as { response_code: string; retry_after_seconds: number } | undefined : undefined
    return { responseCode: row?.response_code ?? 'TEMPORARILY_UNAVAILABLE', retryAfterSeconds: Number(row?.retry_after_seconds ?? 0) }
  },

  async confirmBoarding(departureId: string, token: string): Promise<{ responseCode: string; retryAfterSeconds: number }> {
    const { data, error } = await getSupabaseClient().rpc('confirm_transport_boarding', {
      p_departure_id: departureId,
      p_token: token.trim(),
    })
    throwOnError(error, 'Could not confirm passenger boarding')
    const row = Array.isArray(data) ? data[0] as { response_code: string; retry_after_seconds: number } | undefined : undefined
    return { responseCode: row?.response_code ?? 'TEMPORARILY_UNAVAILABLE', retryAfterSeconds: Number(row?.retry_after_seconds ?? 0) }
  },

  async startDeparture(departureId: string): Promise<void> {
    const { error } = await getSupabaseClient().rpc('driver_start_transport_departure', {
      p_departure_id: departureId,
    })
    throwOnError(error, 'Could not start this trip')
  },

  async confirmPassengerCompletion(bookingId: string): Promise<void> {
    const { error } = await getSupabaseClient().rpc('confirm_passenger_journey_completion', {
      p_booking_id: bookingId,
    })
    throwOnError(error, 'Could not confirm journey completion')
  },
}
