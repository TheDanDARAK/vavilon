import { useEffect, useRef, useState } from 'react'
import type { UpdaterPhase, UpdaterState } from '../../../shared/types'

/**
 * Floating notification for over-the-air updates. Appears as soon as a newer
 * release is found, shows download progress, and offers a one-click install —
 * the user never has to leave the launcher.
 */
export function UpdateBanner(): React.JSX.Element | null {
  const [state, setState] = useState<UpdaterState | null>(null)
  const [hidden, setHidden] = useState(false)
  const lastPhase = useRef<UpdaterPhase | null>(null)

  useEffect(() => {
    void window.api.getUpdaterState().then(
      (initial) => {
        lastPhase.current = initial.phase
        setState(initial)
      },
      () => undefined
    )
    return window.api.onUpdaterState((next) => {
      setState(next)
      // progress ticks must not undo a user's "hide"; only a transition to a
      // fresh actionable phase resurfaces the banner
      const actionable = next.phase === 'available' || next.phase === 'downloaded'
      if (actionable && next.phase !== lastPhase.current) setHidden(false)
      lastPhase.current = next.phase
    })
  }, [])

  const phase = state?.phase
  const visible =
    !!state &&
    !hidden &&
    phase !== 'idle' &&
    phase !== 'checking' &&
    phase !== 'not-available' &&
    phase !== 'error'

  // the banner owns the bottom-right corner while it is shown; lift the
  // feedback toasts above it instead of letting them cover its buttons
  useEffect(() => {
    document.body.classList.toggle('has-update-banner', visible)
    return () => document.body.classList.remove('has-update-banner')
  }, [visible])

  if (!state || !visible) return null

  return (
    <div className={`update-banner phase-${phase}`}>
      {phase === 'available' && (
        <>
          <span className="update-text">⬇ Доступно обновление {state.latest}</span>
          <button className="btn btn-primary" onClick={() => void window.api.downloadUpdate()}>
            Скачать
          </button>
        </>
      )}
      {phase === 'downloading' && (
        <>
          <span className="update-text">
            Загрузка обновления {state.latest} — {state.percent ?? 0}%
          </span>
          <div className="update-bar">
            <div className="update-bar-fill" style={{ width: `${state.percent ?? 0}%` }} />
          </div>
        </>
      )}
      {phase === 'downloaded' && (
        <>
          <span className="update-text">
            Обновление {state.latest} готово{state.portable ? ' (portable: откроется установщик)' : ''}
          </span>
          <button className="btn btn-primary" onClick={() => void window.api.installUpdate()}>
            Установить и перезапустить
          </button>
        </>
      )}
      <button className="icon-btn update-close" title="Скрыть" onClick={() => setHidden(true)}>
        ✕
      </button>
    </div>
  )
}
