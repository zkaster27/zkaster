import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Eye, EyeOff, Ellipsis, Download, FileKey2, KeyRound, Lock, ShieldCheck } from 'lucide-react'
import { readEnvelope } from './envelope'

const savedId = 'stealth.private.encrypted-wallet.v3'
const backupName = (raw: string) => 'blindside-wallet-' + readEnvelope(raw).salt.slice(2, 10) + '.json'
export function download(raw: string) {
  const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = backupName(raw)
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}
export function rememberBackup(raw: string) {
  readEnvelope(raw)
  localStorage.setItem(savedId, raw)
}
export function saved() {
  try {
    const raw = localStorage.getItem(savedId)
    if (raw && readEnvelope(raw)) return raw
  } catch {
    /* The encrypted file can still be opened. */
  }
  return ''
}
export function Access({
  unlock,
  hint,
  verificationOnly,
  unified,
  sessionFile,
  forget,
}: {
  forget?: () => void
  sessionFile?: string
  unified?: boolean
  verificationOnly?: boolean
  unlock: (seed: Uint8Array, raw: string, source: 'saved' | 'open' | 'verify') => void | Promise<void>
  hint?: string
}) {
  const mounted = useRef(true)
  const attempt = useRef(0)
  const [visible, reveal] = useState(false)
  const [stored, save] = useState(() => sessionFile || saved())
  const [mode, select] = useState<'saved' | 'create' | 'open' | 'verify'>(stored ? 'saved' : 'create')
  const [raw, file] = useState('')
  const [password, phrase] = useState('')
  const [repeat, confirm] = useState('')
  const [remember, keep] = useState(false)
  const [downloaded, record] = useState(false)
  const [checked, accept] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, report] = useState('')
  function reset(next: typeof mode) {
    reveal(false)
    select(next)
    phrase('')
    confirm('')
    accept(false)
    record(false)
    file('')
    report('')
    keep(false)
  }
  useEffect(() => {
    mounted.current = true
    const hide = () => {
      attempt.current++
      reveal(false)
      phrase('')
      confirm('')
    }
    window.addEventListener('pagehide', hide)
    return () => {
      mounted.current = false
      window.removeEventListener('pagehide', hide)
    }
  }, [])
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const current = ++attempt.current
    setBusy(true)
    report('')
    try {
      const { createBackup, unlockBackup } = await import('./backup')
      if (!mounted.current || current !== attempt.current) return
      if (mode === 'create') {
        if (!unified && password !== repeat) throw Error('The two passphrases do not match.')
        const data = await createBackup(password)
        if (!mounted.current || current !== attempt.current) return
        reset('verify')
        file(data)
      } else {
        if (mode === 'verify' && (!downloaded || !checked)) return
        const data = mode === 'saved' ? stored : raw
        const seed = await unlockBackup(data, password)
        if (!mounted.current || current !== attempt.current) {
          seed.fill(0)
          return
        }
        if (remember) {
          try {
            rememberBackup(data)
          } catch {
            seed.fill(0)
            throw Error('Browser storage is unavailable. Uncheck the save option to continue.')
          }
        }
        phrase('')
        try {
          await unlock(seed, data, mode)
        } catch (error) {
          seed.fill(0)
          throw error
        }
      }
    } catch (e) {
      report(
        e instanceof Error && e.constructor === Error
          ? e.message
          : 'The wallet is unavailable. Use a secure browser and try again.',
      )
    } finally {
      setBusy(false)
    }
  }
  if (unified) {
    const verify = mode === 'verify'
    const downloadStep = verify && !downloaded
    const create = mode === 'create'
    const opening = mode === 'open'
    const returning = mode === 'saved'
    const step = create ? 1 : downloadStep ? 2 : 3
    return (
      <form className={'setup-form one-stack' + (returning ? ' setup-saved' : '')} onSubmit={submit}>
        {(verify || create) && (
          <div className="setup-progress">
            Step {step} of 3
            <span aria-hidden="true">
              {[1, 2, 3].map((n) => (
                <i key={n} data-done={n <= step} />
              ))}
            </span>
          </div>
        )}
        <h1>
          {returning
            ? 'Sign in to blindside'
            : create
              ? 'Create your account'
              : downloadStep
                ? 'Save your backup'
                : verify
                  ? 'Check your backup'
                  : 'Restore your account'}
        </h1>
        {create && <p id="pass-hint">Use at least 12 characters. Your passphrase can’t be reset.</p>}
        {downloadStep && (
          <p>You’ll need this file and your passphrase to recover your account. Save them separately.</p>
        )}
        {verify && downloaded && <p>Choose the file you just saved and confirm your passphrase.</p>}
        {downloadStep ? (
          <>
            <div className="setup-file">
              <FileKey2 size={17} />
              {backupName(raw)}
            </div>
            <button
              type="button"
              className="primary"
              onClick={() => {
                download(raw)
                record(true)
              }}
            >
              <Download size={16} />
              Download backup
            </button>
          </>
        ) : (
          <>
            {(opening || verify) && (
              <label className="pv-field">
                Backup file
                <input
                  required
                  type="file"
                  accept=".json,application/json"
                  disabled={busy}
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    accept(false)
                    report('')
                    if (opening) file('')
                    if (!f) return
                    const current = ++attempt.current
                    setBusy(true)
                    try {
                      if (f.size > 2048) throw Error()
                      const data = await f.text()
                      if (!mounted.current || current !== attempt.current) return
                      readEnvelope(data)
                      if (verify && raw !== data) {
                        report(
                          'That file belongs to a different account. Choose the file you just downloaded.',
                        )
                        return
                      }
                      if (opening) file(data)
                      accept(true)
                    } catch {
                      report('Choose a valid blindside backup file.')
                    } finally {
                      setBusy(false)
                    }
                  }}
                />
              </label>
            )}
            <div className="pass-container">
              <label className="pv-field">
                Passphrase
                <span className="pass-input">
                  <input
                    aria-label="Passphrase"
                    aria-describedby={create ? 'pass-hint' : undefined}
                    type={visible ? 'text' : 'password'}
                    required
                    minLength={12}
                    maxLength={256}
                    autoFocus={returning}
                    autoComplete={create ? 'new-password' : 'current-password'}
                    disabled={busy}
                    value={password}
                    onChange={(e) => phrase(e.target.value)}
                  />
                </span>
              </label>
              <button
                type="button"
                className="icon pass-toggle"
                disabled={busy}
                onClick={() => reveal(!visible)}
                aria-label={visible ? 'Hide passphrase' : 'Show passphrase'}
              >
                {visible ? <Eye size={18} /> : <EyeOff size={18} />}
              </button>
            </div>
            {(opening || verify) && (
              <label className="pv-check">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={remember}
                  onChange={(e) => keep(e.target.checked)}
                />
                {stored
                  ? 'Replace the encrypted backup saved on this device.'
                  : 'Remember this account on this device.'}
              </label>
            )}
            {error && <p role="alert">{error}</p>}
            <button
              className="primary"
              disabled={busy || password.trim().length < 12 || ((verify || opening) && !checked)}
            >
              {busy
                ? 'One moment…'
                : create
                  ? 'Create account'
                  : returning
                    ? 'Sign in'
                    : verify
                      ? 'Verify backup'
                      : 'Restore account'}
            </button>
          </>
        )}
        {verify && (
          <div className="backup-links">
            {downloaded && (
              <button className="link" type="button" disabled={busy} onClick={() => download(raw)}>
                Download another copy
              </button>
            )}
            <button
              className="link"
              type="button"
              disabled={busy}
              onClick={() => reset(stored ? 'saved' : 'create')}
            >
              {stored ? 'Use saved account' : 'Start over'}
            </button>
          </div>
        )}
        {(opening || create) && (
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => reset(opening ? (stored ? 'saved' : 'create') : 'open')}
          >
            {opening ? (stored ? 'Use saved account' : 'Create account') : 'Restore from backup'}
          </button>
        )}
        {returning && (
          <>
            <button className="link" type="button" disabled={busy} onClick={() => reset('open')}>
              Restore from backup
            </button>
            <details className="setup-options">
              <summary aria-label="Account options" title="Account options">
                <Ellipsis />
              </summary>
              <button className="link" disabled={busy} type="button" onClick={() => reset('create')}>
                Create a separate account
              </button>
              {stored === saved() && (
                <button
                  className="link"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (
                      !window.confirm(
                        'Remove the encrypted backup from this browser? You’ll need your own backup file and passphrase to sign in again.',
                      )
                    )
                      return
                    try {
                      localStorage.removeItem(savedId)
                      forget?.()
                      save('')
                      reset('open')
                    } catch {
                      report('Could not remove the saved file.')
                    }
                  }}
                >
                  Forget this account on this device
                </button>
              )}
            </details>
          </>
        )}
        {create && stored && (
          <button className="link" disabled={busy} type="button" onClick={() => reset('saved')}>
            Use saved account
          </button>
        )}
      </form>
    )
  }
  return (
    <div className="pv-access">
      <section className="pv-intro">
        <div className="pv-mark">
          <FileKey2 size={28} />
        </div>
        <h1>
          {mode === 'saved'
            ? 'Welcome back'
            : mode === 'open'
              ? 'Restore your account'
              : mode === 'verify'
                ? 'Protect your account'
                : 'One account for BNB and perps'}
        </h1>
        <p>
          Your browser creates the keys for your shielded balance and a separate trading wallet. One encrypted
          file restores both. Your existing wallet stays separate.
        </p>
        {hint && <p className="pv-notice">{hint}</p>}
        <div className="pv-guide">
          <h3>
            <KeyRound size={17} />
            You control recovery
          </h3>
          <p>
            You need both your encrypted file and your passphrase to restore this account on another device.
            blindside cannot reset either one.
          </p>
          <h3>
            <ShieldCheck size={17} />
            What stays public
          </h3>
          <p>
            Deposits, withdrawals, gas payers and transaction timing are public. These details can link
            activity. A relay can see your network address.
          </p>
        </div>
      </section>
      <form className="pv-card pv-stack" onSubmit={submit}>
        {mode === 'verify' ? (
          <>
            <small>Step 2 of 3 · Recovery</small>
            <h2>Save your backup</h2>
            <p>
              Keep the encrypted file somewhere safe. Re-enter the passphrase to check that it unlocks your
              wallet.
            </p>
            <button
              className="weak"
              type="button"
              onClick={() => {
                download(raw)
                record(true)
              }}
            >
              <Download size={16} />
              Download backup
            </button>
            <label className="pv-check">
              <input
                type="checkbox"
                disabled={!downloaded}
                checked={checked}
                onChange={(e) => accept(e.target.checked)}
              />
              I saved my backup and passphrase separately.
            </label>
          </>
        ) : (
          <>
            {mode === 'create' && <small>Step 1 of 3 · Create</small>}
            <div className="pv-tabs" aria-label="Wallet access">
              {stored && (
                <button
                  type="button"
                  aria-pressed={mode === 'saved'}
                  disabled={busy}
                  onClick={() => reset('saved')}
                >
                  Saved
                </button>
              )}
              <button
                type="button"
                aria-pressed={mode === 'create'}
                disabled={busy}
                onClick={() => reset('create')}
              >
                Create account
              </button>
              <button
                type="button"
                aria-pressed={mode === 'open'}
                disabled={busy}
                onClick={() => reset('open')}
              >
                Open backup
              </button>
            </div>
            {mode === 'saved' && (
              <>
                <h2>{verificationOnly ? 'Verify saved backup' : 'Unlock account'}</h2>
                <p>Encrypted file · {readEnvelope(stored).salt.slice(2, 10)}</p>
                <button type="button" className="link" disabled={busy} onClick={() => download(stored)}>
                  Download backup
                </button>
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  onClick={() => {
                    if (
                      !window.confirm(
                        'Remove the saved file from this browser? Keep your own backup and passphrase before removing it.',
                      )
                    )
                      return
                    try {
                      localStorage.removeItem(savedId)
                      save('')
                      reset('open')
                    } catch {
                      report('Could not remove this saved wallet.')
                    }
                  }}
                >
                  Remove saved file
                </button>
              </>
            )}
            {mode === 'open' && (
              <>
                <h2>{verificationOnly ? 'Check your backup' : 'Restore your account'}</h2>
                <p>
                  {verificationOnly
                    ? 'Check that your passphrase opens this file on this device. Balance recovery requires an active vault.'
                    : 'The file is decrypted on this device. Your wallet scans the vault to rebuild your balance.'}
                </p>
                <label className="pv-field">
                  Backup file
                  <input
                    aria-label="Backup file"
                    type="file"
                    accept="application/json,.json"
                    required
                    disabled={busy}
                    onChange={async (e) => {
                      const selected = e.target.files?.[0]
                      file('')
                      report('')
                      if (!selected) return
                      if (selected.size > 2048) {
                        report('Choose a blindside wallet backup.')
                        return
                      }
                      const current = ++attempt.current
                      setBusy(true)
                      try {
                        const data = await selected.text()
                        if (!mounted.current || current !== attempt.current) return
                        readEnvelope(data)
                        file(data)
                      } catch {
                        report('Choose a valid blindside wallet backup.')
                      } finally {
                        setBusy(false)
                      }
                    }}
                  />
                </label>
              </>
            )}
            {mode === 'create' && (
              <>
                <h2>Protect your wallet</h2>
                <p>
                  Choose a unique passphrase of at least 12 characters. Your encrypted backup contains
                  separate spending and viewing keys.
                </p>
              </>
            )}
          </>
        )}
        <label className="pv-field">
          Passphrase
          <input
            type="password"
            autoComplete={mode === 'create' ? 'new-password' : 'current-password'}
            required
            maxLength={256}
            minLength={12}
            value={password}
            disabled={busy}
            onChange={(e) => phrase(e.target.value)}
          />
        </label>
        {mode === 'create' && (
          <label className="pv-field">
            Confirm passphrase
            <input
              type="password"
              autoComplete="new-password"
              required
              maxLength={256}
              minLength={12}
              value={repeat}
              disabled={busy}
              onChange={(e) => confirm(e.target.value)}
            />
          </label>
        )}
        {(mode === 'open' || mode === 'verify') && (
          <label className="pv-check">
            <input type="checkbox" checked={remember} onChange={(e) => keep(e.target.checked)} />
            {stored
              ? 'Replace the encrypted file saved on this browser.'
              : 'Remember this account on this device.'}
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <button
          className="primary"
          disabled={busy || !password || (mode === 'open' && !raw) || (mode === 'verify' && !checked)}
        >
          <Lock size={16} />
          {busy
            ? 'One moment…'
            : mode === 'create'
              ? 'Create backup'
              : verificationOnly
                ? 'Verify backup'
                : 'Unlock wallet'}
        </button>
        {mode === 'verify' && (
          <button type="button" disabled={busy} className="link" onClick={() => reset('create')}>
            Start over
          </button>
        )}
      </form>
    </div>
  )
}
