import { pair, type Coin, type Interval } from './market'
type Public = { coin: Coin; type: 'depth20' | 'markPrice@1s' | 'ticker' | `kline_${Interval}` }
type Listener = (data: Record<string, unknown>) => void
// The socket carries public quotes only. Each listener validates symbol and event time.
class Channel<S extends Public> {
  private topics = new Map<string, { subscription: S; listeners: Set<Listener> }>()
  private socket?: WebSocket
  private retry?: ReturnType<typeof setTimeout>
  private heartbeat?: ReturnType<typeof setInterval>
  private delay = 1000

  listen(subscription: S, listener: Listener) {
    const key = pair(subscription.coin).toLowerCase() + '@' + subscription.type
    let topic = this.topics.get(key)
    if (!topic) {
      topic = { subscription, listeners: new Set() }
      this.topics.set(key, topic)
      this.send('subscribe', subscription)
    }
    topic.listeners.add(listener)
    this.connect()
    return () => {
      if (!topic.listeners.delete(listener) || topic.listeners.size) return
      this.topics.delete(key)
      if (this.topics.size) this.send('unsubscribe', subscription)
      else {
        clearTimeout(this.retry)
        this.retry = undefined
        this.delay = 1000
        this.disconnect()
      }
    }
  }

  private id = 0
  private send(method: 'subscribe' | 'unsubscribe', subscription: S) {
    if (this.socket?.readyState === 1)
      this.socket.send(
        JSON.stringify({
          method: method.toUpperCase(),
          params: [pair(subscription.coin).toLowerCase() + '@' + subscription.type],
          id: ++this.id,
        }),
      )
  }

  private disconnect() {
    clearInterval(this.heartbeat)
    const old = this.socket
    this.socket = undefined
    old?.close()
    if (this.topics.size && !this.retry) {
      this.retry = setTimeout(
        () => {
          this.retry = undefined
          this.connect()
        },
        this.delay + Math.random() * 250,
      )
      this.delay = Math.min(30000, this.delay * 2)
    }
  }

  private connect() {
    if (this.socket || this.retry || !this.topics.size || typeof WebSocket === 'undefined') return
    let socket: WebSocket
    try {
      socket = new WebSocket('wss://fstream.asterdex.com/stream')
    } catch {
      this.disconnect()
      return
    }
    this.socket = socket
    let last = Date.now()
    this.heartbeat = setInterval(() => {
      if (Date.now() - last > 35000) this.disconnect()
    }, 20000)
    socket.onclose = socket.onerror = () => {
      if (this.socket === socket) this.disconnect()
    }
    socket.onopen = () => {
      if (this.socket !== socket) return
      socket.send(JSON.stringify({ method: 'SUBSCRIBE', params: [...this.topics.keys()], id: ++this.id }))
    }
    socket.onmessage = (event) => {
      if (this.socket !== socket || typeof event.data !== 'string') return
      try {
        const { stream, data } = JSON.parse(event.data)
        const topic = this.topics.get(stream)
        if (
          !topic ||
          data?.s !== pair(topic.subscription.coin) ||
          !Number.isSafeInteger(data.E) ||
          Math.abs(Date.now() - data.E) > 10000
        )
          return
        last = Date.now()
        this.delay = 1000
        for (const listener of topic.listeners) listener(data)
      } catch {
        // Malformed packets cannot extend a snapshot's lifetime.
      }
    }
  }
}
export const publicFeed = new Channel<Public>()
