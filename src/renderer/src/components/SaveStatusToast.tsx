import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { SavesStatusPayload } from '../../../shared/types'

/**
 * Save/restore status popup.
 *
 * Rendered through a portal: the component lives inside the sidebar, which has
 * a backdrop-filter (creating a containing block for position: fixed) and
 * overflow-y: auto — a fixed toast there was clipped by the sidebar instead of
 * floating above the window.
 */
export function SaveStatusToast({
  event,
  onDone
}: {
  event: SavesStatusPayload
  onDone: () => void
}): React.JSX.Element {
  // keep the latest callback without restarting the timer on every parent render
  const doneRef = useRef(onDone)
  doneRef.current = onDone

  useEffect(() => {
    const timer = setTimeout(() => doneRef.current(), 4000)
    return () => clearTimeout(timer)
  }, [event])

  return createPortal(
    <div className={event.ok ? 'save-toast' : 'save-toast save-toast-error'}>
      <span className="save-toast-icon">{event.ok ? '💾' : '⚠️'}</span>
      <span className="save-toast-text">
        <b>{event.gameName}</b>
        {event.message ? ` — ${event.message}` : ''}
      </span>
    </div>,
    document.body
  )
}
