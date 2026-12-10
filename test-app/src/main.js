import { parseString, denormalise, toSVG, config } from 'dxf'
import entityToPolyline from 'dxf/lib/entityToPolyline'
import applyTransforms from 'dxf/lib/applyTransforms'

import sampleStress from './samples/fit-point-stress-test.dxf?raw'
import sampleFitPoints from './samples/spline-fit-points.dxf?raw'
import sampleSplines from './samples/splines.dxf?raw'
import sampleFloorplan from './samples/floorplan.dxf?raw'

const SAMPLES = {
  'fit-point-stress-test.dxf': sampleStress,
  'spline-fit-points.dxf': sampleFitPoints,
  'splines.dxf': sampleSplines,
  'floorplan.dxf': sampleFloorplan,
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const COLORS = {
  fit: '#e5534b', // fit points
  ctrl: '#2f81f7', // control points
  native: '#f0883e', // splines that came with control points
  rebuilt: '#bf3989', // splines the fork rebuilt from fit points
}

const $ = (id) => document.getElementById(id)
const viewer = $('viewer')
const drop = $('drop')
const summary = $('summary')

let current = null // { name, svgText, svg, home, view, overlays }

// ---------------------------------------------------------------- loading

$('file').addEventListener('change', (e) => {
  const file = e.target.files[0]
  if (file) readFile(file)
  e.target.value = ''
})

for (const name of Object.keys(SAMPLES)) {
  const opt = document.createElement('option')
  opt.value = name
  opt.textContent = name
  $('samples').appendChild(opt)
}
$('samples').addEventListener('change', (e) => {
  const name = e.target.value
  e.target.value = ''
  if (name) load(name, SAMPLES[name], SAMPLES[name].length)
})

viewer.addEventListener('dragover', (e) => {
  e.preventDefault()
  viewer.classList.add('over')
})
viewer.addEventListener('dragleave', () => viewer.classList.remove('over'))
viewer.addEventListener('drop', (e) => {
  e.preventDefault()
  viewer.classList.remove('over')
  const file = e.dataTransfer.files[0]
  if (file) readFile(file)
})

function readFile(file) {
  const reader = new FileReader()
  reader.onload = () => load(file.name, reader.result, file.size)
  reader.onerror = () => showError(`Could not read ${file.name}`)
  reader.readAsText(file)
}

/**
 * Runs fn while collecting what the library logs. The library only logs
 * warnings when config.verbose is on, and then also logs whole parsed objects
 * through console.info, so info is muted while this runs.
 */
function captureLogs(fn) {
  const logs = []
  const orig = { warn: console.warn, error: console.error, info: console.info }
  const fmt = (args) =>
    args.map((a) => (typeof a === 'string' ? a : safeJSON(a))).join(' ')
  console.warn = (...a) => logs.push({ level: 'warn', text: fmt(a) })
  console.error = (...a) => logs.push({ level: 'error', text: fmt(a) })
  console.info = () => {}
  config.verbose = true
  try {
    return { result: fn(), logs }
  } finally {
    config.verbose = false
    Object.assign(console, orig)
  }
}

function safeJSON(v) {
  try {
    const s = JSON.stringify(v)
    return s && s.length > 200 ? s.slice(0, 200) + '…' : s
  } catch (e) {
    return String(v)
  }
}

function load(name, text, size) {
  document.title = `${name} · DXF fork test viewer`
  let parsed, entities, svgText
  const timings = {}
  let logs = []
  try {
    let t = performance.now()
    ;({ result: parsed, logs } = captureLogs(() => parseString(text)))
    timings.parse = performance.now() - t

    t = performance.now()
    const r = captureLogs(() => denormalise(parsed))
    entities = r.result
    logs = logs.concat(r.logs)

    const r2 = captureLogs(() => toSVG(parsed))
    svgText = r2.result
    logs = logs.concat(r2.logs)
    timings.render = performance.now() - t
  } catch (err) {
    console.error(err)
    showError(`The library threw while reading ${name}:\n\n${err.stack || err}`)
    summary.innerHTML = ''
    return
  }

  const splines = analyseSplines(entities)
  showDrawing(name, svgText, splines)
  showSummary({ name, size, parsed, entities, splines, logs, timings })
}

function showError(msg) {
  current?.svg?.remove()
  current = null
  $('download').disabled = true
  drop.textContent = msg
  drop.className = 'error'
  drop.hidden = false
}

// ---------------------------------------------------------------- splines

/**
 * For each SPLINE, works out how the fork handled it and, when it was
 * rebuilt from fit points, how far the drawn curve passes from each fit point.
 */
function analyseSplines(entities) {
  return entities
    .filter((e) => e.type === 'SPLINE')
    .map((e) => {
      const transforms = e.transforms || []
      const hasFit = e.fitPoints && e.fitPoints.length > 0
      const fileHadCtrl = e.numberOfControlPoints > 0
      let kind
      if (!hasFit || fileHadCtrl) kind = 'native'
      else if (e.controlPoints.length > 0) kind = 'rebuilt'
      else kind = 'failed'

      let curve = []
      if (e.controlPoints.length > 0) {
        try {
          curve = entityToPolyline(e, { interpolationsPerSplineSegment: 20 })
        } catch (err) {
          kind = 'failed'
        }
      }
      const fit = hasFit ? e.fitPoints.map((p) => [p.x, p.y]) : []
      const ctrl = e.controlPoints.map((p) => [p.x, p.y])

      let maxDev = null
      let size = null
      if (kind === 'rebuilt' && curve.length > 1) {
        size = diag(curve)
        maxDev = maxGap(fit, curve, size)
      }

      return {
        entity: e,
        kind,
        maxDev,
        size,
        curve: applyTransforms(curve, transforms),
        fit: applyTransforms(fit, transforms),
        ctrl: applyTransforms(ctrl, transforms),
      }
    })
}

function diag(points) {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of points) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return Math.hypot(maxX - minX, maxY - minY)
}

