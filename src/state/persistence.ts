/**
 * Local project persistence.
 *
 * Only the project structure is stored — never media. Imported photos live in memory
 * as decoded bitmaps and cannot be revived from localStorage, so a saved project is
 * restored **only** when every asset it references is still available. Otherwise the
 * demo project loads instead. That rule exists so the editor can never open into a
 * timeline full of clips that render nothing.
 */

import type { Project } from './types'
import { assetRegistry } from '../media/assetRegistry'

const PROJECT_KEY = 'sms.project.v1'
const ONBOARDING_KEY = 'sms.onboarding.v1'

export function saveProject(project: Project): boolean {
  try {
    localStorage.setItem(PROJECT_KEY, JSON.stringify(project))
    return true
  } catch {
    return false
  }
}

/** localStorage throws in private-mode Safari and when storage is disabled. */
function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function loadProject(): Project | null {
  const raw = readRaw(PROJECT_KEY)
  if (!raw) return null

  let project: Project
  try {
    project = JSON.parse(raw) as Project
  } catch {
    return null
  }

  if (!project?.clips || !Array.isArray(project.clips) || !Array.isArray(project.tracks)) {
    return null
  }

  // Reject the save if any referenced media is gone.
  const missing = project.clips.some((clip) => {
    if (!clip.assetId) return false
    return !assetRegistry.has(clip.assetId)
  })
  if (missing) return null

  return project
}

export function clearSavedProject() {
  try {
    localStorage.removeItem(PROJECT_KEY)
  } catch {
    /* storage unavailable — nothing to clear */
  }
}

export function hasSeenOnboarding(): boolean {
  return readRaw(ONBOARDING_KEY) === 'done'
}

export function markOnboardingSeen() {
  try {
    localStorage.setItem(ONBOARDING_KEY, 'done')
  } catch {
    /* storage unavailable — the tour simply shows again next time */
  }
}
