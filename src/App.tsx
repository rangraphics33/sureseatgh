import {WorkPortal,ManagerLink} from './WorkPortal.tsx'
import {ticketLabel} from './services/ticketLabel.ts'
import {getSupabaseClient} from './services/supabaseClient.ts'
import { clearPaymentReturn, paymentReturn } from './services/paymentReturn.ts'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import './App.css'
import {
  ArrowDown, ArrowRight, ArrowUp, BadgeCheck, Bell, Bus, CalendarDays,
  Check, CheckCircle2, ChevronDown, CircleHelp, Clock3, CreditCard,
  FileCheck2, Headphones, Home, LayoutDashboard, LogOut, MapPin, Menu,
  Moon, MoreHorizontal, Navigation, Plus, Search, Settings, ShieldCheck, Sun, Ticket,
  RotateCcw, UserRound, Wallet, X,
} from 'lucide-react'
import { DashboardSkeleton, SectionSkeleton, Skeleton } from './components/Skeleton'
import LandingPage from './components/LandingPage'
import { adminPreviewRows, passengerManifest, previewRides } from './data/previewData'
import type { DriverTrip } from './data/previewData'
import { initialRoutes } from './data/routes'
import type { Route } from './data/routes'
import { isPreviewMode, platformConfigurationError, platformService } from './services/platform'
import type { BookingRecord, PaginatedResult } from './services/platform'
import { ensureStarterTransportRoutes, getTransportRoutes, saveTransportRoute } from './services/transportRoutes'
import { transportBookingService } from './services/transportBookings'
import { transportNotificationService } from './services/transportNotifications.ts'
import type { TransportNotification } from './services/transportNotifications.ts'
const SubscriptionScreen = lazy(() => import('./features/subscriptions/SubscriptionScreen'))
const PassengerPaymentHistory = lazy(() => import('./features/passenger/PassengerPaymentHistory.tsx'))
import type { SubscriptionSnapshot } from './features/subscriptions/SubscriptionScreen'
const DriverApplicationReview = lazy(() => import('./features/admin/DriverApplicationReview'))
const IdentityVerificationReview = lazy(() => import('./features/admin/IdentityVerificationReview'))
const AdminDashboard = lazy(() => import('./features/admin/AdminDashboard'))
const FleetManagement = lazy(() => import('./features/admin/FleetManagement'))
const DriverAssignedVehicle = lazy(() => import('./features/admin/FleetManagement').then((module) => ({ default: module.DriverAssignedVehicle })))
const ScheduledDepartureManagement = lazy(() => import('./features/admin/ScheduledDepartureManagement'))
const AdminPeopleDirectory = lazy(() => import('./features/admin/AdminPeopleDirectory.tsx'))
const StaffAccessManagement = lazy(() => import('./features/admin/StaffAccessManagement.tsx'))
const AdminSupportManagement = lazy(() => import('./features/admin/AdminSupportManagement.tsx'))
const AuditLogManagement = lazy(() => import('./features/admin/AuditLogManagement.tsx'))
const AdminReports = lazy(() => import('./features/admin/AdminReports.tsx'))
const AdminRefundManagement = lazy(() => import('./features/admin/AdminRefundManagement.tsx'))
const DriverTransportWorkspace = lazy(() => import('./features/driver/DriverTransportWorkspace'))
const PendingDriverOverview = lazy(() => import('./features/driver/PendingDriverOverview.tsx'))
const DriverRoutePreferences = lazy(() => import('./features/driver/DriverRoutePreferences.tsx'))
import type { DriverSection } from './features/driver/DriverTransportWorkspace'
import { canAccessWorkspacePath, isAccountRestricted } from './features/auth/access.ts'
import { useAuth } from './features/auth/authContext.ts'
import { sureSeatAuth } from './services/auth.ts'
import type { AuthSnapshot } from './services/auth.ts'
import { addRouteStop, formatGhs, getJourneyFare, getRemainingSchedule, getRoutePricingStatus, removeRouteStop, reorderRouteStop } from './utils/pricing'
import { openPaystack, requireCheckout, transportPaymentService } from './services/transportPayments.ts'
import { transportSubscriptionService } from './services/transportSubscriptions.ts'
import { toUserFacingError } from './services/userFacingErrors.ts'
import { supportRequestService } from './services/supportRequests.ts'
import './index.css'

type Workspace = 'Passenger' | 'Driver' | 'Admin'
const workspaceSignInPath: Record<Workspace, string> = {
  Passenger: '/passenger/login',
  Driver: '/driver/login',
  Admin: '/admin/login',
}
type AdminDepartment = 'operations' | 'support' | 'fleet' | 'finance' | 'insights'
type WorkspaceRoute = { workspace: Workspace; section: string } | null
type Booking = {
  id: string
  code: string
  route: string
  pickup: string
  dropoff: string
  date: string
  departure: string
  driver: string
  vehicle: string
  fare: number
  status: string
  journeyStatus: 'not_boarded' | 'boarded' | 'completion_requested' | 'completed'
  coveredBySubscription?: boolean
}

function getErrorMessage(error: unknown, fallback: string) {
  return toUserFacingError(error, fallback, 'application-action').message
}

function toBooking(record: BookingRecord, showPreviewData: boolean): Booking {
  return {
    id: record.id,
    code: record.bookingCode,
    route: record.routeName,
    pickup: record.pickup,
    dropoff: record.dropoff,
    date: record.travelDate,
    departure: record.departure,
    driver: record.driver,
    vehicle: record.vehicle,
    fare: record.totalFare,
    journeyStatus: record.journeyStatus ?? 'not_boarded',
    coveredBySubscription: Boolean(record.subscriptionId),
    status: record.status === 'pending_payment'
      ? showPreviewData && record.id.startsWith('PRE-') ? 'Preview hold · pending payment' : 'Pending payment'
      : record.status.replaceAll('_', ' '),
  }
}

const navigation: Record<Workspace, { label: string; icon: ReactNode }[]> = {
  Passenger: [
    { label: 'Home', icon: <Home /> }, { label: 'Booking', icon: <Ticket /> },
    { label: 'My Trips', icon: <CalendarDays /> }, { label: 'Payment history', icon: <CreditCard /> }, { label: 'My Subscription', icon: <Ticket /> },
  ],
  Driver: [
    { label: 'Overview', icon: <LayoutDashboard /> }, { label: 'Assigned Trips', icon: <CalendarDays /> }, { label: 'Boarding Gate', icon: <CheckCircle2 /> },
    { label: 'Active Trip', icon: <Navigation /> }, { label: 'Earnings', icon: <Wallet /> },
  ],
  Admin: [
    { label: 'Overview', icon: <LayoutDashboard /> }, { label: 'Bookings', icon: <Ticket /> },
    { label: 'Trips', icon: <CalendarDays /> }, { label: 'Drivers', icon: <BadgeCheck /> },
  ],
}

const moreNavigation: Record<Workspace, { label: string; icon: ReactNode }[]> = {
  Passenger: [
    { label: 'Live Tracking', icon: <Navigation /> }, { label: 'Profile & Verification', icon: <UserRound /> },
    { label: 'Notifications', icon: <Bell /> }, { label: 'Help & Support', icon: <CircleHelp /> },
  ],
  Driver: [
    { label: 'Passenger Manifest', icon: <FileCheck2 /> }, { label: 'Driver Profile', icon: <UserRound /> },
    { label: 'Notifications', icon: <Bell /> },
  ],
  Admin: [
    { label: 'Passengers', icon: <UserRound /> }, { label: 'Vehicles', icon: <Bus /> },
    { label: 'Routes', icon: <Navigation /> }, { label: 'Pickup points', icon: <MapPin /> },
    { label: 'Driver applications', icon: <FileCheck2 /> },
    { label: 'Payments', icon: <CreditCard /> }, { label: 'Refund requests', icon: <RotateCcw /> }, { label: 'Identity verification', icon: <FileCheck2 /> },
    { label: 'Support requests', icon: <Headphones /> },
    { label: 'Reports & analytics', icon: <FileCheck2 /> },
    { label: 'Audit logs', icon: <ShieldCheck /> },
    { label: 'Notifications', icon: <Bell /> }, { label: 'Platform settings', icon: <Settings /> },
    { label: 'Staff & access', icon: <ShieldCheck /> },
  ],
}

const mobilePrimaryNavigation: Record<Exclude<Workspace, 'Admin'>, { label: string; section: string; icon: ReactNode }[]> = {
  Passenger: [
    { label: 'Home', section: 'Home', icon: <Home /> },
    { label: 'Trips', section: 'My Trips', icon: <CalendarDays /> },
    { label: 'Plans', section: 'My Subscription', icon: <Ticket /> },
    { label: 'Account', section: 'Profile & Verification', icon: <UserRound /> },
  ],
  Driver: [
    { label: 'Home', section: 'Overview', icon: <Home /> },
    { label: 'Trips', section: 'Assigned Trips', icon: <CalendarDays /> },
    { label: 'Earnings', section: 'Earnings', icon: <Wallet /> },
    { label: 'Account', section: 'Driver Profile', icon: <UserRound /> },
  ],
}

const adminSections = ['Passengers', 'Drivers', 'Vehicles', 'Bookings', 'Payments'] as const
const adminDepartmentLabels: Record<AdminDepartment, string> = {
  operations: 'Operations',
  support: 'People & support',
  fleet: 'Fleet',
  finance: 'Finance',
  insights: 'Insights & access',
}
const adminDepartmentSections: Record<AdminDepartment, string[]> = {
  operations: ['Overview', 'Bookings', 'Trips', 'Routes', 'Pickup points'],
    support: ['Passengers', 'Drivers', 'Driver applications', 'Identity verification', 'Notifications', 'Support requests'],
    fleet: ['Vehicles'],
    finance: ['Payments', 'Refund requests'],
  insights: ['Reports & analytics', 'Audit logs', 'Platform settings', 'Staff & access'],
}
type AdminSection = (typeof adminSections)[number]
const adminRowKeys: Record<AdminSection, keyof typeof adminPreviewRows> = {
  Passengers: 'passengers',
  Drivers: 'drivers',
  Vehicles: 'vehicles',
  Bookings: 'bookings',
  Payments: 'payments',
}

function getWorkspaceRoute(pathname: string): WorkspaceRoute {
  const [base, sectionSlug, ...extraSegments] = pathname.split('/').filter(Boolean)
  const workspace = base?.toLowerCase() === 'passenger'
    ? 'Passenger'
    : base?.toLowerCase() === 'driver'
      ? 'Driver'
      : base?.toLowerCase() === 'admin'
        ? 'Admin'
        : null
  if (!workspace) return null
  const allItems = [...navigation[workspace], ...moreNavigation[workspace]]
  const matchedSection = allItems.find((item) => slugify(item.label) === sectionSlug)?.label
  if (extraSegments.length > 0 || (sectionSlug && !matchedSection)) return { workspace, section: 'Not Found' }
  const section = matchedSection
  return { workspace, section: section ?? (workspace === 'Passenger' ? 'Home' : 'Overview') }
}

function slugify(value: string) {
  return value.toLowerCase().replaceAll(' & ', '-').replaceAll(' ', '-')
}

function sectionPath(workspace: Workspace, section: string) {
  return `/${workspace.toLowerCase()}/${slugify(section)}`
}

function localDateString() {
  const date = new Date()
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 10)
}

function readStopIndexParam(key: 'pickup' | 'dropoff') {
  const value = new URLSearchParams(window.location.search).get(key)
  if (value === null || !/^\d+$/.test(value)) return null
  const index = Number(value)
  return Number.isSafeInteger(index) && index >= 0 ? index : null
}

function formatPackageLabel(period: NonNullable<SubscriptionSnapshot['subscription']>['period']) {
  return `${period[0].toUpperCase()}${period.slice(1)} subscription`
}

function PageTitle({ eyebrow, title, detail, action }: { eyebrow: string; title: string; detail: string; action?: ReactNode }) {
  return (
    <div className="page-title">
      <div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p className="muted">{detail}</p></div>
      {action}
    </div>
  )
}

function PreviewLabel() {
  return <span className="preview-label">PREVIEW DATA</span>
}

function EmptyState({ icon, title, detail, action }: { icon: ReactNode; title: string; detail: string; action?: ReactNode }) {
  return <div className="empty-state"><div className="empty-icon">{icon}</div><h3>{title}</h3><p>{detail}</p>{action}</div>
}

function StatCard({ label, value, note, icon }: { label: string; value: string; note: string; icon: ReactNode }) {
  return <div className="panel stat-card"><div className="stat-top"><span>{label}</span><span className="stat-icon">{icon}</span></div><strong>{value}</strong><small>{note}</small></div>
}

function NetworkStatusNotice() {
  return <div className="network-status-notice" role="status" aria-live="polite">
    <span aria-hidden="true" />You’re offline. Booking, boarding and payment updates need an internet connection.
  </div>
}

