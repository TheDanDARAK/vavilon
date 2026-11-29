import { useState } from 'react'
import type { Game } from '../../../shared/types'
import { useFeedback } from '../lib/feedback'
import { errorText } from '../lib/errors'
import { SteamSearchField } from './SteamSearchField'

export function AddGameDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [name, setName] = useState('')
  const [exePath, setExePath] = useState('')
  const [appId, setAppId] = useState('')
  const [busy, setBusy] = useState(false)
  const { toast } = useFeedback()

  const pick = async (): Promise<void> => {
    const picked = await window.api.pickExe()
    if (picked) {
      setExePath(picked.exePath)
      if (!name) setName(picked.suggestedName)
    }
  }

  const save = async (): Promise<void> => {
    if (!exePath) return
    setBusy(true)
    try {
      const game: Partial<Game> & { exePath: string } = {
        name: name.trim() || undefined,
        exePath
      }
      const appIdNum = Number(appId)
      if (appId && Number.isInteger(appIdNum) && appIdNum > 0) game.appId = appIdNum
      const result = await window.api.addGame(game)
      if (result.duplicated) {
        toast(`«${result.game.name}» уже есть в библиотеке`, 'warning')
      } else if (result.game.appId) {
        // best-effort metadata pull; the library stays usable if it fails
        void window.api.syncGameMetadata(result.game.id)
      }
      onClose()
    } catch (e) {
      // a failed add must not leave the dialog stuck in the busy state
      toast(`Не удалось добавить игру: ${errorText(e)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h3>Добавить игру</h3>
        <SteamSearchField
          placeholder="Найти игру в Steam (заполнит имя и AppID)…"
          onPick={(h) => {
            setAppId(String(h.appId))
            setName(h.name)
          }}
        />
        <button className="btn" onClick={() => void pick()}>
          {exePath ? 'Выбрать другой exe…' : 'Выбрать exe-файл…'}
        </button>
        {exePath && <div className="path">{exePath}</div>}
        <label className="field">
          Название
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Название игры" />
        </label>
        <label className="field">
          Steam AppID (необязательно, для метаданных и достижений)
          <input
            value={appId}
            onChange={(e) => setAppId(e.target.value.replace(/\D/g, ''))}
            placeholder="например 1091500"
            inputMode="numeric"
          />
        </label>
        <div className="dialog-actions">
          <button className="btn" onClick={onClose}>
            Отмена
          </button>
          <button
            className="btn btn-primary"
            disabled={!exePath || busy}
            onClick={() => void save()}
          >
            Добавить
          </button>
        </div>
      </div>
    </div>
  )
}