/**
 * Largest distance from any of the points to the polyline. Segments are put
 * in a grid first, so a spline with thousands of fit points stays fast.
 */
function maxGap(points, line, size) {
  const cell = size / 64 || 1
  const grid = new Map()
  const key = (i, j) => i + ',' + j
  for (let k = 1; k < line.length; k++) {
    const [ax, ay] = line[k - 1]
    const [bx, by] = line[k]
    for (
      let i = Math.floor(Math.min(ax, bx) / cell);
      i <= Math.floor(Math.max(ax, bx) / cell);
      i++
    ) {
      for (
        let j = Math.floor(Math.min(ay, by) / cell);
        j <= Math.floor(Math.max(ay, by) / cell);
        j++
      ) {
        const kk = key(i, j)
        if (!grid.has(kk)) grid.set(kk, [])
        grid.get(kk).push(k)
      }
    }
  }
  let worst = 0
  for (const p of points) {
    const ci = Math.floor(p[0] / cell)
    const cj = Math.floor(p[1] / cell)
    let best = Infinity
    // Search rings of cells outwards until no closer segment can exist.
    for (let r = 0; r <= 64 && !(best <= (r - 1) * cell); r++) {
      for (let i = ci - r; i <= ci + r; i++) {
        for (let j = cj - r; j <= cj + r; j++) {
          if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== r) continue
          for (const k of grid.get(key(i, j)) || []) {
            best = Math.min(best, distToSegment(p, line[k - 1], line[k]))
          }
        }
      }
    }
    worst = Math.max(worst, best)
  }
  return worst
}