function App() {
  const { mode: authMode, snapshot: authSnapshot, signOut } = useAuth()
  const [isOnline, setIsOnline] = useState(() => navigator.onLine)
  const showPreviewData = authMode !== 'supabase' && isPreviewMode
  const [route, setDashboardRoute] = useState<WorkspaceRoute>(() => getWorkspaceRoute(window.location.pathname))
  const workspace = route?.workspace ?? null
  const section = route?.section ?? ''
  const [adminDepartment, setAdminDepartment] = useState<AdminDepartment>('operations')
  const [adminMenuOpen, setAdminMenuOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => localStorage.getItem('sureseat-theme') === 'dark' ? 'dark' : 'light')
  const [routes, setRoutes] = useState<Route[]>([])
  const [routesLoading, setRoutesLoading] = useState(true)
  const [routesError, setRoutesError] = useState(platformConfigurationError ?? '')
  const [routesReloadKey, setRoutesReloadKey] = useState(0)
  const [selectedRouteId, setSelectedRouteId] = useState(() => new URLSearchParams(window.location.search).get('route') ?? '')
  const [selectedPickupIndex, setSelectedPickupIndex] = useState<number | null>(() => readStopIndexParam('pickup'))
  const [selectedDropoffIndex, setSelectedDropoffIndex] = useState<number | null>(() => readStopIndexParam('dropoff'))
  const [travelDate, setTravelDate] = useState(() => {
    const value = new URLSearchParams(window.location.search).get('date') ?? ''
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''
  })
  const [departure, setDeparture] = useState<'Morning' | 'Evening'>(() => new URLSearchParams(window.location.search).get('departure') === 'Evening' ? 'Evening' : 'Morning')
  const [rides, setRides] = useState<typeof previewRides>([])
  const [rideLoading, setRideLoading] = useState(false)
  const [rideError, setRideError] = useState('')
  const [rideSearchVersion, setRideSearchVersion] = useState(0)
  const [pendingRide, setPendingRide] = useState<(typeof previewRides)[number] | null>(null)
  const [pendingBookingKey, setPendingBookingKey] = useState('')
  const [useSubscriptionEntitlement, setUseSubscriptionEntitlement] = useState(false)
  const [isCreatingBooking, setIsCreatingBooking] = useState(false)
  const [bookingError, setBookingError] = useState('')
  const [bookings, setBookings] = useState<Booking[]>([])
  const [bookingsLoading, setBookingsLoading] = useState(false)
  const [bookingsError, setBookingsError] = useState('')
  const [bookingsPage, setBookingsPage] = useState(1)
  const [bookingsHasMore, setBookingsHasMore] = useState(false)
  const [bookingsReloadKey, setBookingsReloadKey] = useState(0)
  const [paymentLock] = useState(() => {
    let pending = false
    return {
      acquire() {
        if (pending) return false
        pending = true
        return true
      },
      release() { pending = false },
    }
  })
  const [confirmedId,setConfirmedId]=useState('')
  const [paymentActionId, setPaymentActionId] = useState('')
  const [completionActionId, setCompletionActionId] = useState('')
  const [subscriptionSnapshot, setSubscriptionSnapshot] = useState<SubscriptionSnapshot>({ subscription: null, renewal: null, payments: [] })
  const [subscriptionReloadKey, setSubscriptionReloadKey] = useState(0)
  const [driverTrips, setDriverTrips] = useState<DriverTrip[]>([])
  const [driverTripsLoading, setDriverTripsLoading] = useState(false)
  const [driverTripsError, setDriverTripsError] = useState('')
  const [driverTripsReloadKey, setDriverTripsReloadKey] = useState(0)
  const [tripCodes, setTripCodes] = useState<Record<string, string>>({})
  const [activeTripId, setActiveTripId] = useState('')
  const [endTripRequested, setEndTripRequested] = useState(false)
  const [toast, setToast] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [routeForStops, setRouteForStops] = useState('')
  const [newStop, setNewStop] = useState('')
  const [newRouteName, setNewRouteName] = useState('')
  const [newRouteVia, setNewRouteVia] = useState('')
  const [routeSaving, setRouteSaving] = useState(false)
  const [readNotifications, setReadNotifications] = useState(false)
  const [transportNotifications, setTransportNotifications] = useState<TransportNotification[]>([])
  const [notificationsLoading, setNotificationsLoading] = useState(false)
  const [notificationsError, setNotificationsError] = useState('')
  const [notificationsReloadKey, setNotificationsReloadKey] = useState(0)
  const [markingNotificationsRead, setMarkingNotificationsRead] = useState(false)
  const [driverApplications, setDriverApplications] = useState<Record<string, string>>({})

  useEffect(() => {
    const updateConnection = () => setIsOnline(navigator.onLine)
    window.addEventListener('online', updateConnection)
    window.addEventListener('offline', updateConnection)
    return () => {
      window.removeEventListener('online', updateConnection)
      window.removeEventListener('offline', updateConnection)
    }
  }, [])

  const activeRoute = routes.find((route) => route.id === selectedRouteId)
  const pickup = selectedPickupIndex === null ? '' : activeRoute?.stops[selectedPickupIndex] ?? ''
  const dropoff = selectedDropoffIndex === null ? '' : activeRoute?.stops[selectedDropoffIndex] ?? ''
  const journeyFare = activeRoute && getRoutePricingStatus(activeRoute).valid
    ? activeRoute.standardFare ?? null
    : null
  const activeSubscription = subscriptionSnapshot.subscription
  const subscriptionMatchesSelection = Boolean(activeSubscription && activeRoute
    && activeSubscription.routeId === activeRoute.id
    && activeSubscription.pickupIndex === selectedPickupIndex
    && activeSubscription.dropoffIndex === selectedDropoffIndex
    && activeSubscription.serviceDates.includes(travelDate)
    && (activeSubscription.direction === 'both' || activeSubscription.direction.toLowerCase() === departure.toLowerCase())
    && ['active', 'scheduled'].includes(activeSubscription.status))
  const dropoffOptions = selectedPickupIndex === null || !activeRoute
    ? []
    : activeRoute.stops.map((stop, index) => ({ stop, index })).filter(({ index }) => index > selectedPickupIndex)
  const stopRoute = routes.find((route) => route.id === routeForStops)
  const activeTrip = driverTrips.find((trip) => trip.id === activeTripId)
  const accountRestricted = authMode === 'supabase' && authSnapshot
    ? isAccountRestricted(authSnapshot.profile)
    : false
  const starterRoutesNeedSetup = initialRoutes.some((starter) => {
    const configured = routes.find((item) => item.name.trim().toLowerCase() === starter.name.trim().toLowerCase()
      && item.via.trim().toLowerCase() === starter.via.trim().toLowerCase())
    return !configured?.stops.length
  })
  const navItems = navigation[workspace ?? 'Passenger'].filter((item) => (
    authMode !== 'supabase' || !authSnapshot || canAccessWorkspacePath(sectionPath(workspace ?? 'Passenger', item.label), authSnapshot)
  ))
  const moreItems = moreNavigation[workspace ?? 'Passenger'].filter((item) => (
    authMode !== 'supabase' || !authSnapshot || canAccessWorkspacePath(sectionPath(workspace ?? 'Passenger', item.label), authSnapshot)
  ))
  const allAdminItems = [...navItems, ...moreItems]
  const isPlatformAdmin = authSnapshot?.roles.includes('super_admin') ?? false
  const visibleAdminItems = workspace === 'Admin' && isPlatformAdmin
    ? allAdminItems.filter((item) => adminDepartmentSections[adminDepartment].includes(item.label))
    : allAdminItems
  const adminDashboardAccess = useMemo(() => ({
    roles: authSnapshot?.roles ?? [],
    permissions: authSnapshot?.permissions ?? [],
  }), [authSnapshot])
  const isMoreSection = moreItems.some((item) => item.label === section)
  const saveSubscriptionSnapshot = useCallback((snapshot: SubscriptionSnapshot) => {
    setSubscriptionSnapshot(snapshot)
  }, [])

  useEffect(() => {
    if (authMode !== 'supabase' || !authSnapshot?.user.id) return
    let cancelled = false
    void transportSubscriptionService.loadSnapshot().then((snapshot) => {
      if (!cancelled) setSubscriptionSnapshot(snapshot)
    }).catch((error: unknown) => {
      if (!cancelled) setToast(getErrorMessage(error, 'Subscription details could not be loaded.'))
    })
    return () => { cancelled = true }
  }, [authMode, authSnapshot?.user.id, subscriptionReloadKey])

  useEffect(() => {
    if (authMode !== 'supabase' || !authSnapshot?.user.id) return
    const original = window.location.href
    const payment = paymentReturn(new URL(original))
    if (payment?.kind !== 'subscription') return
    const { reference } = payment
    let cancelled = false
    void transportSubscriptionService.verify(reference).then((result) => {
      if (cancelled) return
      setToast(result?.status === 'succeeded' && ['active', 'scheduled'].includes(result.subscriptionStatus ?? '')
        ? 'Payment verified. Your subscription is active or scheduled.'
        : result?.status === 'review_required' ? 'Payment needs review. Keep your reference and do not pay again.'
        : result?.status === 'succeeded_unapplied'
          ? 'Payment was received after the purchase hold expired. Contact support to resolve it.'
          : result?.status === 'failed'
            ? 'Payment was not completed. Your subscription remains inactive.'
            : 'Payment is still being verified. Your subscription remains inactive until confirmation.')
      setSubscriptionReloadKey((key) => key + 1)
      clearPaymentReturn(original)
    }).catch((error: unknown) => {
      if (!cancelled) setToast(getErrorMessage(error, 'Payment could not be verified. Your subscription remains inactive.'))
    })
    return () => { cancelled = true }
  }, [authMode, authSnapshot?.user.id])

  useEffect(() => {
    const recipientUserId = authSnapshot?.user.id
    if (authMode !== 'supabase' || !recipientUserId) return
    let cancelled = false
    let firstLoad = true
    async function loadNotifications() {
      if (firstLoad) setNotificationsLoading(true)
      try {
        const rows = await transportNotificationService.listMine()
        if (!cancelled) {
          setTransportNotifications((current) => {
            const existing = new Map(current.map((notification) => [notification.id, notification]))
            for (const row of rows) existing.set(row.id, row)
            return [...existing.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt)).slice(0, 50)
          })
          setNotificationsError('')
        }
      } catch (error) {
        if (!cancelled) setNotificationsError(getErrorMessage(error, 'Notifications could not be loaded.'))
      } finally {
        firstLoad = false
        if (!cancelled) setNotificationsLoading(false)
      }
    }
    const unsubscribe = transportNotificationService.subscribeToMine(recipientUserId, (notification) => {
      if (cancelled) return
      setTransportNotifications((current) => [
        notification,
        ...current.filter((item) => item.id !== notification.id),
      ].slice(0, 50))
      setToast(`Trip update: ${notification.title}`)
    })
    void loadNotifications()
    const refreshTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadNotifications()
    }, 60_000)
    return () => {
      cancelled = true
      window.clearInterval(refreshTimer)
      unsubscribe()
    }
  }, [authMode, authSnapshot?.user.id, notificationsReloadKey])

  async function markTransportNotificationsRead() {
    setMarkingNotificationsRead(true)
    setNotificationsError('')
    try {
      await transportNotificationService.markAllRead()
      const readAt = new Date().toISOString()
      setTransportNotifications((current) => current.map((notification) => ({ ...notification, readAt: notification.readAt ?? readAt })))
    } catch (error) {
      setNotificationsError(getErrorMessage(error, 'Notifications could not be marked as read.'))
    } finally {
      setMarkingNotificationsRead(false)
    }
  }

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('sureseat-theme', theme)
  }, [theme])

  useEffect(() => {
    let cancelled = false
    async function loadRoutes() {
      setRoutesLoading(true)
      setRoutesError('')
      try {
        const loadedRoutes = authMode === 'supabase'
          ? await getTransportRoutes()
          : await platformService.getRoutes()
        if (cancelled) return
        setRoutes(loadedRoutes)
        setRouteForStops((current) => loadedRoutes.some((item) => item.id === current)
          ? current
          : loadedRoutes[0]?.id ?? '')
        setSelectedRouteId((current) => loadedRoutes.some((item) => item.id === current)
          ? current
          : loadedRoutes.find((item) => item.published && getRoutePricingStatus(item).valid)?.id ?? '')
      } catch (error) {
        if (!cancelled) {
          setRoutes([])
          setRouteForStops('')
          setSelectedRouteId('')
          setRoutesError(getErrorMessage(error, 'Routes could not be loaded.'))
        }
      } finally {
        if (!cancelled) {
          setRoutesLoading(false)
          setIsLoading(false)
        }
      }
    }
    void loadRoutes()
    return () => { cancelled = true }
  }, [authMode, routesReloadKey])

  useEffect(() => {
    if (workspace !== 'Driver' && !(workspace === 'Admin' && showPreviewData)) return
    let cancelled = false
    async function loadDriverTrips() {
      setDriverTripsLoading(true)
      setDriverTripsError('')
      try {
        const trips = await platformService.getDriverTrips()
        if (!cancelled) setDriverTrips(trips)
      } catch (error) {
        if (!cancelled) {
          setDriverTrips([])
          setDriverTripsError(getErrorMessage(error, 'Driver trips could not be loaded.'))
        }
      } finally {
        if (!cancelled) setDriverTripsLoading(false)
      }
    }
    void loadDriverTrips()
    return () => { cancelled = true }
  }, [driverTripsReloadKey, showPreviewData, workspace])

  useEffect(() => {
    if (workspace !== 'Passenger' || !['My Trips', 'Home'].includes(section)) return
    let cancelled = false
    async function loadBookings() {
      setBookingsLoading(true)
      setBookingsError('')
      if (section === 'Home') {
        setBookings([])
        setBookingsPage(1)
      }
      try {
        const page = section === 'Home' ? 1 : bookingsPage
        const result: PaginatedResult<BookingRecord> = authMode === 'supabase'
          ? await transportBookingService.listMine(page)
          : await platformService.getBookings(page)
        if (cancelled) return
        const loadedBookings = result.items.map((booking) => toBooking(booking, showPreviewData))
        setBookings((current) => page === 1
          ? loadedBookings
          : [...current.filter((booking) => !loadedBookings.some((loaded) => loaded.id === booking.id)), ...loadedBookings])
        setBookingsHasMore(result.hasMore)
      } catch (error) {
        if (!cancelled) {
          setBookingsError(getErrorMessage(error, 'Bookings could not be loaded.'))
        }
      } finally {
        if (!cancelled) setBookingsLoading(false)
      }
    }
    void loadBookings()
    return () => { cancelled = true }
  }, [authMode, authSnapshot?.user.id, bookingsPage, bookingsReloadKey, section, workspace, showPreviewData])

  useEffect(() => {
    if (authMode !== 'supabase' || !authSnapshot?.user.id) return
    const original = window.location.href
    const payment = paymentReturn(new URL(original))
    if (!payment || payment.kind === 'subscription') return
    if (payment.kind === 'redirect') {
      window.location.replace(payment.path)
      return
    }
    if (payment.kind === 'invalid') {
      const timer = window.setTimeout(() => setToast('Checkout returned without a valid reference. Check payment history before paying again.'), 0)
      return () => window.clearTimeout(timer)
    }
    let cancelled = false
    void transportPaymentService.verify({ reference: payment.reference }).then((result) => {
      if (cancelled) return
      clearPaymentReturn(original)
      setBookingsReloadKey((key) => key + 1)
      if (result.status === 'succeeded' && result.bookingStatus === 'confirmed') {setConfirmedId(result.bookingId??'');setToast('Payment verified and your booking is confirmed.')}
      else if (result.status === 'failed') setToast('Payment failed. Check My Trips before booking again.')
      else if (result.status === 'succeeded_unapplied' || result.status === 'review_required') {
        setToast('Payment was received but needs support review. Your booking is not confirmed yet.')
      } else setToast('Payment is still processing. Use Check payment in My Trips to refresh its status.')
    }).catch((error: unknown) => {
      if (!cancelled) setToast(getErrorMessage(error, 'Payment could not be verified yet. Check again in My Trips.'))
    })
    return () => { cancelled = true }
  }, [authMode, authSnapshot?.user.id])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 3500)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (workspace !== 'Passenger' || section !== 'Booking') return

    const route = routes.find((candidate) => candidate.id === selectedRouteId)
    const isSearchReady = route?.published === true
      && !!route && getRoutePricingStatus(route).valid
      && selectedPickupIndex !== null
      && selectedDropoffIndex !== null
      && selectedDropoffIndex > selectedPickupIndex
      && !!travelDate && travelDate >= localDateString()
      && getJourneyFare(route, selectedPickupIndex, selectedDropoffIndex) !== null

    if (!isSearchReady || !route) return

    let cancelled = false
    const timer = window.setTimeout(async () => {
      if (cancelled) return
      setRideLoading(true)
      try {
        const request = {
          routeId: route.id,
          travelDate,
          departure,
          pickupIndex: selectedPickupIndex!,
          dropoffIndex: selectedDropoffIndex!,
        }
        const results = authMode === 'supabase'
          ? await transportBookingService.search(request)
          : await platformService.getRides(request)
        if (!cancelled) setRides(results)
      } catch (error) {
        if (!cancelled) {
          setRideError(error instanceof Error ? error.message : 'Available rides could not be loaded.')
          setRides([])
        }
      } finally {
        if (!cancelled) setRideLoading(false)
      }
    }, 350)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [authMode, departure, rideSearchVersion, routes, section, selectedDropoffIndex, selectedPickupIndex, selectedRouteId, travelDate, workspace])

  function navigate(next: string) {
    if (!workspace) return
    if (accountRestricted && workspace === 'Passenger' && next === 'Booking') {
      setToast('Bookings are unavailable while identity verification is restricted. You can still review your account and contact support.')
      return
    }
    if (authMode === 'supabase' && authSnapshot
      && !canAccessWorkspacePath(sectionPath(workspace, next), authSnapshot)) {
      setToast(workspace === 'Driver' && authSnapshot.driverApplicationStatus === 'pending'
        ? 'This feature will become available after your driver application has been approved.'
        : 'Your account does not have permission to open that section.')
      return
    }
    if (next !== 'Booking') {
      setRideLoading(false)
      setRides([])
    }
    window.history.pushState({}, '', sectionPath(workspace, next))
    setDashboardRoute({ workspace, section: next })
    if (next === 'My Trips') setBookingsPage(1)
    setMoreOpen(false)
    setAdminMenuOpen(false)
    setSearch('')
  }

  function switchAdminDepartment(value: AdminDepartment) {
    setAdminDepartment(value)
    const nextSection = adminDepartmentSections[value].find((candidate) => allAdminItems.some((item) => item.label === candidate))
    if (nextSection) navigate(nextSection)
  }

  async function handleSignOut() {
    try {
      await signOut()
      setTransportNotifications([])
      window.location.assign(workspaceSignInPath[workspace ?? 'Passenger'])
    } catch (error) {
      setToast(getErrorMessage(error, 'Could not sign out. Please try again.'))
    }
  }

  useEffect(() => {
    const handlePopState = () => {
      const nextRoute = getWorkspaceRoute(window.location.pathname)
      setDashboardRoute(nextRoute)
      if (nextRoute?.section !== 'Booking') {
        setRides([])
        setRideLoading(false)
      }
      setMoreOpen(false)
      setAdminMenuOpen(false)
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  function selectDepartureWindow(value: 'Morning' | 'Evening') {
    setDeparture(value)
    setRides([])
    setRideLoading(Boolean(dropoff && travelDate))
    setRideError('')
    setPendingRide(null)
    setPendingBookingKey('')
    setBookingError('')
  }

  function setRoute(value: string) {
    setSelectedRouteId(value)
    setSelectedPickupIndex(null)
    setSelectedDropoffIndex(null)
    setRides([])
    setRideLoading(false)
    setRideError('')
  }

  function setPickupPoint(value: string) {
    setSelectedPickupIndex(value === '' ? null : Number(value))
    setSelectedDropoffIndex(null)
    setRides([])
    setRideLoading(false)
  }

  function bookRide(ride: (typeof previewRides)[number]) {
    setPendingRide(ride)
    setPendingBookingKey(window.crypto.randomUUID())
    setBookingError('')
    setUseSubscriptionEntitlement(false)
  }

  async function confirmBooking() {
    if (isCreatingBooking) return
    if (!pendingRide || !activeRoute || journeyFare === null || !pickup || !dropoff
      || selectedPickupIndex === null || selectedDropoffIndex === null || !travelDate) {
      setToast('Choose a valid, priced route and destination before confirming the booking.')
      return
    }
    setIsCreatingBooking(true)
    setBookingError('')
    try {
      const request = {
        idempotencyKey: pendingBookingKey || window.crypto.randomUUID(),
        routeId: activeRoute.id,
        travelDate,
        departure,
        pickupIndex: selectedPickupIndex,
        dropoffIndex: selectedDropoffIndex,
        rideId: pendingRide.id,
      }
      if (authMode === 'supabase' && !useSubscriptionEntitlement) await requireCheckout()
      const booking = authMode === 'supabase'
        ? useSubscriptionEntitlement && subscriptionSnapshot.subscription
          ? await transportBookingService.createSubscriptionBooking(request, subscriptionSnapshot.subscription.id)
          : await transportBookingService.createHold(request)
        : await platformService.createBooking(request)
      const bookingWithDriver = authMode === 'supabase' ? { ...booking, driver: pendingRide.driver, coveredBySubscription: useSubscriptionEntitlement } : booking
      setBookings((current) => [toBooking(bookingWithDriver, showPreviewData), ...current.filter((item) => item.id !== booking.id)])
      setPendingRide(null)
      setPendingBookingKey('')
      setBookingsPage(1)
      navigate('My Trips')
      if (authMode === 'supabase' && !useSubscriptionEntitlement) {
        setToast('Your seat is held. Opening secure Paystack checkout…')
        await startTransportPayment(toBooking(bookingWithDriver, showPreviewData))
      } else if (authMode === 'supabase') {
        setToast('Your subscription entitlement was verified and one journey was reserved. Your boarding pass is ready in My Trips.')
        setSubscriptionReloadKey((key) => key + 1)
      } else {
        setToast('Preview booking hold created. It is not confirmed, and no payment was taken.')
      }
    } catch (error) {
      setBookingError(getErrorMessage(error, 'Booking could not be created. Please try again.'))
    } finally {
      setIsCreatingBooking(false)
    }
  }

  async function startTransportPayment(booking: Booking) {
    if (authMode !== 'supabase' || booking.status !== 'Pending payment' || paymentActionId || !paymentLock.acquire()) return
    setPaymentActionId(booking.id)
    try {
      const result = await transportPaymentService.initialize(booking.id)
      if (result?.authorizationUrl) {
        openPaystack(result.authorizationUrl)
        return
      }
      if (result?.status === 'succeeded') {
        setConfirmedId(booking.id)
        setToast('Payment was verified. Refreshing your trips.')
        setBookingsReloadKey((key) => key + 1)
      } else if (result?.status === 'failed') {
        setToast('Paystack reports this attempt failed. Do not retry it; wait for the hold to expire, then create a new booking.')
      } else {
        setToast('Payment setup is being checked. Do not start another payment; refresh My Trips shortly.')
      }
    } catch (error) {
      setToast(getErrorMessage(error, 'Checkout could not be opened. The booking remains unconfirmed.'))
    } finally {
      paymentLock.release()
      setPaymentActionId('')
    }
  }

  async function checkTransportPayment(booking: Booking) {
    if (authMode !== 'supabase' || paymentActionId || !paymentLock.acquire()) return
    setPaymentActionId(booking.id)
    try {
      const result = await transportPaymentService.verify({ bookingId: booking.id })
      setBookingsReloadKey((key) => key + 1)
      if (result.status === 'succeeded' && result.bookingStatus === 'confirmed') {setConfirmedId(result.bookingId??'');setToast('Payment verified and your booking is confirmed.')}
      else if (result.status === 'succeeded_unapplied' || result.status === 'review_required') {
        setToast('Payment was received but needs support review. Your booking is not confirmed yet.')
      } else if (result.status === 'failed') {
        setToast('Paystack reports this attempt failed. Wait for the hold to expire before making another booking.')
      } else if (result.status === 'not_started') {
        setToast('No payment has been started for this booking yet. Choose Pay with Paystack to begin.')
      } else setToast('Paystack has not confirmed this payment yet. You can check again shortly.')
    } catch (error) {
      setToast(getErrorMessage(error, 'Payment status could not be checked.'))
    } finally {
      paymentLock.release()
      setPaymentActionId('')
    }
  }

  async function requestJourneyCompletion(booking: Booking) {
    setCompletionActionId(booking.id)
    try {
      await transportBookingService.requestJourneyCompletion(booking.id)
      setToast('Journey completion requested. Your driver will confirm after you are off the vehicle.')
      setBookingsReloadKey((key) => key + 1)
    } catch (error) {
      setToast(getErrorMessage(error, 'Could not send the journey completion request.'))
    } finally {
      setCompletionActionId('')
    }
  }

  function startTrip(trip: DriverTrip) {
    if (!showPreviewData) {
      setToast('Trip start is not connected in API mode.')
      return
    }
    if ((tripCodes[trip.id] ?? '').trim().toUpperCase() !== trip.code) {
      setToast('That booking code does not match. Check the passenger manifest and try again.')
      return
    }
    setDriverTrips((current) => current.map((item) => item.id === trip.id ? { ...item, status: 'In progress' } : item))
    setActiveTripId(trip.id)
    setEndTripRequested(false)
    setToast('Trip started in preview mode.')
    navigate('Active Trip')
  }

  function finishTrip() {
    if (!showPreviewData) {
      setToast('Trip completion is not connected in API mode.')
      return
    }
    if (!activeTrip) return
    setDriverTrips((current) => current.map((item) => item.id === activeTrip.id ? { ...item, status: 'Completed' } : item))
    setActiveTripId('')
    setEndTripRequested(false)
    setToast('Trip marked complete in preview mode.')
  }

  function addStop(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = newStop.trim()
    if (!value || !stopRoute) return
    setRoutes((current) => current.map((route) => route.id === stopRoute.id ? addRouteStop(route, value) : route))
    setNewStop('')
    setToast('Stop added. Save the route after checking the stop order.')
  }

  function addRoute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = newRouteName.trim()
    if (!value) return
    const id = `draft-route-${Date.now()}`
    setRoutes((current) => [...current, { id, name: value, via: newRouteVia.trim(), stops: [], standardFare: null, published: false }])
    setNewRouteName('')
    setNewRouteVia('')
    setRouteForStops(id)
    setToast('Draft route added. Configure its stops and standard fare, then save it.')
  }

  function updateRouteDetails(routeId: string, key: 'name' | 'via', value: string) {
    setRoutes((current) => current.map((route) => route.id === routeId
      ? { ...route, [key]: value, published: false }
      : route))
  }

  function moveStop(index: number, direction: -1 | 1) {
    if (!stopRoute) return
    const nextIndex = index + direction
    if (nextIndex < 0 || nextIndex >= stopRoute.stops.length) return
    setRoutes((current) => current.map((route) => route.id === stopRoute.id ? reorderRouteStop(route, index, direction) : route))
  }

  function updateStandardFare(routeId: string, rawValue: string) {
    const value = rawValue === '' ? null : Number(rawValue)
    const fare = value !== null && Number.isFinite(value) && value >= 0
      && Math.abs(value * 100 - Math.round(value * 100)) < 1e-7
      ? value
      : null
    setRoutes((current) => current.map((route) => route.id === routeId ? { ...route, standardFare: fare, published: false } : route))
  }

  async function saveRoute(routeId: string, publish: boolean) {
    const route = routes.find((candidate) => candidate.id === routeId)
    if (!route || (publish && !getRoutePricingStatus(route).valid)) {
      setToast('This route needs at least two stops and one standard fare greater than zero before it can be published.')
      return
    }
    if (route.name.trim().length < 2 || !route.via.trim()) {
      setToast('Enter a route name and via description before saving.')
      return
    }
    if (authMode !== 'supabase' && !showPreviewData) {
      setToast('Route management writes are not connected for the configured API service.')
      return
    }
    setRouteSaving(true)
    try {
      const savedId = authMode === 'supabase'
        ? await saveTransportRoute({ ...route, publish })
        : route.id
      setRoutes((current) => current.map((candidate) => candidate.id === routeId
        ? { ...candidate, id: savedId, published: publish }
        : candidate))
      setRouteForStops((current) => current === routeId ? savedId : current)
      setSelectedRouteId((current) => current === routeId ? savedId : current)
      setToast(publish ? 'Route saved and published.' : showPreviewData
        ? 'Draft saved in this preview session.'
        : 'Route draft saved.')
    } catch (error) {
      setToast(getErrorMessage(error, 'Route could not be saved.'))
    } finally {
      setRouteSaving(false)
    }
  }

  async function loadSuppliedRoutes() {
    if (authMode !== 'supabase' || routeSaving) return
    setRouteSaving(true)
    try {
      const result = await ensureStarterTransportRoutes()
      setRoutes(result.routes)
      const selected = result.routes.find((route) => route.name.trim().toLowerCase() === initialRoutes[0].name.trim().toLowerCase()
        && route.via.trim().toLowerCase() === initialRoutes[0].via.trim().toLowerCase())
      setRouteForStops(selected?.id ?? result.routes[0]?.id ?? '')
      setToast(result.addedCount
        ? `Added ${result.addedCount} supplied route draft${result.addedCount === 1 ? '' : 's'} with the stop order you provided. Set each standard route fare before publishing.`
        : 'The supplied routes are already configured. Set their standard fares before publishing.')
    } catch (error) {
      setToast(getErrorMessage(error, 'Could not load the supplied route drafts. Check your route management permission and try again.'))
    } finally {
      setRouteSaving(false)
    }
  }

  function removeStop(index: number) {
    if (!stopRoute) return
    setRoutes((current) => current.map((route) => route.id === stopRoute.id ? removeRouteStop(route, index) : route))
  }

  const filteredRows = useMemo(() => {
    if (!adminSections.includes(section as AdminSection)) return []
    const rows = adminPreviewRows[adminRowKeys[section as AdminSection]]
    return rows.filter((row) => row.join(' ').toLowerCase().includes(search.toLowerCase()))
  }, [search, section])

  function renderBookingForm() {
    const availableRoutes = routes.filter((route) => route.published && getRoutePricingStatus(route).valid)
    if (routesError) {
      return <EmptyState icon={<CircleHelp />} title="Routes could not be loaded" detail={routesError} action={<button className="button button-secondary" onClick={() => setRoutesReloadKey((key) => key + 1)}>Retry</button>} />
    }
    if (!availableRoutes.length) {
      return <EmptyState icon={<MapPin />} title="Routes aren’t open for booking yet" detail="An administrator is setting fares and publishing the available routes. Please check back soon." />
    }
    return (
      <>
        <form className="panel booking-panel" onSubmit={(event) => event.preventDefault()}>
          <div className="panel-heading"><div><p className="eyebrow">BOOKING · STEP BY STEP</p><h2>Plan your trip</h2><p className="muted">Choose a route first. No seat numbers are assigned; sit anywhere in your vehicle.</p></div><span className="stat-icon"><Navigation /></span></div>
          <div className="step-list"><span className="step-active">1 <b>Route</b></span><span className={activeRoute ? 'step-active' : ''}>2 <b>Pickup</b></span><span className={pickup ? 'step-active' : ''}>3 <b>Drop-off</b></span><span className={travelDate ? 'step-active' : ''}>4 <b>Travel</b></span></div>
          <div className="form-grid">
            <label className="field full-field">Available route
              <select value={selectedRouteId} required onChange={(event) => setRoute(event.target.value)}>
                <option value="">Select a published route</option>{availableRoutes.map((route) => <option key={route.id} value={route.id}>{route.name} via {route.via}</option>)}
              </select>
            </label>
            {activeRoute && <label className="field">Pickup point
              <select value={selectedPickupIndex === null ? '' : String(selectedPickupIndex)} required onChange={(event) => setPickupPoint(event.target.value)}>
                <option value="">Choose where to board</option>{activeRoute.stops.map((stop, index) => <option key={`${stop}-${index}`} value={index}>{stop}</option>)}
              </select>
            </label>}
            {pickup && <label className="field">Drop-off point
              <select required value={selectedDropoffIndex === null ? '' : String(selectedDropoffIndex)} onChange={(event) => {
                setSelectedDropoffIndex(event.target.value === '' ? null : Number(event.target.value))
                setRides([])
                setRideLoading(Boolean(event.target.value && travelDate))
                setRideError('')
              }}>
                <option value="">Choose your destination</option>{dropoffOptions.map(({ stop, index }) => <option key={`${stop}-${index}`} value={index}>{stop}</option>)}
              </select>
              <small>Only stops after your pickup are shown.</small>
            </label>}
            {dropoff && <label className="field">Travel date
              <input type="date" min={localDateString()} value={travelDate} required onChange={(event) => {
                setTravelDate(event.target.value)
                setRides([])
                setRideLoading(Boolean(event.target.value && dropoff))
                setRideError('')
              }} />
            </label>}
            {dropoff && <fieldset className="field departure-field"><legend>Choose a time</legend><div className="choice-row">
              {(['Morning', 'Evening'] as const).map((time) => <label className={`choice ${departure === time ? 'selected' : ''}`} key={time}>
                <input type="radio" name="departure" value={time} checked={departure === time} onChange={() => selectDepartureWindow(time)} />
                <span className="choice-label"><strong>{time === 'Morning' ? <><Sun size={17} /> Morning</> : <><Moon size={17} /> Evening</>}</strong>
                  <small>{time === 'Morning' ? 'Before 12 noon' : '12 noon onward'}</small></span>
              </label>)}
            </div></fieldset>}
          </div>
          <div className="booking-fare-preview" aria-live="polite">
            <span>Standard route fare</span>
            <strong>{journeyFare === null ? 'Select a valid route and destination' : formatGhs(journeyFare)}</strong>
          </div>
          <p className="preview-note">{authMode !== 'supabase' && showPreviewData
            ? 'Available sample rides load automatically when your route, stops, travel date and departure are selected. No ride is real or confirmed.'
            : 'Available rides are provided by the connected service. Booking confirmation and payment status are shown separately.'}</p>
        </form>
        {dropoff && travelDate && <section className="ride-list" aria-live="polite" aria-busy={rideLoading}>
          <div className="ride-results-heading"><div><p className="eyebrow">{authMode !== 'supabase' && showPreviewData ? 'SAMPLE SCHEDULE' : 'LIVE SCHEDULE'}</p><h2>{departure} departures</h2>
            <p className="muted">{travelDate} · {pickup} to {dropoff}</p></div>
            {!rideError && <span className="ride-count">{rideLoading ? 'Searching…' : `${rides.length} ${rides.length === 1 ? 'ride' : 'rides'}`}</span>}
          </div>
          {rideLoading ? <div className="card-list">{[1, 2].map((item) => <article className="panel ride-loading-card" key={item}><Skeleton className="skeleton-heading" /><Skeleton className="skeleton-line" /><Skeleton className="skeleton-line" /></article>)}</div>
            : rideError ? <EmptyState icon={<CircleHelp />} title="Rides could not be loaded" detail={rideError} action={<button className="button button-secondary" onClick={() => setRideSearchVersion((version) => version + 1)}>Retry search</button>} />
              : rides.length ? rides.map((ride) => <article className="panel ride-card" key={ride.id}>
            <div className="ride-main"><span className="ride-icon"><Bus /></span><div><h3>{ride.vehicle}</h3><p>Driver: {ride.driver}{authMode !== 'supabase' && showPreviewData && <PreviewLabel />}</p></div></div>
            <div className="ride-details"><span><Clock3 />{ride.departure}</span><span><MapPin />Pickup: {pickup}</span><span><MapPin />Drop-off: {dropoff}</span><span><UserRound />{ride.seats}{authMode !== 'supabase' && showPreviewData ? ' sample seats' : ' seats'}</span><strong>{ride.fare === undefined ? journeyFare === null ? 'Fare unavailable' : formatGhs(journeyFare) : formatGhs(ride.fare)}{authMode !== 'supabase' && showPreviewData && <small> preview fare</small>}</strong></div>
            <button type="button" className="button button-primary" onClick={() => bookRide(ride)}>Select ride <ArrowRight size={16} /></button>
          </article>)
              : <EmptyState icon={<Bus />} title={`No ${departure.toLowerCase()} rides found`} detail={authMode === 'supabase'
                ? `No driver is online for ${departure.toLowerCase()} on this route and date, and operations has not scheduled a departure. Drivers with an approved owner-vehicle application can go online for this route and daypart.`
                : `There are no preview rides for ${departure.toLowerCase()} on this route and date. Try the other departure window.`} action={<button type="button" className="button button-secondary" onClick={() => selectDepartureWindow(departure === 'Morning' ? 'Evening' : 'Morning')}>Check {departure === 'Morning' ? 'evening' : 'morning'} rides</button>} />}
        </section>}
      </>
    )
  }

  function renderPassenger() {
    switch (section) {
      case 'Booking':
        return <><PageTitle eyebrow="PASSENGER · BOOKING" title="Book a ride" detail="Route-first booking keeps your pickup and destination in the right order." />{isLoading || routesLoading ? <SectionSkeleton variant="booking" /> : renderBookingForm()}</>
      case 'My Trips':
        return <><PageTitle eyebrow="PASSENGER · TRAVEL" title="My trips" detail="Your confirmed and completed journeys appear here." action={authMode === 'supabase' ? <button className="button button-secondary" type="button" disabled={bookingsLoading} onClick={() => setBookingsReloadKey((key) => key + 1)}><RotateCcw size={16} />Refresh trips</button> : undefined} />
          {isLoading || bookingsLoading ? <SectionSkeleton variant="trips" />
            : bookingsError ? <EmptyState icon={<CircleHelp />} title="Trips could not be loaded" detail={bookingsError} action={<button className="button button-secondary" onClick={() => setBookingsReloadKey((key) => key + 1)}>Retry</button>} />
              : bookings.length ? <div className="card-list">{bookings.map((booking) => <article className="panel trip-card" key={booking.id}>{confirmedId===booking.id && booking.status==='confirmed' && <section className="paid-banner" role="status"><strong>✓ Booking confirmed</strong><p>Paid · {formatGhs(booking.fare)} · Your place is reserved.</p><button className="button button-secondary" onClick={()=>navigate('Payment history')}>View receipts</button> <button className="button button-secondary" onClick={()=>setConfirmedId('')}>Back to My Trips</button></section>}<div className="trip-card-top"><span className="stat-icon"><Ticket /></span><span className="status-pill">{booking.status}</span></div><h2>{booking.route}</h2><p className="muted">{booking.date} · {booking.departure}</p><div className="route-points"><span>{booking.pickup}</span><ArrowRight /><span>{booking.dropoff}</span></div><div className="trip-meta"><span>Booking code <b>{booking.code}</b></span><span>{booking.vehicle} · {booking.driver}</span><b>{booking.coveredBySubscription ? 'Subscription covered' : `${formatGhs(booking.fare)} ${authMode !== 'supabase' && showPreviewData ? 'preview fare' : ''}`}</b></div>
                {authMode === 'supabase' && booking.status === 'Pending payment' && <div className="trip-payment-actions"><p className="muted">This seat is held temporarily. Paystack must verify payment before this booking is confirmed.</p><div className="button-row"><button className="button button-primary" disabled={Boolean(paymentActionId)} onClick={() => void startTransportPayment(booking)}><CreditCard />{paymentActionId === booking.id ? 'Opening secure checkout…' : 'Pay with Paystack'}</button><button className="button button-secondary" disabled={Boolean(paymentActionId)} onClick={() => void checkTransportPayment(booking)}>{paymentActionId === booking.id ? 'Checking…' : 'Check payment'}</button></div></div>}
                {authMode === 'supabase' && booking.status === 'confirmed' && <PassengerBoardingPass booking={booking} />}
                {authMode === 'supabase' && booking.status === 'confirmed' && booking.journeyStatus === 'boarded' && <div className="trip-payment-actions"><p className="muted">After you have left the vehicle at your destination, request journey completion for your driver to confirm.</p><button className="button button-secondary" type="button" disabled={Boolean(completionActionId)} onClick={() => void requestJourneyCompletion(booking)}>{completionActionId === booking.id ? 'Sending request…' : 'End Trip'}</button></div>}
                {authMode === 'supabase' && booking.journeyStatus === 'completion_requested' && <p className="preview-note">Journey completion requested. Waiting for your driver to confirm.</p>}
                {authMode === 'supabase' && booking.journeyStatus === 'completed' && <p className="preview-note">Journey completed.</p>}
              </article>)}
                {bookingsHasMore && <button className="button button-secondary" disabled={bookingsLoading} onClick={() => setBookingsPage((page) => page + 1)}>Load more trips</button>}
              </div>
              : <EmptyState icon={<Ticket />} title="No trips booked yet" detail={authMode !== 'supabase' && showPreviewData ? 'Your next sample trip will appear here after you create a preview booking hold.' : 'Your bookings will appear here after you make a booking.'} action={<button className="button button-primary" onClick={() => navigate('Booking')}>Book your first trip</button>} />}
        </>
      case 'My Subscription':
        return <SubscriptionScreen key={`${subscriptionReloadKey}:${JSON.stringify(subscriptionSnapshot)}`} routes={routes} initialSnapshot={subscriptionSnapshot} onSnapshotChange={saveSubscriptionSnapshot} onToast={setToast} allowChanges={!accountRestricted} isPreviewMode={showPreviewData} />
      case 'Payment history':
        return authMode === 'supabase' ? <PassengerPaymentHistory /> : <><PageTitle eyebrow="PASSENGER · PAYMENTS" title="Payment history" detail="Preview payment history is not stored." /><EmptyState icon={<CreditCard />} title="No saved payments" detail="Sign in with a connected SureSeat account to see payment history." /></>
      case 'Live Tracking':
        return showPreviewData
          ? <><PageTitle eyebrow="PASSENGER · LIVE TRACKING" title="Track your ride" detail="Location updates are not connected in this preview." />
          <div className="panel tracking-panel"><div className="tracking-map"><div className="map-road road-one" /><div className="map-road road-two" /><div className="map-route"><span /><i /><i /><i /><b /></div><div className="map-caption"><Navigation />Preview route map</div></div><p className="preview-note">Map and vehicle position are illustrative only. Live driver location requires the future platform backend and device permissions.</p>{bookings[0] && <div className="tracking-summary"><strong>{bookings[0].route}</strong><span>{bookings[0].pickup} → {bookings[0].dropoff}</span><span className="status-pill">Booking {bookings[0].code}</span></div>}</div>
          </>
          : <><PageTitle eyebrow="PASSENGER · LIVE TRACKING" title="Track your ride" detail="Live vehicle location is not connected to the platform." /><EmptyState icon={<Navigation />} title="Live tracking unavailable" detail="No location source is connected, so no illustrative map is shown as a live position." /></>
      case 'Profile & Verification':
        return isLoading ? <><PageTitle eyebrow="PASSENGER · ACCOUNT" title="Profile & verification" detail="Manage your personal information and identity verification." /><SectionSkeleton variant="profile" /></> : <ProfileScreen toast={setToast} authSnapshot={authSnapshot} />
      case 'Notifications':
        return <><PageTitle eyebrow={`${workspace?.toUpperCase() ?? 'PASSENGER'} · UPDATES`} title="Notifications" detail="Important booking and trip updates, all in one place." action={authMode === 'supabase' ? undefined : <button className="button button-secondary" onClick={() => { setReadNotifications(true); setToast('Notifications marked as read.') }}>Mark all read</button>} />
          {authMode === 'supabase'
            ? <>
              <div className="button-row"><button className="button button-secondary" type="button" disabled={notificationsLoading} onClick={() => setNotificationsReloadKey((key) => key + 1)}><RotateCcw size={16} />Refresh updates</button><button className="button button-secondary" type="button" disabled={markingNotificationsRead || notificationsLoading || !transportNotifications.some((item) => !item.readAt)} onClick={() => void markTransportNotificationsRead()}>{markingNotificationsRead ? 'Marking…' : 'Mark all read'}</button></div>
              {notificationsError && <p className="fleet-feedback fleet-error" role="alert">{notificationsError}</p>}
              {notificationsLoading ? <SectionSkeleton variant="trips" /> : transportNotifications.length
                ? <div className="card-list">{transportNotifications.map((notification) => <article className="panel notification-card" key={notification.id}><span className="stat-icon"><Bell /></span><div><strong>{notification.title}</strong><p>{notification.message}</p><small className="muted">{new Date(notification.createdAt).toLocaleString()} · {notification.readAt ? 'Read' : 'Unread'}</small></div></article>)}</div>
                : <EmptyState icon={<Bell />} title="No trip updates yet" detail="Payment, boarding, departure, and journey updates will appear here." />}
            </>
            : showPreviewData
            ? <div className="card-list">{(readNotifications ? [] : ['Your SureSeat preview workspace is ready.', 'Route-first booking is available to try.']).map((message, index) => <div className="panel notification-card" key={message}><span className="stat-icon"><Bell /></span><div><strong>{message}</strong><p className="muted">{index ? 'Booking · Just now' : 'Account · Just now'}</p><PreviewLabel /></div></div>)}
              {readNotifications && <EmptyState icon={<CheckCircle2 />} title="You are all caught up" detail="New trip and account updates will appear here." />}</div>
            : <EmptyState icon={<Bell />} title="Live notifications are not connected" detail="Preview notices are hidden in authenticated mode." />}
        </>
      case 'Help & Support':
        return <><PageTitle eyebrow="PASSENGER · HELP" title="How can we help?" detail="Send a question to the SureSeat support team." /><SupportForm toast={setToast} authMode={authMode} userId={authSnapshot?.user.id ?? ''} /></>
      default:
        return <PassengerHome navigate={navigate} booking={bookings[0] ?? null} subscription={subscriptionSnapshot.subscription} routes={routes} showPreviewData={showPreviewData} passengerName={authSnapshot?.profile.full_name || 'Commuter'} bookingsLoading={bookingsLoading} bookingsError={bookingsError} onRetryBookings={() => setBookingsReloadKey((key) => key + 1)} selectedRouteId={selectedRouteId} selectedPickupIndex={selectedPickupIndex} selectedDropoffIndex={selectedDropoffIndex} travelDate={travelDate} departure={departure} onRouteChange={setRoute} onPickupChange={setPickupPoint} onDropoffChange={(value) => setSelectedDropoffIndex(value === '' ? null : Number(value))} onTravelDateChange={setTravelDate} onDepartureChange={selectDepartureWindow} />
    }
  }

  function renderDriver() {
    if (authMode === 'supabase' && authSnapshot?.driverApplicationStatus === 'pending') {
      if (section === 'Overview') return <PendingDriverOverview driverName={authSnapshot.profile.full_name ?? ''} onNavigate={navigate} />
      if (section === 'Notifications') return <><PageTitle eyebrow="DRIVER · UPDATES" title="Application notifications" detail="Application review decisions and account updates." /><div className="button-row"><button className="button button-secondary" type="button" disabled={notificationsLoading} onClick={() => setNotificationsReloadKey((key) => key + 1)}><RotateCcw size={16} />Refresh updates</button><button className="button button-secondary" type="button" disabled={markingNotificationsRead || notificationsLoading || !transportNotifications.some((item) => !item.readAt)} onClick={() => void markTransportNotificationsRead()}>{markingNotificationsRead ? 'Marking…' : 'Mark all read'}</button></div>{notificationsError && <p className="fleet-feedback fleet-error" role="alert">{notificationsError}</p>}{transportNotifications.length ? <div className="card-list">{transportNotifications.map((notification) => <article className="panel notification-card" key={notification.id}><span className="stat-icon"><Bell /></span><div><strong>{notification.title}</strong><p>{notification.message}</p><small className="muted">{new Date(notification.createdAt).toLocaleString()}</small></div></article>)}</div> : <EmptyState icon={<Bell />} title="No application updates yet" detail="We’ll notify you here when an administrator reviews your application." />}</>
      return <><PageTitle eyebrow="DRIVER · APPROVAL REQUIRED" title={section} detail="Your Driver workspace remains available while the application is reviewed." /><div className="panel"><h2>This feature will become available after your driver application has been approved.</h2><p className="muted">Your application is pending review. Active departures, passenger manifests, Boarding Gate operations and trip controls remain locked. You can still view your application dashboard and notifications.</p><button className="button button-primary" type="button" onClick={() => navigate('Overview')}>Return to application dashboard</button></div></>
    }
    if (authMode === 'supabase' && ['Overview', 'Assigned Trips', 'Passenger Manifest', 'Active Trip', 'Boarding Gate'].includes(section)) {
      return <DriverTransportWorkspace restricted={authSnapshot?.profile.account_status === 'restricted'} section={section as DriverSection} onNavigate={navigate} />
    }
    switch (section) {
      case 'Assigned Trips':
        return <><PageTitle eyebrow="DRIVER · SCHEDULE" title="Assigned trips" detail="Enter the booking code from a passenger manifest to start the assigned trip." />
          {isLoading || driverTripsLoading ? <SectionSkeleton variant="trips" />
            : driverTripsError ? <EmptyState icon={<CircleHelp />} title="Trips could not be loaded" detail={driverTripsError} action={<button className="button button-secondary" onClick={() => setDriverTripsReloadKey((key) => key + 1)}>Retry</button>} />
              : <div className="card-list">{driverTrips.filter((trip) => trip.status === 'Assigned').map((trip) => <article className="panel assigned-trip" key={trip.id}><div className="section-heading"><div><h2>{trip.route}</h2><p className="muted">{trip.date} · {trip.departure}</p></div><span className="status-pill">{trip.status}</span></div><div className="trip-meta"><span>{trip.passengers} passengers</span><span>Trip code <b>{trip.code}</b></span></div>{showPreviewData && <label className="field">Passenger booking code<input value={tripCodes[trip.id] ?? ''} placeholder="e.g. SS-2401" onChange={(event) => setTripCodes((current) => ({ ...current, [trip.id]: event.target.value }))} /></label>}<button className="button button-primary" disabled={!showPreviewData} onClick={() => startTrip(trip)}>{showPreviewData ? 'Verify code & start trip' : 'Trip start not connected'} <ArrowRight size={16} /></button></article>)}
                {!driverTrips.some((trip) => trip.status === 'Assigned') && <EmptyState icon={<CheckCircle2 />} title="No assigned trips waiting" detail="Your upcoming assignments will appear here." />}
                {!showPreviewData && <p className="preview-note">Trip start and completion are read-only until their API actions and server-side authorization are connected.</p>}
              </div>}
        </>
      case 'Passenger Manifest':
        return showPreviewData
          ? <><PageTitle eyebrow="DRIVER · PASSENGERS" title="Passenger manifest" detail="Sample passenger names and pickup points for today's assigned trip." />{isLoading ? <SectionSkeleton variant="table" /> : <div className="panel"><div className="table-scroll"><table><thead><tr><th>Passenger</th><th>Pickup point</th><th>Booking code</th><th>Confirmation</th></tr></thead><tbody>{passengerManifest.map((person) => <tr key={person.code + person.name}><td>{person.name}</td><td>{person.pickup}</td><td><strong>{person.code}</strong></td><td><span className="status-pill">Preview confirmed</span></td></tr>)}</tbody></table></div><p className="preview-note">Manifest details are example data and are not linked to passengers.</p></div>}</>
          : <><PageTitle eyebrow="DRIVER · PASSENGERS" title="Passenger manifest" detail="Passenger manifest data is not connected to the driver service." /><EmptyState icon={<FileCheck2 />} title="Manifest unavailable" detail="Sample passenger names are hidden in authenticated mode." /></>
      case 'Active Trip':
        return <><PageTitle eyebrow="DRIVER · TRIP CONTROL" title="Active trip" detail="Passengers can request an end to their journey. Confirm completion when they are safely off-board." />
          {activeTrip ? <div className="panel active-trip-card"><span className="status-pill status-live">{showPreviewData ? 'Trip in progress · Preview' : 'Trip in progress'}</span><h2>{activeTrip.route}</h2><p>{activeTrip.date} · {activeTrip.departure} · {activeTrip.passengers}{showPreviewData ? ' sample passengers' : ' passengers'}</p>{showPreviewData ? <><div className={`end-request ${endTripRequested ? 'requested' : ''}`}><div><strong>{endTripRequested ? 'Passenger end-trip request received' : 'Passenger journey completion'}</strong><p>{endTripRequested ? 'Confirm after the passenger has left the vehicle.' : 'The passenger can request that their journey ends.'}</p></div>{endTripRequested && <Bell />}</div><div className="button-row"><button className="button button-secondary" onClick={() => { setEndTripRequested(true); setToast('End-trip request sent to the driver workspace.') }}>Simulate passenger request</button><button className="button button-primary" disabled={!endTripRequested} onClick={finishTrip}><Check size={17} />Confirm trip completion</button></div></> : <p className="preview-note">Passenger end-trip requests and trip completion controls are not connected.</p>}</div>
            : <EmptyState icon={<Navigation />} title="No active trip" detail="Start one of your assigned trips after verifying its booking code." action={<button className="button button-primary" onClick={() => navigate('Assigned Trips')}>View assigned trips</button>} />}
          </>
      case 'Earnings':
        return showPreviewData
          ? <><PageTitle eyebrow="DRIVER · PAYOUTS" title="Earnings" detail="Sample earnings overview. Real trip settlements are not connected." /><div className="stats-grid"><StatCard label="This week" value="GH₵ 840" note="Preview total" icon={<Wallet />} /><StatCard label="Completed trips" value="24" note="Sample records" icon={<CheckCircle2 />} /><StatCard label="Next payout" value="Pending" note="Payout setup required" icon={<Clock3 />} /></div><div className="panel"><div className="panel-heading"><h2>Recent earnings</h2><PreviewLabel /></div><div className="table-scroll"><table><thead><tr><th>Date</th><th>Route</th><th>Amount</th><th>Status</th></tr></thead><tbody><tr><td>Sample · Nov 8</td><td>Nungua → Circle</td><td>GH₵ 210</td><td>Preview only</td></tr><tr><td>Sample · Nov 7</td><td>Tema → Circle</td><td>GH₵ 175</td><td>Preview only</td></tr></tbody></table></div></div></>
          : <><PageTitle eyebrow="DRIVER · PAYOUTS" title="Earnings" detail="Trip settlement and payout reporting are not connected." /><EmptyState icon={<Wallet />} title="Earnings unavailable" detail="No live earnings or payout source is connected. No sample totals are shown." /></>
      case 'Notifications':
        return <><PageTitle eyebrow="DRIVER · UPDATES" title="Notifications" detail="Booking, boarding, and trip updates for your assigned departures." />
          {authMode === 'supabase'
            ? <><div className="button-row"><button className="button button-secondary" type="button" disabled={notificationsLoading} onClick={() => setNotificationsReloadKey((key) => key + 1)}><RotateCcw size={16} />Refresh updates</button><button className="button button-secondary" type="button" disabled={markingNotificationsRead || notificationsLoading || !transportNotifications.some((item) => !item.readAt)} onClick={() => void markTransportNotificationsRead()}>{markingNotificationsRead ? 'Marking…' : 'Mark all read'}</button></div>
              {notificationsError && <p className="fleet-feedback fleet-error" role="alert">{notificationsError}</p>}
              {notificationsLoading ? <SectionSkeleton variant="trips" /> : transportNotifications.length
                ? <div className="card-list">{transportNotifications.map((notification) => <article className="panel notification-card" key={notification.id}><span className="stat-icon"><Bell /></span><div><strong>{notification.title}</strong><p>{notification.message}</p><small className="muted">{new Date(notification.createdAt).toLocaleString()} · {notification.readAt ? 'Read' : 'Unread'}</small></div></article>)}</div>
                : <EmptyState icon={<Bell />} title="No driver updates yet" detail="Boarding and trip notifications will appear here." />}</>
            : showPreviewData
              ? <div className="card-list"><article className="panel notification-card"><span className="stat-icon"><Bell /></span><div><strong>Your driver preview workspace is ready.</strong><p className="muted">Driver operations · Preview</p><PreviewLabel /></div></article></div>
              : <EmptyState icon={<Bell />} title="Notifications unavailable" detail="No live notification source is connected." />}
        </>
      case 'Driver Profile':
        return isLoading ? <><PageTitle eyebrow="DRIVER · ACCOUNT" title="Driver profile & vehicle" detail="Review your approved driver account, route and availability." /><SectionSkeleton variant="profile" /></> : <DriverProfile showPreviewData={showPreviewData} authSnapshot={authSnapshot} />
      default:
        return <><PageTitle eyebrow="DRIVER WORKSPACE" title={showPreviewData ? 'Driver overview · Preview' : 'Driver overview'} detail="Your assigned trips and vehicle status." /><div className="stats-grid">{isLoading ? <DashboardSkeleton /> : <><StatCard label="Trips today" value={String(driverTrips.filter((trip) => trip.status !== 'Completed').length)} note={showPreviewData ? 'Assigned sample trips' : 'From connected trip service'} icon={<Bus />} /><StatCard label="Passengers" value={showPreviewData ? '39' : 'Not connected'} note={showPreviewData ? "Across today's sample trips" : 'Passenger totals are unavailable'} icon={<UserRound />} /><StatCard label="Verification" value={showPreviewData ? 'Approved · Preview' : authSnapshot?.driverApplicationStatus ?? 'Unavailable'} note={showPreviewData ? 'Preview status' : 'Driver application status'} icon={<ShieldCheck />} /></>}</div>{showPreviewData ? <div className="panel panel-action"><div><h2>Next assigned trip · Preview</h2><p className="muted">Nungua → Circle via Beach Road · 6:30 AM</p><span className="preview-note">Use a passenger booking code to start this sample trip.</span></div><button className="button button-primary" onClick={() => navigate('Assigned Trips')}>Open assigned trips <ArrowRight size={16} /></button></div> : driverTrips.find((trip) => trip.status === 'Assigned') ? <div className="panel panel-action"><div><h2>Next assigned trip</h2><p className="muted">{driverTrips.find((trip) => trip.status === 'Assigned')?.route} · {driverTrips.find((trip) => trip.status === 'Assigned')?.date}</p><span className="preview-note">Trip control actions depend on the connected API.</span></div><button className="button button-primary" onClick={() => navigate('Assigned Trips')}>Open assigned trips <ArrowRight size={16} /></button></div> : <div className="panel"><p className="muted">No upcoming trip data is available.</p></div>}{showPreviewData ? <div className="panel"><div className="panel-heading"><h2>Before you drive</h2><span className="status-pill">Preview verification</span></div><div className="check-list"><p><CheckCircle2 /> Driver photograph <span>On file · Preview</span></p><p><CheckCircle2 /> Ghana Card <span>Verified · Preview</span></p><p><CheckCircle2 /> Driver licence <span>Verified · Preview</span></p><p><Clock3 /> Vehicle insurance <span>Sample expires 30 Dec</span></p></div></div> : <DriverAssignedVehicle />}</>
    }
  }

  function renderAdmin() {
    if (section === 'Support requests') {
      return authMode === 'supabase' && authSnapshot
        ? <AdminSupportManagement currentUserId={authSnapshot.user.id} />
        : <><PageTitle eyebrow="ADMIN · SUPPORT" title="Support requests" detail="Passenger support cases are available in connected staff mode." /><EmptyState icon={<Headphones />} title="Support management unavailable" detail="Connect to the authenticated support service to review cases." /></>
    }
    if (section === 'Passengers' || section === 'Drivers') {
      if (authMode !== 'supabase') return <><PageTitle eyebrow="ADMIN · PEOPLE" title={`${section} directory`} detail="Account details are available when the authenticated database is connected." /><EmptyState icon={<UserRound />} title="Directory unavailable in preview" detail="No sample personal records are shown here." /></>
      const isSuperAdmin = authSnapshot?.roles.includes('super_admin') ?? false
      const canSupportPeople = isSuperAdmin || authSnapshot?.permissions.includes('support.manage') === true
      return <AdminPeopleDirectory
        role={section === 'Drivers' ? 'driver' : 'passenger'}
        onReviewDrivers={() => navigate('Driver applications')}
        canEdit={canSupportPeople}
        canResetPassword={canSupportPeople}
        canReadIdentityDocuments={isSuperAdmin || authSnapshot?.permissions.includes('verification.review') === true}
        canReadDriverDocuments={isSuperAdmin || authSnapshot?.permissions.includes('drivers.approve') === true}
      />
    }
    if (section === 'Staff & access') {
      return authMode === 'supabase'
        ? <StaffAccessManagement />
        : <><PageTitle eyebrow="ADMIN · ACCESS CONTROL" title="Staff & departments" detail="Staff invitations and permission management require authenticated Supabase mode." /><EmptyState icon={<ShieldCheck />} title="Access management unavailable in preview" detail="No sample staff accounts or invitations are shown." /></>
    }
    if (section === 'Vehicles') {
      if (authMode === 'supabase' && authSnapshot
        && !canAccessWorkspacePath(sectionPath('Admin', 'Vehicles'), authSnapshot)) {
        return <><PageTitle eyebrow="ADMIN · FLEET" title="Vehicle & fleet management" detail="Fleet access is permission controlled." /><EmptyState icon={<ShieldCheck />} title="Permission required" detail="Your account does not have the vehicles.manage permission." /></>
      }
      return <FleetManagement isSupabaseMode={authMode === 'supabase'} />
    }
    if (section === 'Driver applications') {
      if (authMode !== 'supabase') {
        return <><PageTitle eyebrow="ADMIN · DRIVER ONBOARDING" title="Driver applications" detail="Secure Driver application review is available only in authenticated Supabase mode." /><EmptyState icon={<ShieldCheck />} title="Review centre unavailable in preview" detail="No sample Driver documents are shown or processed in preview mode." /></>
      }
      return <><PageTitle eyebrow="ADMIN · DRIVER ONBOARDING" title="Driver applications" detail="Review all five private onboarding documents before recording a decision." /><DriverApplicationReview /></>
    }

    if (section === 'Identity verification') {
      if (authMode !== 'supabase') {
        return <><PageTitle eyebrow="ADMIN · IDENTITY & ACCESS" title="Identity verification" detail="Secure document review is available only in authenticated Supabase mode." /><EmptyState icon={<ShieldCheck />} title="Review centre unavailable in preview" detail="No sample identity documents are shown or processed in preview mode." /></>
      }
      return <><PageTitle eyebrow="ADMIN · IDENTITY & ACCESS" title="Identity verification" detail="Review Ghana Card submissions using private documents and audited decisions." /><IdentityVerificationReview /></>
    }

    if (adminSections.includes(section as AdminSection)) {
      if (!showPreviewData) return <><PageTitle eyebrow={`ADMIN · ${section.toUpperCase()}`} title={`${section} management`} detail={`Manage ${section.toLowerCase()} when its administration tools are available.`} /><EmptyState icon={<CircleHelp />} title={`${section} tools are not available yet`} detail="This workspace does not have connected management tools for this section. No sample records are shown." /></>
      if (isLoading) return <><PageTitle eyebrow={`ADMIN · ${section.toUpperCase()}`} title={`${section} management`} detail="Review sample management records." /><SectionSkeleton variant="table" /></>
      const columnNames: Record<AdminSection, string[]> = {
        Passengers: ['Passenger', 'Email', 'Verification'],
        Drivers: ['Driver', 'Vehicle', 'Application status'],
        Vehicles: ['Registration', 'Vehicle type', 'Status'],
        Bookings: ['Booking code', 'Passenger', 'Route', 'Status'],
        Payments: ['Payment ID', 'Booking', 'Amount', 'Status'],
      }
      return <><PageTitle eyebrow={`ADMIN · ${section.toUpperCase()}`} title={`${section} management`} detail={`Review and manage ${section.toLowerCase()} using clearly labeled sample records.`} action={<div className="search-field"><Search /><input aria-label={`Search ${section}`} placeholder="Search records" value={search} onChange={(event) => setSearch(event.target.value)} /></div>} /><div className="panel"><div className="panel-heading"><h2>{filteredRows.length} sample records</h2><PreviewLabel /></div><div className="table-scroll"><table><thead><tr>{columnNames[section as AdminSection].map((heading) => <th key={heading}>{heading}</th>)}{section === 'Drivers' && <th>Review action</th>}</tr></thead><tbody>{filteredRows.map((row) => { const original = adminPreviewRows[adminRowKeys[section as AdminSection]].indexOf(row); const status = driverApplications[String(original)] ?? row[row.length - 1]; return <tr key={row[0]}>{row.slice(0, -1).map((cell) => <td key={cell}>{cell}</td>)}<td><span className="status-pill">{status}</span></td>{section === 'Drivers' && <td><div className="button-row compact"><button className="button button-secondary" onClick={() => { setDriverApplications((current) => ({ ...current, [original]: 'Approved · Preview' })); setToast('Sample driver application approved in preview.') }}>Approve</button><button className="button button-danger" onClick={() => { setDriverApplications((current) => ({ ...current, [original]: 'Rejected · Preview' })); setToast('Sample driver application rejected in preview.') }}>Reject</button></div></td>}</tr>})}</tbody></table>{!filteredRows.length && <EmptyState icon={<Search />} title="No matching records" detail="Try changing your search." />}</div><p className="preview-note">Sample management records only. Changes are not saved to a live platform.</p></div></>
    }

    const stopRoutePricingStatus = stopRoute ? getRoutePricingStatus(stopRoute) : null

    switch (section) {
      case 'Routes':
        if (!stopRoute || !stopRoutePricingStatus) return <><PageTitle eyebrow="ADMIN · ROUTES & PRICING" title="Routes and standard fares" detail="Set one fare for every passenger travelling on a route, then manage its ordered pickup and drop-off stops." />{authMode === 'supabase' && starterRoutesNeedSetup && <div className="panel panel-action"><div><h2>Load the supplied routes</h2><p className="muted">Adds the Tema → Circle and Nungua → Circle stop lists as drafts. Their previous illustrative prices are not copied.</p></div><button className="button button-primary" type="button" disabled={routeSaving || routesLoading || !!routesError} onClick={() => void loadSuppliedRoutes()}>{routeSaving ? 'Adding route drafts…' : 'Add supplied routes'}</button></div>}<form className="panel inline-form" onSubmit={addRoute}><label className="field">Route name<input value={newRouteName} onChange={(event) => setNewRouteName(event.target.value)} placeholder="e.g. Madina → Circle" required /></label><label className="field">Via<input value={newRouteVia} onChange={(event) => setNewRouteVia(event.target.value)} placeholder="e.g. Atomic Junction" required /></label><button className="button button-primary"><Plus />Create route draft</button></form>{routesLoading ? <SectionSkeleton variant="table" /> : routesError ? <EmptyState icon={<MapPin />} title="Routes could not be loaded" detail={routesError} action={<button className="button button-secondary" onClick={() => setRoutesReloadKey((key) => key + 1)}>Retry</button>} /> : <EmptyState icon={<MapPin />} title="No routes configured" detail="Add a supplied route or create a draft. Set its standard fare and ordered stops before publishing it." />}</>
        if (authMode !== 'supabase' && !showPreviewData) return <><PageTitle eyebrow="ADMIN · ROUTES & PRICING" title="Routes and standard fares" detail="Review route information and standard fares." /><div className="panel"><p className="preview-note">Route editing and publishing are not available for the current connection.</p><div className="table-scroll"><table><thead><tr><th>Route</th><th>Via</th><th>Stops</th><th>Standard fare</th></tr></thead><tbody>{routes.map((item) => <tr key={item.id}><td>{item.name}</td><td>{item.via}</td><td>{item.stops.length}</td><td>{item.standardFare === null || item.standardFare === undefined ? 'Not set' : formatGhs(item.standardFare)}</td></tr>)}</tbody></table></div></div></>
        return <>
          <PageTitle eyebrow="ADMIN · ROUTES & PRICING" title="Routes and standard fares" detail="Set one fare for the route. Passengers pay the same amount whichever valid pickup and drop-off stops they select." />
          {authMode === 'supabase' && starterRoutesNeedSetup && <div className="panel panel-action"><div><h2>Load the routes you provided</h2><p className="muted">Adds missing route stop lists as drafts only. You’ll enter the approved fares before publishing.</p></div><button className="button button-secondary" type="button" disabled={routeSaving} onClick={() => void loadSuppliedRoutes()}>{routeSaving ? 'Adding route drafts…' : 'Add supplied routes'}</button></div>}
          <form className="panel inline-form" onSubmit={addRoute}>
            <label className="field">New route name<input value={newRouteName} onChange={(event) => setNewRouteName(event.target.value)} placeholder="e.g. Madina → Circle" required /></label>
            <label className="field">Via<input value={newRouteVia} onChange={(event) => setNewRouteVia(event.target.value)} placeholder="e.g. Atomic Junction" required /></label>
            <button className="button button-primary"><Plus />Add route</button>
          </form>
          <div className="panel route-editor">
            <label className="field">Choose route
              <select value={routeForStops} onChange={(event) => setRouteForStops(event.target.value)}>
                {routes.map((route) => <option key={route.id} value={route.id}>{route.name} · {route.via}</option>)}
              </select>
            </label>
            <div className="route-pricing-summary">
              <div><p className="eyebrow">ROUTE FARE</p><h2>{stopRoute.name}</h2><p className="muted">{stopRoute.stops.length} ordered pickup and drop-off stops</p></div>
              <span className={`status-pill ${stopRoutePricingStatus.valid ? 'pricing-valid' : 'pricing-invalid'}`}>{stopRoute.published && stopRoutePricingStatus.valid ? 'Published' : stopRoutePricingStatus.valid ? 'Valid · unpublished' : 'Pricing incomplete'}</span>
            </div>
            <div className="form-grid route-target-grid">
              <label className="field">Route name
                <input value={stopRoute.name} onChange={(event) => updateRouteDetails(stopRoute.id, 'name', event.target.value)} required />
              </label>
              <label className="field">Via
                <input value={stopRoute.via} onChange={(event) => updateRouteDetails(stopRoute.id, 'via', event.target.value)} required />
              </label>
            </div>
            <div className="form-grid route-target-grid">
              <label className="field">Standard one-way route fare (GH₵)
                <input type="number" min="0.01" step="0.01" value={stopRoute.standardFare ?? ''} aria-invalid={!getRoutePricingStatus(stopRoute).valid && stopRoute.standardFare !== null} onChange={(event) => updateStandardFare(stopRoute.id, event.target.value)} placeholder="Enter approved fare" />
                <small>Every passenger pays this amount regardless of their pickup and drop-off stops.</small>
              </label>
              <div className="route-validation-totals"><span>Passenger fare <strong>{stopRoutePricingStatus.standardFare === null ? 'Not set' : formatGhs(stopRoutePricingStatus.standardFare)}</strong></span><span className="route-validation-message">{stopRoutePricingStatus.message}</span></div>
            </div>
            {!stopRoute.stops.length && <EmptyState icon={<MapPin />} title="No stops configured" detail="Add ordered pickup and drop-off stops before publishing." action={<button className="button button-secondary" onClick={() => navigate('Pickup points')}>Add stops</button>} />}
            <div className="route-pricing-actions">
              <div className="button-row">
                <button className="button button-secondary" type="button" disabled={routeSaving} onClick={() => void saveRoute(stopRoute.id, false)}>{routeSaving ? 'Saving…' : 'Save draft'}</button>
                <button className="button button-primary" type="button" disabled={!stopRoutePricingStatus.valid || routeSaving} onClick={() => void saveRoute(stopRoute.id, true)}>{routeSaving ? 'Saving…' : stopRoute.published ? 'Save and publish' : 'Save and publish route'}</button>
              </div>
            </div>
            <p className="preview-note">The route must have at least two stops and a standard fare before it can be published. Saving requires the routes.manage permission and is recorded in the audit log.</p>
          </div>
        </>
      case 'Pickup points':
        if (!stopRoute) return <><PageTitle eyebrow="ADMIN · NETWORK" title="Pickup point management" detail="Manage ordered route stops." />{routesLoading ? <SectionSkeleton variant="table" /> : <EmptyState icon={<MapPin />} title={routesError ? 'Routes could not be loaded' : 'No routes available'} detail={routesError || 'Routes will appear here when the route service has data.'} action={routesError ? <button className="button button-secondary" onClick={() => setRoutesReloadKey((key) => key + 1)}>Retry</button> : undefined} />}</>
        if (authMode !== 'supabase' && !showPreviewData) return <><PageTitle eyebrow="ADMIN · NETWORK" title="Pickup point management" detail="Published route information is read-only in API mode." /><div className="panel"><p className="preview-note">Adding, removing, and reordering stops requires the connected admin route service.</p><div className="stop-list">{stopRoute.stops.map((stop, index) => <div className="stop-row" key={`${stop}-${index}`}><span className="stop-index">{index + 1}</span><strong>{stop}</strong></div>)}</div></div></>
        return <><PageTitle eyebrow="ADMIN · NETWORK" title="Pickup point management" detail="Add, remove and reorder boarding and drop-off stops. Changes take effect when you save the route." /><div className="panel"><label className="field">Choose route<select value={routeForStops} onChange={(event) => setRouteForStops(event.target.value)}>{routes.map((route) => <option key={route.id} value={route.id}>{route.name} · {route.via}</option>)}</select></label><form className="inline-form" onSubmit={addStop}><label className="field">New stop<input value={newStop} onChange={(event) => setNewStop(event.target.value)} required placeholder="Enter pickup point" /></label><button className="button button-primary"><Plus />Add stop</button></form><div className="stop-list">{stopRoute.stops.map((stop, index) => <div className="stop-row" key={`${stop}-${index}`}><span className="stop-index">{index + 1}</span><strong>{stop}</strong><div><button className="icon-button" aria-label={`Move ${stop} up`} disabled={index === 0} onClick={() => moveStop(index, -1)}><ArrowUp /></button><button className="icon-button" aria-label={`Move ${stop} down`} disabled={index === stopRoute.stops.length - 1} onClick={() => moveStop(index, 1)}><ArrowDown /></button><button className="icon-button danger-icon" aria-label={`Remove ${stop}`} onClick={() => removeStop(index)}><X /></button></div></div>)}</div><div className="button-row"><button className="button button-secondary" onClick={() => void saveRoute(stopRoute.id, false)} disabled={routeSaving}>{routeSaving ? 'Saving…' : 'Save route draft'}</button><button className="button button-secondary" onClick={() => navigate('Routes')}>Review standard fare</button></div></div></>
      case 'Trips':
        if (authMode === 'supabase') return <ScheduledDepartureManagement onNavigate={navigate} />
        if (!showPreviewData) return <><PageTitle eyebrow="ADMIN · OPERATIONS" title="Trip monitoring" detail="Authorized admin trip reporting is not connected." /><EmptyState icon={<CalendarDays />} title="No live trip feed available" detail="The current API exposes driver-scoped trip records, not an authorized Admin trip feed. No driver-specific data is shown here." /></>
        return <><PageTitle eyebrow="ADMIN · OPERATIONS" title="Trip monitoring" detail="Preview trip data. These are sample records, not live operations." />{driverTripsError ? <EmptyState icon={<CircleHelp />} title="Trips could not be loaded" detail={driverTripsError} action={<button className="button button-secondary" onClick={() => setDriverTripsReloadKey((key) => key + 1)}>Retry</button>} /> : driverTrips.length ? <div className="panel"><div className="table-scroll"><table><thead><tr><th>Trip</th><th>Route</th><th>Departure</th><th>Passengers</th><th>Status</th></tr></thead><tbody>{driverTrips.map((trip) => <tr key={trip.id}><td>{trip.code}</td><td>{trip.route}</td><td>{trip.date} · {trip.departure}</td><td>{trip.passengers} · sample</td><td><span className="status-pill">{trip.status}</span></td></tr>)}</tbody></table></div><p className="preview-note">All trip entries and passenger counts are sample data.</p></div> : <EmptyState icon={<CalendarDays />} title="No sample trip records available" detail="No preview trips are currently configured." />}</>
      case 'Reports & analytics':
        if (authMode === 'supabase') return <AdminReports canReadReports={Boolean(authSnapshot?.roles.includes('super_admin') || authSnapshot?.permissions.some((permission) => ['reports.read', 'passengers.read', 'drivers.read', 'drivers.approve', 'bookings.read', 'subscriptions.read', 'support.manage', 'staff.manage', 'audit.read'].includes(permission)))} />
        return showPreviewData
          ? <><PageTitle eyebrow="ADMIN · INSIGHTS" title="Reports & analytics" detail="Preview-only indicators. These are illustrative and are not live reporting." /><div className="stats-grid"><StatCard label="Bookings this month" value="1,284" note="Illustrative sample" icon={<Ticket />} /><StatCard label="Completed journeys" value="962" note="Illustrative sample" icon={<CheckCircle2 />} /><StatCard label="Gross payment volume" value="GH₵ 36,520" note="Illustrative sample" icon={<CreditCard />} /></div><div className="panel"><div className="panel-heading"><h2>Platform activity</h2><PreviewLabel /></div><div className="report-bars">{[['Bookings', 78], ['Completed trips', 61], ['Driver onboarding', 42], ['Payment settlement', 68]].map(([label, percent]) => <div className="report-bar" key={label}><span>{label}</span><div><i style={{ width: `${percent}%` }} /></div><b>{percent}%</b></div>)}</div></div></>
          : <><PageTitle eyebrow="ADMIN · INSIGHTS" title="Reports & analytics" detail="Reporting is not connected to an authorized analytics source." /><EmptyState icon={<FileCheck2 />} title="No live reports available" detail="Bookings, trip, payment, and subscription reporting endpoints are not present in the current schema. No sample totals are shown." /></>
      case 'Audit logs':
        return authMode === 'supabase' ? <AuditLogManagement /> : <><PageTitle eyebrow="ADMIN · GOVERNANCE" title="Audit logs" detail="Live audit records require a connected authorized account." /><EmptyState icon={<ShieldCheck />} title="Audit log unavailable" detail="Connect Supabase authentication and the audit.read permission to access audit records." /></>
      case 'Refund requests':
        return authMode === 'supabase' ? <AdminRefundManagement /> : <><PageTitle eyebrow="ADMIN · FINANCE" title="Refund requests" detail="Refund management requires an authorized account." /><EmptyState icon={<CreditCard />} title="Refunds unavailable in preview" detail="No simulated refund requests are shown." /></>
      case 'Notifications':
        return showPreviewData
          ? <><PageTitle eyebrow="ADMIN · PLATFORM" title="Platform notifications" detail="Sample operational messages for the preview workspace." action={<button className="button button-secondary" onClick={() => { setReadNotifications(true); setToast('Preview notifications marked as read.') }}>Mark all read</button>} />{readNotifications ? <EmptyState icon={<CheckCircle2 />} title="No sample notifications" detail="You are up to date in this preview session." /> : <div className="card-list"><div className="panel notification-card"><Bell /><div><strong>New driver application needs review</strong><p className="muted">Sample application</p><PreviewLabel /></div></div><div className="panel notification-card"><ShieldCheck /><div><strong>Sample vehicle insurance review</strong><p className="muted">Sample record</p><PreviewLabel /></div></div></div>}</>
          : <><PageTitle eyebrow="ADMIN · PLATFORM" title="Platform notifications" detail="Live notification delivery is not connected." /><EmptyState icon={<Bell />} title="No live notifications available" detail="Sample notifications are hidden in authenticated mode." /></>
      case 'Platform settings':
      return <><PageTitle eyebrow="ADMIN · PLATFORM" title="Platform settings" detail="Manage display preferences and review how this workspace is connected." /><div className="panel settings-list"><div><span><strong>Appearance</strong><small>Choose the display theme for all workspaces.</small></span><button className="button button-secondary" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? <Moon /> : <Sun />}{theme === 'light' ? 'Dark mode' : 'Light mode'}</button></div><div><span><strong>Authentication</strong><small>Access is controlled by your signed-in account and assigned permissions.</small></span><span className="status-pill">{authMode === 'supabase' ? 'Connected' : 'Preview'}</span></div><div><span><strong>Data provider</strong><small>{authMode === 'supabase' ? 'Routes and transport bookings use the SureSeat database.' : 'Preview records are isolated from live services.'}</small></span>{showPreviewData ? <PreviewLabel /> : <span className="status-pill">{authMode === 'supabase' ? 'Supabase' : 'Unavailable'}</span>}</div></div></>
      default:
        return <AdminDashboard
          access={adminDashboardAccess}
          isPreviewMode={showPreviewData}
          isSupabaseMode={authMode === 'supabase'}
          shortcuts={[...navigation.Admin, ...moreNavigation.Admin]
            .filter((item) => item.label !== 'Overview' && (authMode !== 'supabase' || !authSnapshot || canAccessWorkspacePath(sectionPath('Admin', item.label), authSnapshot)))
            .map((item) => ({ ...item, onClick: () => navigate(item.label) }))}
        />
    }
  }

  const activeTripCount = driverTrips.filter((trip) => trip.status === 'In progress').length

  if (!workspace && window.location.pathname !== '/') return <>{!isOnline && <NetworkStatusNotice />}<main className="entry-page"><div className="entry-content"><p className="eyebrow">SURESEAT</p><h1>Page not found</h1><p className="entry-detail">Page not found.</p><a className="button button-primary" href="/">Return to home</a></div></main></>

  if (!workspace) return <>{!isOnline && <NetworkStatusNotice />}<LandingPage
    theme={theme}
    routes={routes}
    routesLoading={routesLoading}
    routesError={routesError}
    isPreviewMode={showPreviewData}
    onRetryRoutes={() => setRoutesReloadKey((key) => key + 1)}
    onToggleTheme={() => setTheme(theme === 'light' ? 'dark' : 'light')}
  /></>

  return (
    <div className={`app-shell ${workspace.toLowerCase()}-workspace${adminMenuOpen ? ' admin-navigation-open' : ''}`}>
      <a className="skip-to-content" href="#main-content">Skip to main content</a>
      {!isOnline && <NetworkStatusNotice />}
      {workspace === 'Admin' && adminMenuOpen && <button type="button" className="admin-sidebar-scrim" aria-label="Close admin navigation" onClick={() => setAdminMenuOpen(false)} />}
      <aside className="sidebar" id="workspace-navigation">
        <a className="brand" href={sectionPath(workspace, workspace === 'Passenger' ? 'Home' : 'Overview')} onClick={(event) => { event.preventDefault(); navigate(workspace === 'Passenger' ? 'Home' : 'Overview') }}><span className="brand-mark">S</span><span>Sure<span className="brand-gold">Seat</span><span className="brand-country"> Ghana</span></span></a>
        <div className="dashboard-label"><span>{workspace}</span><small>{workspace === 'Admin' && isPlatformAdmin ? adminDepartmentLabels[adminDepartment] : 'Dashboard'}</small></div>
        <nav className={`side-nav ${workspace === 'Admin' ? 'admin-side-nav' : ''}`} aria-label={`${workspace} navigation`}>
          {workspace === 'Admin'
            ? visibleAdminItems.map((item) => <button key={item.label} className={`nav-link ${section === item.label ? 'active' : ''}`} aria-current={section === item.label ? 'page' : undefined} onClick={() => navigate(item.label)}><span className="nav-link-icon">{item.icon}</span><span>{item.label}</span></button>)
            : <>{navItems.map((item) => <button key={item.label} className={`nav-link ${section === item.label ? 'active' : ''}`} aria-current={section === item.label ? 'page' : undefined} onClick={() => navigate(item.label)}><span className="nav-link-icon">{item.icon}</span><span>{item.label}</span>{item.label === 'Active Trip' && activeTripCount > 0 && <span className="nav-count">{activeTripCount}</span>}</button>)}
              <button type="button" className={`nav-link more-toggle ${moreOpen || isMoreSection ? 'active' : ''}`} aria-expanded={moreOpen} onClick={() => setMoreOpen((open) => !open)}><span className="nav-link-icon"><MoreHorizontal /></span><span>More</span><ChevronDown className={moreOpen ? 'chevron-open' : ''} /></button>
              {moreOpen && <div className="more-menu more-menu-desktop" aria-label="More navigation">{moreItems.map((item) => <button key={item.label} className={`nav-link ${section === item.label ? 'active' : ''}`} aria-current={section === item.label ? 'page' : undefined} onClick={() => navigate(item.label)}><span className="nav-link-icon">{item.icon}</span><span>{item.label}</span></button>)}</div>}</>}
        </nav>
        <div className="sidebar-footer"><div className="support-mini"><Headphones /><span><b>Need a hand?</b><small>We are here to help</small></span></div><span>SureSeat Ghana · {workspace} dashboard</span></div>
      </aside>
      <main className="main-column" id="main-content" tabIndex={-1}>
        <header className="topbar">
          {workspace === 'Admin' && <button type="button" className="icon-button admin-mobile-menu-toggle" aria-label={adminMenuOpen ? 'Close admin navigation' : 'Open admin navigation'} aria-expanded={adminMenuOpen} aria-controls="workspace-navigation" onClick={() => setAdminMenuOpen((open) => !open)}>{adminMenuOpen ? <X /> : <Menu />}</button>}
          <div className="mobile-brand"><span className="brand-mark">S</span><strong>Sure<span className="brand-gold">Seat</span><span className="brand-country"> Ghana</span></strong></div>
          <div className="topbar-context"><span className="workspace-chip">{workspace === 'Admin' && isPlatformAdmin ? `${adminDepartmentLabels[adminDepartment]} · Admin` : `${workspace} dashboard`}</span>{showPreviewData && <PreviewLabel />}</div>
          <div className="topbar-actions">
            <button className="icon-button theme-toggle" aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`} title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`} onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? <Moon /> : <Sun />}</button>
            <button className="icon-button notification-toggle" aria-label="Open notifications" onClick={() => navigate(workspace === 'Passenger' ? 'Notifications' : workspace === 'Admin' ? 'Notifications' : 'Notifications')}><Bell />{(authMode === 'supabase' ? transportNotifications.some((item) => !item.readAt) : !readNotifications || endTripRequested) && <i />}</button>
            {authSnapshot && <div className="user-chip"><span className="avatar">{(authSnapshot.profile.full_name?.trim().charAt(0) || authSnapshot.user.email?.charAt(0) || 'S').toUpperCase()}</span><span>{authSnapshot.profile.full_name || authSnapshot.user.email || 'SureSeat account'}<small>{workspace === 'Admin' ? 'Admin access' : accountRestricted ? 'Identity verification required' : 'Signed in'}</small></span></div>}
            {!authSnapshot && <div className="user-chip"><span className="avatar">{workspace === 'Admin' ? 'A' : workspace === 'Driver' ? 'K' : 'C'}</span><span>{workspace === 'Admin' ? 'Admin' : workspace === 'Driver' ? 'Kwame Mensah' : 'Commuter'}<small>Preview account</small></span></div>}
            {workspace === 'Admin' && isPlatformAdmin && <label className="admin-department-switcher"><span>Department</span><select aria-label="Switch admin department" value={adminDepartment} onChange={(event) => switchAdminDepartment(event.target.value as AdminDepartment)}>{Object.entries(adminDepartmentLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>}
            {authSnapshot && <button className="button button-secondary topbar-signout" type="button" aria-label="Sign out" onClick={() => void handleSignOut()}><LogOut /><span>Sign out</span></button>}
          </div>
        </header>
        <Suspense fallback={<div className="content-area-loading"><SectionSkeleton variant="trips" /></div>}><div className="content-area">
          {section === 'Not Found'
            ? <><PageTitle eyebrow="SURESEAT · 404" title="Page not found" detail="This section does not exist in your workspace." /><EmptyState icon={<CircleHelp />} title="That page is unavailable" detail="Check the address or return to your workspace home." action={<button className="button button-primary" type="button" onClick={() => navigate(workspace === 'Passenger' ? 'Home' : 'Overview')}>Go to workspace home</button>} /></>
            : <>
            {authMode==='supabase' && workspace==='Passenger' && ['Home','My Trips'].includes(section)&&<details className="work-panel"><summary>My Work Commute · Company trips</summary><WorkPortal scope="passenger"/></details>}
            {authMode==='supabase' && workspace==='Driver' && authSnapshot?.driverApplicationStatus==='approved'&&section==='Overview'&&<WorkPortal scope="driver"/>}
            {authMode==='supabase' && workspace==='Admin'&&section==='Overview'&&<ManagerLink/>}
            {workspace === 'Passenger' ? renderPassenger() : workspace === 'Driver' ? renderDriver() : renderAdmin()}</>}
      <footer className="page-footer">{authMode === 'supabase' ? 'Paystack transactions are confirmed by server verification · Live vehicle location is not connected' : 'Preview workspace · No live bookings or payment data'} <span>Made for everyday journeys in Ghana</span></footer>
        </div></Suspense>
      </main>
      {pendingRide && <div className="dialog-backdrop"><section className="confirmation-dialog booking-payment-summary" role="dialog" aria-modal="true" aria-labelledby="booking-confirm-title">
        <span className="stat-icon"><Ticket /></span><h2 id="booking-confirm-title">{authMode !== 'supabase' && showPreviewData ? 'Review preview booking' : 'Review your booking'}</h2>
        <dl className="booking-summary-details">
          <div><dt>Route</dt><dd>{activeRoute?.name ?? '—'}</dd></div><div><dt>Journey</dt><dd>{pickup} → {dropoff || 'Drop-off to be decided'}</dd></div>
          <div><dt>Travel date</dt><dd>{travelDate || '—'}</dd></div><div><dt>Departure</dt><dd>{pendingRide.departure}</dd></div>
          <div><dt>Passengers</dt><dd>1 passenger</dd></div><div><dt>Fare per passenger</dt><dd>{journeyFare === null ? '—' : formatGhs(journeyFare)}</dd></div>
          <div className="booking-summary-total"><dt>Total amount payable</dt><dd>{useSubscriptionEntitlement ? 'Included with package' : journeyFare === null ? '—' : formatGhs(journeyFare)}</dd></div>
          <div><dt>Payment method</dt><dd>{useSubscriptionEntitlement ? 'Active SureSeat subscription' : authMode === 'supabase' ? 'Paystack · enabled methods, including Mobile Money' : 'Preview only'}</dd></div>
        </dl>
        {authMode === 'supabase' && subscriptionMatchesSelection && <label className="subscription-booking-option"><input type="checkbox" checked={useSubscriptionEntitlement} onChange={(event) => setUseSubscriptionEntitlement(event.target.checked)} /> Use my active subscription for this eligible journey</label>}
        <p className="booking-terms-note">{useSubscriptionEntitlement ? 'The server rechecks the package, remaining journeys, departure capacity and route before consuming one entitlement.' : 'Your seat is held temporarily. Payment must be verified before the hold expires; if it expires, select a departure again.'}</p>
        <p className="preview-note">{authMode !== 'supabase' && showPreviewData
          ? 'This creates a preview hold only. It is not confirmed, and no payment will be taken.'
          : useSubscriptionEntitlement ? 'No additional payment is requested for this package-covered journey.'
            : authMode === 'supabase' ? 'Supabase verifies the route, fare, and remaining capacity before opening Paystack.'
              : 'The server must validate availability and fare. This request does not confirm the booking or verify payment.'}</p>
        {bookingError && <p className="form-error" role="alert">{bookingError}</p>}
        <div className="button-row"><button className="button button-secondary" disabled={isCreatingBooking} onClick={() => { setPendingRide(null); setPendingBookingKey(''); setBookingError('') }}>Go back</button><button className="button button-primary" disabled={isCreatingBooking} onClick={() => void confirmBooking()}>{isCreatingBooking ? 'Preparing secure checkout…' : useSubscriptionEntitlement ? 'Confirm with Subscription' : authMode !== 'supabase' && showPreviewData ? 'Create preview hold' : 'Proceed to Payment'}</button></div>
      </section></div>}
      {toast && <div className="toast" role="status"><CheckCircle2 />{toast}<button aria-label="Dismiss message" onClick={() => setToast('')}><X /></button></div>}
      {workspace !== 'Admin' && moreOpen && <div className="more-menu more-menu-mobile" aria-label="More navigation">{moreItems.map((item) => <button key={item.label} className={section === item.label ? 'active' : ''} aria-current={section === item.label ? 'page' : undefined} onClick={() => navigate(item.label)}><span>{item.icon}</span>{item.label}</button>)}</div>}
      {workspace !== 'Admin' && <nav className={`mobile-navigation ${workspace.toLowerCase()}-mobile-navigation`} aria-label={`${workspace} mobile navigation`}>
        {mobilePrimaryNavigation[workspace].map((item) => <button className={section === item.section ? 'active' : ''} key={item.label} onClick={() => navigate(item.section)} aria-current={section === item.section ? 'page' : undefined}><span>{item.icon}</span><small>{item.label}</small></button>)}
        <button type="button" className={moreOpen || isMoreSection ? 'active' : ''} aria-expanded={moreOpen} onClick={() => setMoreOpen((open) => !open)}><span><MoreHorizontal /></span><small>More</small></button>
      </nav>}
    </div>
  )
}

