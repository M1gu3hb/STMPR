/**
 * Tiny preferences. localStorage is allowed here — and only here — because these are
 * a few bytes of flags, never project data or media (that all lives in IndexedDB).
 */

const ONBOARDING_KEY = 'sms.onboarding.v1'
const LAST_PROJECT_KEY = 'sms.lastProject.v1'

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* storage unavailable — the preference simply does not stick */
  }
}

export function hasSeenOnboarding(): boolean {
  return read(ONBOARDING_KEY) === 'done'
}

export function markOnboardingSeen() {
  write(ONBOARDING_KEY, 'done')
}

export function lastOpenProjectId(): string | null {
  return read(LAST_PROJECT_KEY)
}

export function rememberOpenProject(id: string) {
  write(LAST_PROJECT_KEY, id)
}