function distToSegment([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax
  const dy = by - ay
  const len2 = dx * dx + dy * dy
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

// ---------------------------------------------------------------- drawing

function showDrawing(name, svgText, splines) {
  current?.svg?.remove()
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml')
  const svg = document.importNode(doc.documentElement, true)
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  // Keep lines one pixel wide at any zoom.
  const root = svg.querySelector('g')
  root.setAttribute('stroke-width', '1')
  svg
    .querySelectorAll('path, line, polyline, polygon, circle, ellipse')
    .forEach((el) => el.setAttribute('vector-effect', 'non-scaling-stroke'))

  const [x, y, w, h] = svg.getAttribute('viewBox').split(/\s+/).map(Number)
  const pad = Math.max(w, h) * 0.03 || 1
  const home = { x: x - pad, y: y - pad, w: w + 2 * pad, h: h + 2 * pad }

  // Overlays share the drawing's coordinate system (y flipped).
  const overlay = (cls) => {
    const g = document.createElementNS(SVG_NS, 'g')
    g.setAttribute('transform', 'matrix(1,0,0,-1,0,0)')
    g.setAttribute('class', cls)
    g.setAttribute('fill', 'none')
    svg.appendChild(g)
    return g
  }
  const highlight = overlay('highlight')
  const ctrl = overlay('ctrl')
  const fit = overlay('fit')

  for (const s of splines) {
    if (s.curve.length > 1) {
      highlight.appendChild(
        pathEl(
          polyPath(s.curve),
          COLORS[s.kind === 'rebuilt' ? 'rebuilt' : 'native'],
          2.5,
        ),
      )
    }
  }
  const ctrlPts = splines.flatMap((s) => s.ctrl)
  const fitPts = splines.flatMap((s) => s.fit)
  if (ctrlPts.length)
    ctrl.appendChild(pathEl(dotsPath(ctrlPts), COLORS.ctrl, 5))
  // Faint control polygon so the order of control points is visible
  for (const s of splines) {
    if (s.ctrl.length > 1) {
      const p = pathEl(polyPath(s.ctrl), COLORS.ctrl, 0.75)
      p.setAttribute('stroke-dasharray', '3 3')
      ctrl.appendChild(p)
    }
  }
  if (fitPts.length) fit.appendChild(pathEl(dotsPath(fitPts), COLORS.fit, 7))

  drop.hidden = true
  viewer.appendChild(svg)
  current = {
    name,
    svgText,
    svg,
    home,
    view: { ...home },
    overlays: { highlight, ctrl, fit },
  }
  applyView()
  applyToggles()
  $('download').disabled = false
}

function pathEl(d, color, width) {
  const p = document.createElementNS(SVG_NS, 'path')
  p.setAttribute('d', d)
  p.setAttribute('stroke', color)
  p.setAttribute('stroke-width', width)
  p.setAttribute('stroke-linecap', 'round')
  p.setAttribute('stroke-linejoin', 'round')
  p.setAttribute('vector-effect', 'non-scaling-stroke')
  return p
}

const polyPath = (pts) => 'M' + pts.map(([x, y]) => `${x} ${y}`).join('L')
// Zero-length segments with round caps draw as dots of constant screen size.
const dotsPath = (pts) => pts.map(([x, y]) => `M${x} ${y}h0`).join('')

function applyView() {
  const { x, y, w, h } = current.view
  current.svg.setAttribute('viewBox', `${x} ${y} ${w} ${h}`)
}

function applyToggles() {
  viewer.classList.toggle('dark', $('dark').checked)
  if (!current) return
  const { highlight, ctrl, fit } = current.overlays
  fit.style.display = $('showFit').checked ? '' : 'none'
  ctrl.style.display = $('showCtrl').checked ? '' : 'none'
  highlight.style.display = $('highlight').checked ? '' : 'none'
}
for (const id of ['showFit', 'showCtrl', 'highlight', 'dark']) {
  $(id).addEventListener('change', applyToggles)
}

// ---------------------------------------------------------------- pan / zoom

function toDrawing(clientX, clientY) {
  const pt = current.svg.createSVGPoint()
  pt.x = clientX
  pt.y = clientY
  return pt.matrixTransform(current.svg.getScreenCTM().inverse())
}

viewer.addEventListener(
  'wheel',
  (e) => {
    if (!current) return
    e.preventDefault()
    const f = Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015))
    const p = toDrawing(e.clientX, e.clientY)
    const v = current.view
    current.view = {
      x: p.x - (p.x - v.x) * f,
      y: p.y - (p.y - v.y) * f,
      w: v.w * f,
      h: v.h * f,
    }
    applyView()
  },
  { passive: false },
)

let drag = null
viewer.addEventListener('pointerdown', (e) => {
  if (!current || e.button !== 0) return
  drag = { start: toDrawing(e.clientX, e.clientY) }
  viewer.setPointerCapture(e.pointerId)
  viewer.classList.add('dragging')
})
viewer.addEventListener('pointermove', (e) => {
  if (!drag) return
  const p = toDrawing(e.clientX, e.clientY)
  current.view.x -= p.x - drag.start.x
  current.view.y -= p.y - drag.start.y
  applyView()
})
const endDrag = () => {
  drag = null
  viewer.classList.remove('dragging')
}
viewer.addEventListener('pointerup', endDrag)
viewer.addEventListener('pointercancel', endDrag)

const zoomToFit = () => {
  if (!current) return
  current.view = { ...current.home }
  applyView()
}
viewer.addEventListener('dblclick', zoomToFit)
$('fit').addEventListener('click', zoomToFit)

$('download').addEventListener('click', () => {
  if (!current) return
  const blob = new Blob([current.svgText], { type: 'image/svg+xml' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = current.name.replace(/\.dxf$/i, '') + '.svg'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
})

// ---------------------------------------------------------------- summary

function countBy(items, key) {
  const m = new Map()
  for (const it of items) {
    const k = key(it) ?? '(none)'
    m.set(k, (m.get(k) || 0) + 1)
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1])
}

const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  )

const rows = (pairs) =>
  `<table>${pairs.map(([k, v]) => `<tr><td>${k}</td><td class="n">${v}</td></tr>`).join('')}</table>`

const fmtNum = (n) =>
  n === 0 ? '0' : Math.abs(n) >= 0.01 ? n.toFixed(3) : n.toExponential(1)

