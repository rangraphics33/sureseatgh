import {VerifyEmail} from './Enrollment.tsx'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowRight, Eye, EyeOff, Moon, ShieldCheck, Sun } from 'lucide-react'
import { canAccessWorkspacePath, canSignInToPortal, getSafeReturnPath, getWorkspaceOptions } from './access.ts'
import type { AuthPortal } from './access.ts'
import { useAuth } from './authContext.ts'
import { toUserFacingError } from '../../services/userFacingErrors.ts'
import { setAuthSessionPersistence } from '../../services/supabaseClient.ts'

export type AuthScreenKind = 'login' | 'register' | 'forgot-password' | 'reset-password' | 'preview'

function getPostAuthPath(
  nextValue: string | null,
  roles: Parameters<typeof getWorkspaceOptions>[0],
  portal: AuthPortal,
) {
  const requested = getSafeReturnPath(nextValue)
  if (requested === '/accept-invitation' || requested?.startsWith('/accept-invitation?')) return requested
  if (requested === '/driver-application'
    && (portal === 'passenger' || portal === 'driver')
    && roles.roles.includes('passenger')) return requested
  if (portal === 'driver' && roles.roles.includes('passenger') && !roles.roles.includes('driver')) {
    return '/driver-application'
  }
  if (requested?.startsWith(`/${portal}/`)
    && canAccessWorkspacePath(requested, roles)) return requested
  const portalStart = portal === 'passenger'
    ? '/passenger/home'
    : portal === 'driver' ? '/driver/overview' : '/admin/overview'
  if (canAccessWorkspacePath(portalStart, roles)) return portalStart
  const workspaces = getWorkspaceOptions(roles)
  if (workspaces.length === 1) {
    return workspaces[0] === 'Passenger'
      ? '/passenger/home'
      : workspaces[0] === 'Driver' ? '/driver/overview' : '/admin/overview'
  }
  return '/workspace'
}