function PassengerBoardingPass({ booking }: { booking: Booking }) {
  const [open,setOpen]=useState(false)
  const { snapshot }=useAuth()
  const [phase,setPhase]=useState('')
  useEffect(()=>{
    if(!['not_boarded','boarded'].includes(booking.journeyStatus))return
    let current=true
    async function check(){
      try{
        const {data,error}=await getSupabaseClient().rpc('my_ticket_state',{p_booking_id:booking.id})
        if(current)setPhase(error||!data?'unavailable':data)
      }catch{if(current)setPhase('unavailable')}
    }
    void check()
    const timer=setInterval(()=>void check(),open?8000:30000)
    return ()=>{current=false;clearInterval(timer)}
  },[open,booking.id,booking.journeyStatus])
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    if(!open)return
    dialog.current?.showModal()
    const hide=()=>setOpen(false)
    const timer=setTimeout(hide,60000)
    document.addEventListener('visibilitychange',hide)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',hide)}
  },[open])
  if(phase==='refunded'||phase==='refund_pending')return <div role="status"><strong>{phase==='refunded'?'Boarding ticket invalidated':'Boarding suspended'}</strong><p>{phase==='refunded'?'This booking has been refunded and can no longer be used for boarding.':'A refund is under review.'}</p><a href="/passenger/payment-history">View payment history</a></div>
  if(booking.journeyStatus==='not_boarded' && !['scheduled','boarding'].includes(phase))return <p role="status">{phase?ticketLabel(phase):'Checking boarding access…'}</p>
  if(booking.journeyStatus==='not_boarded' && booking.date<new Date().toISOString().slice(0,10))return <strong>Boarding window closed</strong>
  if(booking.journeyStatus!=='not_boarded')return booking.journeyStatus==='boarded'?<strong>{phase?ticketLabel(phase):'Boarding confirmed'}</strong>:null
  return <><button type="button" className="button button-primary" onClick={()=>{setOpen(true)}}>View boarding ticket</button>
    {open && <dialog className="pass-sheet" ref={dialog} onClose={()=>setOpen(false)} aria-label="Boarding pass">
    <header><button className="button button-secondary" onClick={()=>setOpen(false)}>Close</button>SureSeat Ghana · Boarding pass<h2>{booking.pickup} → {booking.dropoff}</h2>{booking.route}</header>
    <main><strong>{snapshot?.profile.full_name}</strong><p>{booking.date} · {booking.departure}</p><p>{booking.vehicle} · {booking.code}</p>
    <p role="status">{phase?ticketLabel(phase):'Checking ticket…'}</p>
    {['scheduled','boarding'].includes(phase)&&<PassCredential booking={booking}/>}</main></dialog>}</>
}
function PassCredential({booking}:{booking:Booking}){
  const [boardingCode, setBoardingCode] = useState('')
  const [qrImage, setQrImage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void Promise.all([
      transportBookingService.getBoardingCode(booking.id),
      transportBookingService.getBoardingQrToken(booking.id),
    ])
      .then(async ([code, qrToken]) => {
        const { default: QRCode } = await import('qrcode')
        const image = await QRCode.toString(qrToken, {type:'svg',
          errorCorrectionLevel: 'M', margin: 4, width: 320,
          color: { dark: '#10243a', light: '#ffffff' },
        })
        if (active) { setBoardingCode(code); setQrImage('data:image/svg+xml;charset=utf-8,'+encodeURIComponent(image)) }
      })
      .catch((loadError: unknown) => {
        if (active) setError(getErrorMessage(loadError, 'Boarding pass could not be loaded.'))
      })
    return () => { active = false }
  }, [booking.id])

  return <section aria-label="Passenger boarding pass">
    {error ? <p role="alert">{error}</p> : qrImage && /^\d{4}$/.test(boardingCode) ? <>
      <strong>Secure boarding pass</strong>
      <img src={qrImage} alt="Secure boarding QR code"/>
      <div aria-label={'Boarding code '+boardingCode.split('').join(' ')}>{boardingCode.split('').map((digit,i)=><code key={i}>{digit}</code>)}</div>
      <p>Show only to your assigned driver. Free seating.</p>
    </> : <p role="status">Loading secure boarding pass…</p>}
  </section>
}

