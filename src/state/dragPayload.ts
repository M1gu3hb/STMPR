/** Drag-and-drop contract between the sidebar panels and the timeline. */

export type DragPayload =
  | { type: 'assets'; assetIds: string[] }
  | { type: 'effect'; effectId: string }
  | { type: 'sound'; soundId: string }
  | { type: 'text'; presetId: string; content: string }
  | { type: 'preset'; presetId: string }

export const DRAG_MIME = 'application/x-stopmotion-studio'

export function setDragPayload(event: React.DragEvent, payload: DragPayload) {
  event.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload))
  // Some browsers refuse a drag with no text/plain entry.
  event.dataTransfer.setData('text/plain', payload.type)
  event.dataTransfer.effectAllowed = 'copy'
}

export function readDragPayload(event: React.DragEvent): DragPayload | null {
  const raw = event.dataTransfer.getData(DRAG_MIME)
  if (!raw) return null
  try {
    return JSON.parse(raw) as DragPayload
  } catch {
    return null
  }
}

export function payloadIsAudio(payload: DragPayload): boolean {
  return payload.type === 'sound'
}
