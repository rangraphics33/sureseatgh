import { createContext, useContext } from 'react'
import type { AuthSnapshot, DriverApplicationInput } from '../../services/auth.ts'
import type { AuthPortal } from './access.ts'

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'error' | 'preview'
export type AuthMode = 'preview' | 'supabase' | 'invalid'

export interface AuthContextValue {
  mode: AuthMode
  status: AuthStatus
  snapshot: AuthSnapshot | null
  error: string
  refresh: () => Promise<AuthSnapshot | null>
  signIn: (email: string, password: string) => Promise<AuthSnapshot>
  signInWithGoogle: (returnTo?: string | null, portal?: AuthPortal) => Promise<void>
  signUp: (email: string, password: string, fullName: string, returnTo?: string | null, portal?: AuthPortal) => Promise<AuthSnapshot | null>
  signOut: () => Promise<void>
  requestPasswordReset: (email: string, portal?: AuthPortal) => Promise<void>
  updatePassword: (password: string) => Promise<void>
  updateOwnProfile: (input: { fullName: string; phone: string }) => Promise<void>
  updateOwnEmail: (email: string, portal?: AuthPortal) => Promise<void>
  updateProfilePhoto: (file: File) => Promise<boolean>
  applyForDriver: (input: DriverApplicationInput) => Promise<string>
  submitIdentityVerification: (file: File) => Promise<void>
}

export const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used within AuthProvider.')
  return context
}