function PassengerHome({ navigate, booking, subscription, routes, showPreviewData, passengerName, bookingsLoading, bookingsError, onRetryBookings, selectedRouteId, selectedPickupIndex, selectedDropoffIndex, travelDate, departure, onRouteChange, onPickupChange, onDropoffChange, onTravelDateChange, onDepartureChange }: {
  navigate: (section: string) => void
  booking: Booking | null
  subscription: SubscriptionSnapshot['subscription']
  routes: Route[]
  showPreviewData: boolean
  passengerName: string
  bookingsLoading: boolean
  bookingsError: string
  onRetryBookings: () => void
  selectedRouteId: string
  selectedPickupIndex: number | null
  selectedDropoffIndex: number | null
  travelDate: string
  departure: 'Morning' | 'Evening'
  onRouteChange: (value: string) => void
  onPickupChange: (value: string) => void
  onDropoffChange: (value: string) => void
  onTravelDateChange: (value: string) => void
  onDepartureChange: (value: 'Morning' | 'Evening') => void
}) {
  const subscriptionRoute = routes.find((route) => route.id === subscription?.routeId)
  const selectedRoute = routes.find((route) => route.id === selectedRouteId)
  const remaining = subscription
    ? getRemainingSchedule(subscription.serviceDates, subscription.direction, subscription.completedJourneyIds, localDateString())
    : null
  const hasJourney = Boolean(booking || subscription)

  return <div className="home-page">
    <section className="welcome-row"><div><p className="eyebrow">YOUR DAILY COMMUTE, SIMPLIFIED</p><h1>Hello, <span>{passengerName}!</span></h1><p className="muted">Where would you like to go today?</p></div><span className="today-date"><CalendarDays /> Ghana · Accra</span></section>
    {bookingsLoading && !hasJourney && <div className="panel" role="status"><strong>Loading your current trips…</strong><p className="muted">Checking your latest booking information.</p></div>}
    {bookingsError && !hasJourney && <div className="panel" role="alert"><strong>Your current trips could not be loaded.</strong><p className="muted">{bookingsError}</p><button type="button" className="button button-secondary" onClick={onRetryBookings}>Retry</button></div>}
    {!hasJourney && !bookingsLoading && !bookingsError && <>
      <section className="home-route-search" aria-labelledby="home-search-title">
        <div className="home-route-search-heading"><div><p className="eyebrow">YOUR DAILY COMMUTE, SIMPLIFIED</p><h2 id="home-search-title">Find a ride</h2><p className="muted">Choose your route and travel time to see available departures.</p></div><span className="home-search-icon"><Bus /></span></div>
        <div className="home-route-search-fields">
          <label className="field">Route<select value={selectedRouteId} onChange={(event) => onRouteChange(event.target.value)}><option value="">Select a route</option>{routes.map((route) => <option key={route.id} value={route.id}>{route.name}</option>)}</select></label>
          <label className="field">Pickup point<select value={selectedPickupIndex ?? ''} onChange={(event) => onPickupChange(event.target.value)} disabled={!selectedRoute}><option value="">Choose pickup</option>{selectedRoute?.stops.slice(0, -1).map((stop, index) => <option key={`${index}-${stop}`} value={index}>{stop}</option>)}</select></label>
          <label className="field">Destination<select value={selectedDropoffIndex ?? ''} onChange={(event) => onDropoffChange(event.target.value)} disabled={selectedPickupIndex === null}><option value="">Choose destination</option>{selectedRoute?.stops.map((stop, index) => index > (selectedPickupIndex ?? -1) && <option key={`${index}-${stop}`} value={index}>{stop}</option>)}</select></label>
          <label className="field">Travel date<input type="date" value={travelDate} min={localDateString()} onChange={(event) => onTravelDateChange(event.target.value)} /></label>
          <fieldset className="field departure-field"><legend>Departure</legend><div className="choice-row">{(['Morning', 'Evening'] as const).map((time) => <label className={`choice ${departure === time ? 'selected' : ''}`} key={time}><input type="radio" name="home-departure" value={time} checked={departure === time} onChange={() => onDepartureChange(time)} /><span className="choice-label"><strong>{time === 'Morning' ? <><Sun size={16} />Morning</> : <><Moon size={16} />Evening</>}</strong></span></label>)}</div></fieldset>
        </div>
        <button className="button button-primary home-search-submit" type="button" onClick={() => navigate('Booking')}><Search />See available rides</button>
        {showPreviewData && <p className="preview-note">Preview schedules are sample data and do not create a confirmed booking.</p>}
      </section>
      <div className="panel upcoming-empty"><span className="empty-icon"><Ticket /></span><div><strong>No upcoming journeys</strong><p className="muted">Your next trip or subscription will appear here.</p></div><button className="text-button" onClick={() => navigate('My Trips')}>My trips <ArrowRight /></button></div>
    </>}
    {hasJourney && <section className="panel home-journey-card">
      <div className="section-heading"><div><p className="eyebrow">YOUR JOURNEY</p><h2>{booking ? booking.route : subscriptionRoute?.name ?? 'Current subscription'}</h2></div><span className="status-pill">{booking?.status ?? subscription?.status}</span></div>
      <div className="route-points"><span>{booking?.pickup ?? subscriptionRoute?.stops[subscription?.pickupIndex ?? 0]}</span><ArrowRight /><span>{booking?.dropoff ?? subscriptionRoute?.stops[subscription?.dropoffIndex ?? 0]}</span></div>
      {booking ? <div className="home-journey-details">
        <span><CalendarDays />{booking.date} · {booking.departure}</span>
        <span><UserRound />{booking.driver} · {booking.vehicle}</span>
        <strong>{formatGhs(booking.fare)}{showPreviewData ? ' · preview fare' : ''}</strong>
      </div> : subscription && <div className="home-journey-details">
        <span><CalendarDays />{formatPackageLabel(subscription.period)} · expires {subscription.endDate}</span>
        <span><Ticket />{remaining?.journeys ?? 0} journeys remaining · {subscription.direction}</span>
        <button className="text-button" onClick={() => navigate('My Subscription')}>Manage subscription <ArrowRight /></button>
      </div>}
      <div className="tracking-preview"><span className="tracking-preview-dot" /><span><strong>{showPreviewData ? 'Journey tracking preview' : 'Journey tracking'}</strong><small>Vehicle location is not connected yet.</small></span><button className="text-button" onClick={() => navigate('Live Tracking')}>Live Tracking <ArrowRight /></button></div>
    </section>}
    <div className="home-secondary-actions">
      <button className="button button-secondary" onClick={() => navigate('Booking')}>Book a ride</button>
      {!subscription && <button className="button button-secondary" onClick={() => navigate('My Subscription')}>View subscriptions</button>}
      {booking && <button className="button button-secondary" onClick={() => navigate('My Trips')}>View all trips</button>}
    </div>
  </div>
}