function showSummary({ name, size, parsed, entities, splines, logs, timings }) {
  const unsupported = new Map()
  const otherLogs = []
  for (const l of logs) {
    const m = l.text.match(/entity type not supported in SVG rendering: (\S+)/)
    if (m) unsupported.set(m[1], (unsupported.get(m[1]) || 0) + 1)
    else otherLogs.push(l)
  }

  const byKind = { native: [], rebuilt: [], failed: [] }
  splines.forEach((s) => byKind[s.kind].push(s))

  // A rebuilt spline should pass through its fit points. The curve is drawn
  // as 20 segments per span, so allow a tiny relative gap for that.
  const offCurve = byKind.rebuilt.filter(
    (s) => s.maxDev !== null && s.maxDev > s.size * 1e-3,
  )
  const worst = byKind.rebuilt.reduce(
    (w, s) =>
      s.maxDev !== null && (!w || s.maxDev / s.size > w.maxDev / w.size)
        ? s
        : w,
    null,
  )

  let html = `<h2>${esc(name)}</h2>`
  html += rows([
    ['File size', `${(size / 1024).toFixed(1)} KB`],
    ['Parse time', `${timings.parse.toFixed(0)} ms`],
    ['Render time', `${timings.render.toFixed(0)} ms`],
    ['Layers', Object.keys(parsed.tables?.layers || {}).length],
    ['Blocks', (parsed.blocks || []).length],
  ])

  html += `<h2>Splines</h2>`
  if (!splines.length) {
    html += `<p class="muted">No SPLINE entities in this file.</p>`
  } else {
    html += rows([
      [
        `<span class="legend" style="background:${COLORS.native}"></span>With control points in the file`,
        byKind.native.length,
      ],
      [
        `<span class="legend" style="background:${COLORS.rebuilt}"></span>Rebuilt from fit points by the fork`,
        byKind.rebuilt.length,
      ],
      [
        `<span class="legend" style="background:#999"></span>Could not be drawn`,
        `<span class="${byKind.failed.length ? 'bad' : ''}">${byKind.failed.length}</span>`,
      ],
      ['Closed', splines.filter((s) => s.entity.closed).length],
      [
        'Degrees',
        countBy(splines, (s) => s.entity.degree)
          .map(([d, n]) => `${d}: ${n}`)
          .join(', '),
      ],
    ])
    if (byKind.rebuilt.length) {
      html += offCurve.length
        ? `<p class="bad">${offCurve.length} rebuilt spline(s) miss their fit points by more than 0.1% of their size.</p>`
        : `<p class="ok">✓ Every rebuilt spline passes through its fit points.</p>`
      if (worst) {
        html += `<p class="muted">Largest gap: ${fmtNum(worst.maxDev)} drawing units on a spline ${fmtNum(
          worst.size,
        )} across (handle ${esc(worst.entity.handle ?? '?')}).</p>`
      }
    }
    const listed = [
      ...byKind.failed,
      ...offCurve,
      ...byKind.rebuilt.filter((s) => !offCurve.includes(s)),
    ]
    if (listed.length) {
      html += `<table><tr class="muted"><td>Handle</td><td>Layer</td><td class="n">Fit pts</td><td class="n">Gap</td></tr>`
      for (const s of listed.slice(0, 40)) {
        const e = s.entity
        const gap =
          s.kind === 'failed'
            ? '<span class="bad">not drawn</span>'
            : `<span class="${offCurve.includes(s) ? 'bad' : ''}">${fmtNum(s.maxDev)}</span>`
        html += `<tr><td><code>${esc(e.handle ?? '?')}</code></td><td>${esc(e.layer ?? '')}</td><td class="n">${
          e.fitPoints?.length ?? 0
        }</td><td class="n">${gap}</td></tr>`
      }
      html += `</table>`
      if (listed.length > 40)
        html += `<p class="muted">…and ${listed.length - 40} more.</p>`
    }
  }

  html += `<h2>Entities</h2>`
  html += `<p class="muted">${parsed.entities.length} in the file, ${entities.length} drawn after expanding blocks.</p>`
  html += rows(
    countBy(entities, (e) => e.type).map(([t, n]) => [
      unsupported.has(t)
        ? `<span class="warn">${esc(t)}</span> <span class="muted">(not drawn)</span>`
        : esc(t),
      n,
    ]),
  )

  html += `<h2>Layers</h2>`
  html += rows(
    countBy(entities, (e) => e.layer)
      .slice(0, 30)
      .map(([l, n]) => [esc(l), n]),
  )

  if (otherLogs.length) {
    html += `<h2>Library messages (${otherLogs.length})</h2><ul>`
    for (const l of countBy(otherLogs, (l) => `${l.level}: ${l.text}`).slice(
      0,
      30,
    )) {
      html += `<li class="${l[0].startsWith('error') ? 'bad' : 'warn'}">${esc(l[0])}${l[1] > 1 ? ` ×${l[1]}` : ''}</li>`
    }
    html += `</ul>`
  }

  summary.innerHTML = html
}
