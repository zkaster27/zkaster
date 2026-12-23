import { useEffect, useRef, useState } from 'react'
import { isWorkspace } from './routes'
import { Access } from '../privacy/Access'
import { Orbit } from './Orbit'
import type { Account } from './identity'
import mark from './assets/mark.png'
import '../live/site.css'
import '../privacy/privacy.css'
import './workspace.css'
import './pen.css'

const load = () => import('./Workspace')
function prepare() {
  void import('../privacy/backup').catch(() => {})
  void load()
    .then((module) => module.preload(location.pathname))
    .catch(() => {})
}
type Session = {
  Workspace: typeof import('./Workspace').default
  account: Account
  controller: AbortController
  setup: boolean
}
export function Entry() {
  const [session, setSession] = useState<Session>()
  const [minutes, setMinutes] = useState(10)
  const active = useRef<Session | undefined>(undefined)
  const generation = useRef(0)
  const file = useRef<string | undefined>(undefined)
  const warmed = useRef(false)
  function warm() {
    if (warmed.current) return
    warmed.current = true
    prepare()
  }
  function lock() {
    ++generation.current
    const current = active.current
    if (current) {
      current.controller.abort()
      current.account.seed.fill(0)
      file.current = current.account.raw
      active.current = undefined
      setSession(undefined)
    }
  }
  useEffect(() => {
    window.addEventListener('pagehide', lock)
    const checkRoute = () => {
      if (!active.current && !isWorkspace(location)) location.reload()
    }
    window.addEventListener('popstate', checkRoute)
    return () => {
      window.removeEventListener('pagehide', lock)
      window.removeEventListener('popstate', checkRoute)
      lock()
    }
  }, [])
  useEffect(() => {
    if (!session) document.title = 'Account · blindside'
  }, [session])
  if (session) {
    const { Workspace, account, setup } = session
    return (
      <Workspace a={account} initialSetup={setup} onLock={lock} minutes={minutes} setMinutes={setMinutes} />
    )
  }
  return (
    <div className="stealth-site one setup">
      <Orbit />
      <main className="container pv-page">
        <div
          className="access-card"
          onFocusCapture={warm}
          onInputCapture={warm}
          onPointerDown={warm}
          onSubmitCapture={warm}
        >
          <img className="seat" src={mark} alt="blindside" />
          <Access
            unified
            sessionFile={file.current}
            forget={() => {
              file.current = undefined
            }}
            unlock={async (seed, raw, source) => {
              const attempt = ++generation.current
              const { default: Workspace, ownerOf } = await load()
              if (attempt !== generation.current) {
                seed.fill(0)
                return
              }
              const controller = new AbortController()
              const account = { seed, raw, owner: ownerOf(seed), signal: controller.signal }
              const next = {
                Workspace,
                controller,
                account,
                setup: import.meta.env.STEALTH_PRIVATE && source === 'verify' && location.pathname === '/app',
              }
              active.current = next
              setSession(next)
            }}
          />
        </div>
      </main>
    </div>
  )
}