function IdentitySubmission({ authSnapshot }: { authSnapshot: AuthSnapshot }) {
  const { submitIdentityVerification } = useAuth()
  const [identityDocument, setIdentityDocument] = useState<File | null>(null)
  const [identityUploadBusy, setIdentityUploadBusy] = useState(false)
  const [identityUploadError, setIdentityUploadError] = useState('')
  const [identityUploadMessage, setIdentityUploadMessage] = useState('')
    const restricted = isAccountRestricted(authSnapshot.profile)
    const verificationLabel = authSnapshot.profile.identity_verified_at
      ? 'Approved'
      : authSnapshot.identityVerificationStatus ?? 'Not submitted'
    const verificationPending = authSnapshot.identityVerificationStatus === 'pending'
    const verificationApproved = verificationLabel === 'Approved'

    async function submitDocument(event: FormEvent<HTMLFormElement>) {
      event.preventDefault()
      if (!identityDocument) {
        setIdentityUploadError('Choose a JPG, PNG, or PDF document first.')
        return
      }
      setIdentityUploadBusy(true)
      setIdentityUploadError('')
      setIdentityUploadMessage('')
      try {
        await submitIdentityVerification(identityDocument)
        setIdentityDocument(null)
        setIdentityUploadMessage('Your document was submitted securely for manual review.')
      } catch (error) {
        setIdentityUploadError(getErrorMessage(error, 'Identity verification could not be submitted.'))
      } finally {
        setIdentityUploadBusy(false)
      }
    }
  return <>
          <div className="verification-note"><ShieldCheck /><span><strong>Ghana Card verification</strong><small>{restricted
            ? 'Identity approval is required for bookings, subscriptions, driver drop-offs and closing departures. After approval, reload this page.'
            : 'Identity documents are stored privately and reviewed by authorized SureSeat staff.'}</small></span></div>
          {identityUploadError && <p className="auth-feedback auth-error" role="alert">{identityUploadError}</p>}
          {identityUploadMessage && <p className="auth-feedback auth-success" role="status">{identityUploadMessage}</p>}
          {verificationPending
            ? <p className="auth-feedback auth-warning" role="status">Your identity document is pending manual review. Reload after approval to refresh your access.</p>
            : !verificationApproved && <form className="identity-upload-form" onSubmit={(event) => void submitDocument(event)}>
              <label className="field">Ghana Card document (JPG, PNG, or PDF; maximum 10 MB)
                <input
                  type="file"
                  accept="image/jpeg,image/png,application/pdf"
                  onChange={(event) => setIdentityDocument(event.target.files?.[0] ?? null)}
                  disabled={identityUploadBusy}
                  required
                />
              </label>
              <button className="button button-primary" type="submit" disabled={identityUploadBusy || !identityDocument}>
                <FileCheck2 />{identityUploadBusy ? 'Uploading securely…' : 'Submit for verification'}
              </button>
            </form>}
  </>
}

