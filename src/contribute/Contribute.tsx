import { Brand } from '../Brand'
import { useEffect, useRef, useState } from 'react'
import { Check, Download, Fingerprint, Share2, ShieldCheck, LoaderCircle, RefreshCw } from 'lucide-react'
import previous from './round-1.json'
import './contribute.css'

type Step = 'load' | 'ready' | 'running' | 'finishing' | 'done' | 'error'
const status = {
  load: 'Checking the first contribution…',
  ready: 'Round 1 verified',
  running: 'Adding your randomness…',
  finishing: 'Finishing the contribution…',
  done: 'Contribution ready',
  error: 'Contribution interrupted',
}
export default function Contribute() {
  const [step, set] = useState<Step>('load')
  const [result, save] = useState<{ file: File; url: string; hash: string }>()
  const [issue, notice] = useState('')
  const worker = useRef<Worker | null>(null)
  useEffect(() => {
    document.title = 'Contribute · blindside'
    let url = '',
      timer: number
    let task: Worker
    function stop() {
      clearTimeout(timer)
      task?.terminate()
      worker.current = null
    }
    function fail() {
      stop()
      set('error')
    }
    try {
      task = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      worker.current = task
      task.onerror = fail
      task.onmessageerror = fail
      task.onmessage = ({ data }) => {
        if (data.step === 'error') return fail()
        if (data.step === 'ready') clearTimeout(timer)
        if (data.step === 'done') {
          stop()
          const file = new File([data.archive], 'blindside-round-2.zip', { type: 'application/zip' })
          url = URL.createObjectURL(file)
          save({ file, url, hash: data.transcriptHash })
        }
        set(data.step)
      }
      timer = window.setTimeout(fail, 90000)
      task.postMessage('load')
    } catch {
      fail()
    }
    return () => {
      stop()
      if (url) URL.revokeObjectURL(url)
    }
  }, [])
  const busy = step === 'running' || step === 'finishing'
  useEffect(() => {
    if (!busy) return
    const id = window.setTimeout(() => {
      worker.current?.terminate()
      set('error')
    }, 300000)
    return () => clearTimeout(id)
  }, [busy])
  const share = async () => {
    if (!result) return
    try {
      await navigator.share({ files: [result.file] })
    } catch (e) {
      if (!(e instanceof Error && e.name === 'AbortError'))
        notice('Use Download ZIP, then attach it from Files.')
    }
  }
  return (
    <main className="ceremony">
      <header>
        <Brand />
      </header>
      <section>
        <div className="ceremony-mark">{result ? <Check size={32} /> : <Fingerprint size={34} />}</div>
        <small>Vault setup · Round 2</small>
        <h1>{result ? 'Save your contribution' : 'Contribute to blindside'}</h1>
        <p>
          {result
            ? 'Attach the ZIP to the original chat. It contains two public files for verification. Keep this page open until you’ve saved it.'
            : 'Your phone adds fresh randomness to the privacy vault’s proof setup. No account, wallet or payment is needed.'}
        </p>
        <div className="ceremony-state" role="status">
          {busy || step === 'load' ? (
            <LoaderCircle size={18} className="spin" />
          ) : step === 'error' ? (
            <RefreshCw size={18} />
          ) : (
            <ShieldCheck size={18} />
          )}
          {status[step]}
        </div>
        {result ? (
          <>
            <a className="btn primary" href={result.url} download={result.file.name}>
              <Download size={18} />
              Download ZIP · 7 MB
            </a>
            {navigator.canShare?.({ files: [result.file] }) && (
              <button onClick={share}>
                <Share2 size={18} />
                Share ZIP
              </button>
            )}
            {issue && <p role="alert">{issue}</p>}
            <small>Round 2 fingerprint</small>
            <code>{result.hash}</code>
          </>
        ) : step === 'error' ? (
          <>
            <p>
              Open this link in Safari or Chrome, check your connection and try again. No file was submitted.
            </p>
            <button onClick={() => location.reload()}>Retry</button>
          </>
        ) : (
          <>
            <p>
              {busy
                ? 'Keep this tab open and your screen awake. This can take a few minutes.'
                : step === 'ready'
                  ? 'You can now switch to airplane mode. Keep this tab open while your phone works.'
                  : 'Downloading the 7 MB public setup file. Stay connected until it’s verified.'}
            </p>
            <button
              className="primary"
              disabled={step !== 'ready'}
              onClick={() => {
                if (!worker.current) return
                set('running')
                worker.current.postMessage('start')
              }}
            >
              {busy ? 'Working…' : 'Contribute'}
            </button>
            <details>
              <summary>Round 1 fingerprint</summary>
              <code>{previous.transcriptHash}</code>
            </details>
          </>
        )}
      </section>
      <footer>Randomness stays on this device. Nothing is uploaded automatically.</footer>
    </main>
  )
}
