import { useEffect, useRef } from 'react'
import fragment from './assets/orbit.frag?raw'

export function Orbit() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'low-power' })
    if (!gl) return
    const program = gl.createProgram()
    if (!program) return
    for (const [kind, source] of [
      [gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(kind)!
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program)
      return
    }
    gl.useProgram(program)
    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const pos = gl.getAttribLocation(program, 'p')
    gl.enableVertexAttribArray(pos)
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0)
    const loc = (key: string) => gl.getUniformLocation(program, key)
    const tm = loc('tm'),
      pointer = loc('pointer'),
      res = loc('res')
    gl.uniform1f(loc('speed'), 0.92)
    gl.uniform1f(loc('response'), 0.72)
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0,
      last = -Infinity,
      visible = true
    function draw(now: number) {
      if (now - last >= 32) {
        gl!.uniform1f(tm, reduced.matches ? 0 : now / 1000)
        gl!.drawArrays(gl!.TRIANGLES, 0, 3)
        last = now
      }
      if (!reduced.matches && visible && !document.hidden) frame = requestAnimationFrame(draw)
    }
    function restart() {
      cancelAnimationFrame(frame)
      last = -Infinity
      draw(performance.now())
    }
    function move(e: PointerEvent) {
      if (reduced.matches) return
      const b = canvas.getBoundingClientRect()
      gl!.uniform2f(
        pointer,
        ((e.clientX - b.left) * canvas.width) / b.width,
        ((b.bottom - e.clientY) * canvas.height) / b.height,
      )
    }
    const size = new ResizeObserver(() => {
      const scale = Math.min(devicePixelRatio, 1.5)
      canvas.width = canvas.clientWidth * scale
      canvas.height = canvas.clientHeight * scale
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.uniform2f(res, canvas.width, canvas.height)
      restart()
    })
    const view = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting
      restart()
    })
    size.observe(canvas)
    view.observe(canvas)
    reduced.addEventListener('change', restart)
    document.addEventListener('visibilitychange', restart)
    window.addEventListener('pointermove', move)
    return () => {
      cancelAnimationFrame(frame)
      size.disconnect()
      view.disconnect()
      reduced.removeEventListener('change', restart)
      document.removeEventListener('visibilitychange', restart)
      window.removeEventListener('pointermove', move)
      gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
    }
  }, [])
  return <canvas ref={ref} className="orbit" aria-hidden="true" />
}