function ProfileScreen({ toast, authSnapshot }: { toast: (message: string) => void; authSnapshot: AuthSnapshot | null }) {
  const { updateOwnProfile, updateProfilePhoto } = useAuth()
  const [profilePhotoUrl, setProfilePhotoUrl] = useState<string | null>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const [profileName, setProfileName] = useState(authSnapshot?.profile.full_name ?? '')
  const [profilePhone, setProfilePhone] = useState(authSnapshot?.profile.phone ?? '')
  const [profileBusy, setProfileBusy] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [profileSaved, setProfileSaved] = useState(false)

  useEffect(() => {
    let active = true
    if (!authSnapshot?.profile.avatar_path) {
      const timer = window.setTimeout(() => setProfilePhotoUrl(null), 0)
      return () => { active = false; window.clearTimeout(timer) }
    }
    void sureSeatAuth.getOwnProfilePhotoUrl().then((url) => {
      if (active) setProfilePhotoUrl(url)
    }).catch(() => {
      if (active) setProfilePhotoUrl(null)
    })
    return () => { active = false }
  }, [authSnapshot?.profile.avatar_path])

  if (authSnapshot) {
    const deadline = new Date(authSnapshot.profile.verification_deadline_at)
    const restricted = isAccountRestricted(authSnapshot.profile)
    const verificationLabel = authSnapshot.profile.identity_verified_at
      ? 'Approved'
      : authSnapshot.identityVerificationStatus ?? 'Not submitted'

    async function saveProfile(event: FormEvent<HTMLFormElement>) {
      event.preventDefault()
      setProfileBusy(true)
      setProfileError('')
      setProfileSaved(false)
      try {
        await updateOwnProfile({ fullName: profileName, phone: profilePhone })
        setProfileSaved(true)
        toast('Your profile has been updated.')
      } catch (error) {
        setProfileError(getErrorMessage(error, 'Your profile could not be saved.'))
      } finally {
        setProfileBusy(false)
      }
    }

    async function uploadProfilePhoto(file: File | undefined) {
      if (!file) return
      setPhotoBusy(true)
      setPhotoError('')
      try {
        const oldPhotoRemoved = await updateProfilePhoto(file)
        setProfilePhotoUrl(await sureSeatAuth.getOwnProfilePhotoUrl())
        toast(oldPhotoRemoved ? 'Your profile photo has been updated.' : 'Your photo was updated; the previous private image could not be removed.')
      } catch (error) {
        setPhotoError(getErrorMessage(error, 'Your profile photo could not be updated.'))
      } finally {
        setPhotoBusy(false)
      }
    }

    return (
      <>
        <div className="button-row"><a className="button button-secondary" href="/workspace">Switch Workspace</a>{!authSnapshot.roles.includes('driver')&&!authSnapshot.driverApplicationStatus&&<a className="button button-secondary" href="/workspace?enroll=1">Become a Driver</a>}</div>
      <PageTitle eyebrow="PASSENGER · ACCOUNT" title="Profile & verification" detail="Review your account and identity verification status." />
        <section className="panel profile-form">
          <div className="profile-header">
            {profilePhotoUrl ? <img className="avatar avatar-large profile-photo" src={profilePhotoUrl} alt="Your profile" /> : <span className="avatar avatar-large">{(authSnapshot.profile.full_name?.trim().charAt(0) || authSnapshot.user.email?.charAt(0) || 'S').toUpperCase()}</span>}
            <div><h2>{authSnapshot.profile.full_name || 'Passenger account'}</h2><p className="muted">{authSnapshot.user.email}</p></div>
            <span className={`status-pill${restricted ? ' status-warning' : ''}`}>{restricted ? 'Identity verification required' : 'Account active'}</span>
          </div>
          <div className="profile-photo-control">
            <label className="field">Profile photo (JPG, PNG, or WebP; maximum 5 MB)
              <input type="file" accept="image/jpeg,image/png,image/webp" disabled={photoBusy} onChange={(event) => { void uploadProfilePhoto(event.target.files?.[0]); event.currentTarget.value = '' }} />
            </label>
            {photoBusy && <p className="muted" role="status">Uploading photo…</p>}
            {photoError && <p className="auth-feedback auth-error" role="alert">{photoError}</p>}
          </div>
          <form className="profile-edit-form" onSubmit={(event) => void saveProfile(event)}>
            <h2>Contact details</h2>
            <div className="form-grid">
              <label className="field">Full name<input value={profileName} onChange={(event) => setProfileName(event.target.value)} maxLength={120} autoComplete="name" required /></label>
              <label className="field">Phone number<input type="tel" value={profilePhone} onChange={(event) => setProfilePhone(event.target.value)} maxLength={30} autoComplete="tel" placeholder="Add a phone number" /></label>
            </div>
            <ProfileEmailUpdate key={authSnapshot.user.email ?? ''} currentEmail={authSnapshot.user.email ?? ''} />
            {profileError && <p className="auth-feedback auth-error" role="alert">{profileError}</p>}
            {profileSaved && <p className="auth-feedback auth-success" role="status">Your name and contact details are saved.</p>}
            <button className="button button-primary" type="submit" disabled={profileBusy}>{profileBusy ? 'Saving…' : 'Save contact details'}</button>
          </form>
          <div className="profile-details">
            <div><small>PHONE NUMBER</small><strong>{authSnapshot.profile.phone || 'Not added'}</strong>{authSnapshot.profile.phone&&<small>{authSnapshot.user.phone_confirmed_at && '+'+authSnapshot.user.phone===authSnapshot.profile.phone?'Phone verified':'Phone not verified'}</small>}</div>
            <div><small>IDENTITY VERIFICATION</small><strong>{verificationLabel}</strong></div>
            <div><small>VERIFICATION DEADLINE</small><strong>{Number.isNaN(deadline.getTime()) ? 'Unavailable' : deadline.toLocaleString()}</strong></div>
            {authSnapshot.driverApplicationStatus && <div><small>DRIVER APPLICATION</small><strong>{authSnapshot.driverApplicationStatus}</strong></div>}
          </div>
          <IdentitySubmission authSnapshot={authSnapshot} />
          <button type="button" className="button button-secondary" onClick={() => toast('Contact SureSeat support if you need help with verification.')}>Contact support about verification</button>
        </section>
      </>
    )
  }

  function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    toast('Profile changes saved in this preview session only.')
  }
  return <><PageTitle eyebrow="PASSENGER · ACCOUNT" title="Profile & verification" detail="Manage your personal information and identity verification." /><form className="panel profile-form" onSubmit={saveProfile}><div className="profile-header"><span className="avatar avatar-large">C</span><div><h2>Commuter Preview</h2><p className="muted">Passenger account · Preview</p></div><span className="status-pill">Verification pending</span></div><div className="form-grid"><label className="field">Full name<input defaultValue="Commuter Preview" required /></label><label className="field">Email address<input type="email" defaultValue="commuter@example.test" required /></label><label className="field">Phone number<input type="tel" defaultValue="+233 20 000 0000" required /></label><label className="field">Ghana Card number<input placeholder="Add Ghana Card number" /></label></div><div className="verification-note"><ShieldCheck /><span><strong>Identity verification</strong><small>Verification will securely connect when the new backend is ready. Do not upload sensitive documents in this preview.</small></span></div><button className="button button-primary">Save profile</button></form></>
}