export default function AuthScreen({
  kind,
  returnTo,
  portal = 'passenger',
}: {
  kind: AuthScreenKind
  returnTo?: string | null
  portal?: AuthPortal
}) {
  const { mode, signIn, signInWithGoogle, signUp, requestPasswordReset, updatePassword, signOut } = useAuth()
  const [verify,setVerify]=useState(false)
  const [email, setEmail] = useState('')
  const [fullName, setFullName] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [rememberMe, setRememberMe] = useState(() => localStorage.getItem('sureseat-auth-remember-session') !== 'false')
  const [theme, setTheme] = useState<'light' | 'dark'>(() => localStorage.getItem('sureseat-theme') === 'dark' ? 'dark' : 'light')

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('sureseat-theme', theme)
  }, [theme])

  function toggleTheme() {
    setTheme((current) => current === 'light' ? 'dark' : 'light')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setNotice('')
    setBusy(true)
    try {
      if (kind === 'login') {
        if (portal === 'admin') setAuthSessionPersistence(rememberMe)
        const snapshot = await signIn(email, password)
        if(portal!=='admin' && (!snapshot.roles.length || !canSignInToPortal(portal,snapshot) && snapshot.roles.includes('driver') || snapshot.roles.includes('driver')&&snapshot.roles.includes('passenger')&&!returnTo)){
          window.location.assign('/workspace')
          return
        }
        const passengerCanContinueToDriverApplication = portal === 'driver'
          && snapshot.roles.includes('passenger')
          && !snapshot.roles.includes('driver')
        if (!canSignInToPortal(portal, snapshot) && !passengerCanContinueToDriverApplication) {
          if (portal === 'admin') await signOut()
          throw new Error(portal === 'driver'
            ? 'This account does not have approved Driver access yet. Apply using your passenger account.'
            : portal === 'admin'
              ? 'This account is not authorized for the administration portal.'
              : 'This account does not have Passenger access.')
        }
        window.location.assign(getPostAuthPath(returnTo ?? null, snapshot, portal))
      } else if (kind === 'register') {
        const signupReturnTo = portal === 'driver' ? '/driver-application' : returnTo ?? null
        const snapshot = await signUp(email, password, fullName, signupReturnTo, portal)
        if (snapshot) {
          window.location.assign(getPostAuthPath(signupReturnTo, snapshot, portal))
        } else {
          setVerify(true)
          setNotice(portal === 'driver'
            ? 'Driver account created. Confirm your email to continue to the Driver application.'
            : 'Account created. Check your email to confirm the address, then sign in.')
        }
      } else if (kind === 'forgot-password') {
        await requestPasswordReset(email, portal)
        setNotice('If an account exists for that email, a password reset link will be sent.')
      } else if (kind === 'reset-password') {
        if (password !== confirmPassword) {
          setError('The passwords do not match.')
          return
        }
        await updatePassword(password)
        setNotice('Your password has been updated. You can continue to your workspace.')
      }
    } catch (submitError) {
      if(portal!=='admin' && submitError instanceof Error && submitError.message==='email_not_confirmed'){setVerify(true);return}
      setError(toUserFacingError(submitError, 'We could not complete your request. Check your details and try again.', 'auth-form').message)
    } finally {
      setBusy(false)
    }
  }

  async function continueWithGoogle() {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const googleReturnTo = kind === 'register' && portal === 'driver'
        ? '/driver-application'
        : returnTo ?? (portal === 'driver' ? '/driver/overview' : portal === 'admin' ? '/admin/overview' : '/passenger/home')
      await signInWithGoogle(googleReturnTo, portal)
    } catch (signInError) {
      setError(signInError instanceof Error ? signInError.message : 'Could not sign in with Google.')
      setBusy(false)
    }
  }

  const isRegister = kind === 'register'
  const isForgot = kind === 'forgot-password'
  const isReset = kind === 'reset-password'
  const title = isRegister
    ? portal === 'driver' ? 'Create your Driver account' : 'Create your passenger account'
    : isForgot ? 'Reset your password'
      : isReset ? 'Choose a new password' : 'Welcome back'
  const returnQuery = returnTo ? `?next=${encodeURIComponent(returnTo)}` : ''
  const forgotQuery = `?${[
    returnTo ? `next=${encodeURIComponent(returnTo)}` : '',
    `portal=${portal}`,
  ].filter(Boolean).join('&')}`
  const loginPath = isRegister && portal === 'driver'
    ? '/driver/login?next=%2Fdriver-application'
    : `/${portal}/login${returnQuery}`

  if(verify)return <VerifyEmail email={email.trim()} back={()=>setVerify(false)}/>
  if (kind === 'preview' || mode === 'preview') {
    return (
      <main className="auth-page">
        <section className="auth-card" aria-labelledby="auth-title">
          <div className="auth-top-actions"><button className="icon-button" type="button" onClick={toggleTheme} aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}>{theme === 'light' ? <Moon /> : <Sun />}</button></div>
          <a className="entry-brand" href="/" aria-label="SureSeat Ghana home">
            <span className="brand-mark">S</span>
            <span>Sure<span className="brand-gold">Seat</span><span className="brand-country"> Ghana</span></span>
          </a>
          <span className="auth-icon"><ShieldCheck /></span>
          <p className="eyebrow">{portal.toUpperCase()} PORTAL</p>
          <h1 id="auth-title">Authentication is off in preview mode</h1>
          <p className="entry-detail">This local preview does not connect to an account. Continue to explore the passenger experience.</p>
          <a className="button button-primary auth-submit" href="/passenger/home">Continue to preview <ArrowRight /></a>
          <a className="auth-back-link" href="/">Back to SureSeat Ghana home</a>
        </section>
      </main>
    )
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-top-actions"><button className="icon-button" type="button" onClick={toggleTheme} aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}>{theme === 'light' ? <Moon /> : <Sun />}</button></div>
        <a className="entry-brand" href="/" aria-label="SureSeat Ghana home">
          <span className="brand-mark">S</span>
          <span>Sure<span className="brand-gold">Seat</span><span className="brand-country"> Ghana</span></span>
        </a>
        <span className="auth-icon"><ShieldCheck /></span>
        <p className="eyebrow">{portal === 'admin' ? 'SECURE ADMINISTRATION PORTAL' : `${portal.toUpperCase()} PORTAL`}</p>
        <h1 id="auth-title">{portal === 'admin' && kind === 'login'
          ? 'Welcome to SureSeat Administration'
          : portal === 'driver' && kind === 'login' ? 'Driver sign in' : title}</h1>
        <p className="entry-detail">
          {isRegister
            ? portal === 'driver'
              ? 'Create an account to submit your driver application. Driving tools unlock after approval.'
              : 'Create an account to book trips, manage your tickets and keep track of payments.'
            : isForgot
              ? 'Enter the email address on your account and we will send a password reset link if it is registered.'
              : isReset
                ? 'Choose a new password with at least 8 characters.'
                : portal === 'admin' && kind === 'login'
                  ? 'Sign in with an authorized staff account to manage SureSeat Ghana.'
                  : portal === 'driver'
                  ? 'Sign in to view your driver workspace and assigned trips.'
                  : 'Sign in to manage your bookings, boarding passes and account.'}
        </p>

        {error && <p className="auth-feedback auth-error" role="alert">{error}</p>}
        {notice && <p className="auth-feedback auth-success" role="status">{notice}</p>}

        {!notice || (!isRegister && !isForgot && !isReset) ? (
          <>
          {(kind === 'login' || kind === 'register') && portal !== 'admin' && (
            <>
              <button className="button button-secondary auth-submit google-auth-button" type="button" onClick={() => void continueWithGoogle()} disabled={busy}>
                <GoogleMark />{busy ? 'Connecting to Google…' : 'Continue with Google'}
              </button>
              <div className="auth-divider"><span>or continue with email</span></div>
            </>
          )}
          <form className="auth-form" onSubmit={(event) => void submit(event)}>
            {isRegister && (
              <label className="field">Full name
                <input autoComplete="name" value={fullName} onChange={(event) => setFullName(event.target.value)} required maxLength={120} />
              </label>
            )}
            {!isReset && (
              <label className="field">Email address
                <input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
              </label>
            )}
            {!isForgot && (
              <div className="field">
                <label htmlFor="auth-password">{isReset ? 'New password' : 'Password'}</label>
                <span className="password-input-wrap">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={isRegister ? 'new-password' : isReset ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    minLength={8}
                    required
                  />
                  <button className="password-visibility" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} onClick={() => setShowPassword((visible) => !visible)}>
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </span>
              </div>
            )}
            {isReset && (
              <div className="field">
                <label htmlFor="confirm-password">Confirm new password</label>
                <span className="password-input-wrap">
                  <input id="confirm-password" type={showConfirmPassword ? 'text' : 'password'} autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={8} required />
                  <button className="password-visibility" type="button" aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'} aria-pressed={showConfirmPassword} onClick={() => setShowConfirmPassword((visible) => !visible)}>
                    {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </span>
              </div>
            )}
            {portal === 'admin' && kind === 'login' && <label className="remember-session-option"><input type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} />Keep me signed in on this device</label>}
            <button className="button button-primary auth-submit" type="submit" disabled={busy}>
              {busy ? 'Please wait…' : isRegister ? portal === 'driver' ? 'Create account & continue' : 'Create account' : isForgot ? 'Send reset link' : isReset ? 'Update password' : 'Sign in'}
              {!busy && <ArrowRight />}
            </button>
          </form>
          </>
        ) : null}

        <nav className="auth-links" aria-label="Account options">
          {kind === 'login' && <><a href={`/forgot-password${forgotQuery}`}>Forgot password?</a>{portal === 'passenger' && <><span>·</span><a href={`/passenger/register${returnQuery}`}>Create account</a><span>·</span><a href="/driver/register">Apply to drive</a></>}{portal === 'driver' && <><span>·</span><a href="/driver/register?next=%2Fdriver-application">New driver? Create Driver account</a></>}</>}
          {kind === 'register' && <><span>Already registered?</span><a href={loginPath}>Sign in</a></>}
          {(isForgot || isReset) && <a href={loginPath}>Back to sign in</a>}
        </nav>
        <a className="auth-back-link" href="/">Back to SureSeat Ghana home</a>
      </section>
    </main>
  )
}

function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" focusable="false">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.9c-.58 2.96-2.26 5.48-4.76 7.18l7.73 6C44.38 38.07 46.98 31.8 46.98 24.55Z" />
      <path fill="#FBBC05" d="M10.53 28.59A14.4 14.4 0 0 1 9.75 24c0-1.59.27-3.13.76-4.59l-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.88.93 7.55 2.56 10.78l7.97-6.19Z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.9-5.8l-7.73-6c-2.14 1.44-4.88 2.3-8.17 2.3-6.26 0-11.57-4.22-13.46-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z" />
    </svg>
  )
}