function DriverProfile({ showPreviewData, authSnapshot }: { showPreviewData: boolean; authSnapshot: AuthSnapshot | null }) {
  if (!showPreviewData) {
    const name = authSnapshot?.profile.full_name || 'Driver account'
    const initial = name[0]?.toUpperCase() ?? 'D'
    return <><PageTitle eyebrow="DRIVER · ACCOUNT" title="Driver profile & vehicle" detail="Review your approved driver account, route and availability." />
      <div className="panel profile-form"><div className="profile-header"><span className="avatar avatar-large">{initial}</span><div><h2>{name}</h2><p className="muted">{authSnapshot?.user.email ?? 'Email unavailable'}</p></div><span className="status-pill">{authSnapshot?.driverApplicationStatus ?? 'Status unavailable'}</span></div>
        {authSnapshot&&<div className="button-row"><a className="button button-secondary" href="/workspace">Switch Workspace</a>{!authSnapshot.roles.includes('passenger')&&<a className="button button-primary" href="/workspace?enroll=1">Activate Passenger Access</a>}</div>}
      {authSnapshot && <DriverProfileEditor authSnapshot={authSnapshot} />}
      {authSnapshot && <section className="panel"><IdentitySubmission key={authSnapshot.user.id} authSnapshot={authSnapshot} /></section>}
        <div className="profile-details"><div><small>DRIVER APPLICATION</small><strong>{authSnapshot?.driverApplicationStatus ?? 'Unavailable'}</strong></div><div><small>ACCOUNT STATUS</small><strong>{authSnapshot?.profile.account_status ?? 'Unavailable'}</strong></div></div>
        <p className="preview-note">Sensitive driver identity documents are available only in the authorized onboarding review workflow.</p>
      </div>
      <DriverAssignedVehicle />
      <DriverRoutePreferences />
    </>
  }
  return <><PageTitle eyebrow="DRIVER · ACCOUNT" title="Driver profile & vehicle" detail="Sample driver credentials and assigned vehicle information." /><div className="panel profile-form"><div className="profile-header"><span className="avatar avatar-large">K</span><div><h2>Kwame Mensah</h2><p className="muted">Driver · Account preview</p></div><span className="status-pill">Verified · Sample</span></div><div className="profile-details"><div><small>GHANA CARD</small><strong>•••• •••• 4821 · Sample verified</strong></div><div><small>DRIVER'S LICENCE</small><strong>DL-001-0000 · Sample verified</strong></div><div><small>VEHICLE REGISTRATION</small><strong>GR 4821-24 · Preview</strong></div><div><small>VEHICLE</small><strong>Toyota Coaster · 25 seats</strong></div><div><small>INSURANCE</small><strong>Sample expires 30 Dec</strong></div><div><small>DRIVER PHOTOGRAPH</small><strong>Sample record on file</strong></div></div><p className="preview-note">Sensitive identity and insurance documents are not collected or stored in this preview.</p></div></>
}

function ProfileEmailUpdate({ currentEmail, portal = 'passenger' }: { currentEmail: string; portal?: 'passenger' | 'driver' }) {
  const { updateOwnEmail } = useAuth()
  const [email, setEmail] = useState(currentEmail)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true); setError(''); setNotice('')
    try {
      await updateOwnEmail(email, portal)
      setNotice('Check the confirmation email from Supabase to finish changing your sign-in address. Your current address remains active until confirmation.')
    } catch (changeError) {
      setError(getErrorMessage(changeError, 'We could not request an email change. Please try again.'))
    } finally { setBusy(false) }
  }

  return <form className="profile-edit-form" onSubmit={(event) => void submit(event)}>
    <h2>Sign-in email</h2>
    <label className="field">New email address<input type="email" autoComplete="email" maxLength={254} required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
    <p className="muted">Supabase will send a confirmation link. Your sign-in email changes only after the required confirmation is complete.</p>
    {error && <p className="auth-feedback auth-error" role="alert">{error}</p>}
    {notice && <p className="auth-feedback auth-success" role="status">{notice}</p>}
    <button className="button button-secondary" type="submit" disabled={busy || email.trim().toLowerCase() === currentEmail.trim().toLowerCase()}>{busy ? 'Sending confirmation…' : 'Request email change'}</button>
  </form>
}

function DriverProfileEditor({ authSnapshot }: { authSnapshot: AuthSnapshot }) {
  const { updateOwnProfile } = useAuth()
  const [name, setName] = useState(authSnapshot.profile.full_name ?? '')
  const [phone, setPhone] = useState(authSnapshot.profile.phone ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setSaved(false)
    try { await updateOwnProfile({ fullName: name, phone }); setSaved(true) }
    catch (saveError) { setError(getErrorMessage(saveError, 'Your profile could not be saved.')) }
    finally { setBusy(false) }
  }
  return <>
    <form className="profile-edit-form" onSubmit={(event) => void save(event)}>
      <h2>Contact details</h2><div className="form-grid">
        <label className="field">Full name<input autoComplete="name" maxLength={120} required value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label className="field">Phone number<input type="tel" autoComplete="tel" maxLength={30} value={phone} onChange={(event) => setPhone(event.target.value)} /></label>
      </div>
      {error && <p className="auth-feedback auth-error" role="alert">{error}</p>}
      {saved && <p className="auth-feedback auth-success" role="status">Your name and phone number are saved.</p>}
      <button className="button button-primary" disabled={busy}>{busy ? 'Saving…' : 'Save contact details'}</button>
    </form>
    <ProfileEmailUpdate key={authSnapshot.user.email ?? ''} currentEmail={authSnapshot.user.email ?? ''} portal="driver" />
    <DriverProfilePhoto />
  </>
}

function DriverProfilePhoto() {
  const { updateProfilePhoto } = useAuth()
  const [url, setUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { let active = true; void sureSeatAuth.getOwnProfilePhotoUrl().then((value) => { if (active) setUrl(value) }).catch(() => { if (active) setUrl(null) }); return () => { active = false } }, [])
  async function upload(file?: File) {
    if (!file) return
    setBusy(true); setError('')
    try { await updateProfilePhoto(file); setUrl(await sureSeatAuth.getOwnProfilePhotoUrl()) }
    catch (uploadError) { setError(getErrorMessage(uploadError, 'We could not upload your profile picture. Please try again.')) }
    finally { setBusy(false) }
  }
  return <div className="profile-edit-form"><h2>Profile picture</h2>{url && <img className="avatar avatar-large profile-photo" src={url} alt="Your driver profile" />}<label className="field">Upload a JPG, PNG or WebP image (up to 5 MB)<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(event) => { void upload(event.target.files?.[0]); event.currentTarget.value = '' }} /></label>{busy && <p className="muted" role="status">Uploading photo…</p>}{error && <p className="auth-feedback auth-error" role="alert">{error}</p>}</div>
}

function SupportForm({ toast, authMode, userId }: { toast: (message: string) => void; authMode: string; userId: string }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [reference, setReference] = useState('')
  const [requests, setRequests] = useState<Awaited<ReturnType<typeof supportRequestService.listMine>>>([])

  useEffect(() => {
    if (authMode !== 'supabase' || !userId) return
    let active = true
    void supportRequestService.listMine(userId).then((rows) => {
      if (active) setRequests(rows)
    }).catch((loadError: unknown) => {
      if (active) setError(getErrorMessage(loadError, 'Support requests could not be loaded.'))
    })
    return () => { active = false }
  }, [authMode, userId])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    setError('')
    if (authMode !== 'supabase') {
      toast('Support requests can be submitted after connecting your account to Supabase.')
      return
    }
    if (!userId) {
      setError('Sign in again before sending your support request.')
      return
    }
    const values = new FormData(form)
    setSaving(true)
    try {
      const referenceCode = await supportRequestService.create({
        userId,
        topic: values.get('topic') as import('./services/supportRequests.ts').SupportTopic,
        message: String(values.get('message') ?? ''),
        replyEmail: String(values.get('replyEmail') ?? ''),
      })
      setReference(referenceCode)
      setRequests(await supportRequestService.listMine(userId))
      form.reset()
    } catch (submitError) {
      setError(getErrorMessage(submitError, 'Your support request could not be sent. Please retry.'))
    } finally {
      setSaving(false)
    }
  }
  return <><form className="panel support-form" onSubmit={(event) => void submit(event)}><label className="field">What do you need help with?<select name="topic" required defaultValue=""><option value="" disabled>Select a topic</option><option>Booking a ride</option><option>My trip</option><option>Payments</option><option>Account verification</option><option>Other</option></select></label><label className="field">Message<textarea name="message" required minLength={10} maxLength={5000} rows={5} placeholder="Tell us how we can help (at least 10 characters)" /></label><label className="field">Email for a reply<input name="replyEmail" type="email" required maxLength={254} placeholder="you@example.com" /></label>{error && <p className="form-error" role="alert">{error}</p>}{reference && <p className="fleet-feedback fleet-success" role="status">Support request sent. Reference: <strong>{reference}</strong></p>}<button className="button button-primary" disabled={saving}><Headphones />{saving ? 'Sending…' : 'Send support request'}</button>{authMode === 'supabase' ? <p className="preview-note">Your request is stored securely and visible to authorized support staff.</p> : <p className="preview-note">Connect Supabase authentication to send a request to the support team.</p>}</form>
    {requests.length > 0 && <section className="panel support-history"><h2>Your recent requests</h2>{requests.map((request) => <SupportRequestThread key={request.id} request={request} userId={userId} onUpdated={async () => setRequests(await supportRequestService.listMine(userId))} />)}</section>}
  </>
}

function SupportRequestThread({ request, userId, onUpdated }: {
  request: Awaited<ReturnType<typeof supportRequestService.listMine>>[number]
  userId: string
  onUpdated: () => Promise<void>
}) {
  const [messages, setMessages] = useState<Awaited<ReturnType<typeof supportRequestService.listMessages>>>([])
  const [reply, setReply] = useState('')
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    let active = true
    void supportRequestService.listMessages(request.id).then((rows) => {
      if (active) setMessages(rows)
    }).catch((loadError: unknown) => {
      if (active) setError(getErrorMessage(loadError, 'Replies could not be loaded.'))
    })
    return () => { active = false }
  }, [open, request.id])

  async function sendReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      await supportRequestService.reply(request.id, reply)
      setReply('')
      setMessages(await supportRequestService.listMessages(request.id))
      await onUpdated()
    } catch (replyError) {
      setError(getErrorMessage(replyError, 'Reply could not be sent.'))
    } finally {
      setSaving(false)
    }
  }

  return <article className="support-thread-summary">
    <div className="support-thread-top"><div><strong>{request.topic}</strong><small>{new Date(request.createdAt).toLocaleString()} · {request.status.replaceAll('_', ' ')}</small></div><code>SUP-{request.id.slice(0, 8).toUpperCase()}</code><button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? 'Hide conversation' : 'View conversation'}</button></div>
    {open && <div className="support-conversation">{messages.map((message) => <article className={`support-message ${message.authorUserId === userId ? 'from-support' : ''}`} key={message.id}><small>{message.authorUserId === userId ? 'You' : 'Support team'} · {new Date(message.createdAt).toLocaleString()}</small><p>{message.message}</p></article>)}
      {error && <p role="alert" className="fleet-feedback fleet-error">{error}</p>}
      {request.status !== 'closed' && <form className="inline-form" onSubmit={(event) => void sendReply(event)}><label className="field">Reply<textarea value={reply} onChange={(event) => setReply(event.target.value)} maxLength={5000} required rows={2} /></label><button type="submit" className="button button-secondary" disabled={saving}>{saving ? 'Sending…' : 'Send reply'}</button></form>}
      {request.status === 'closed' && <p className="muted">This request is closed. Send a new request if you need more help.</p>}
    </div>}
  </article>
}

export default App
