/**
 * Pure-JS ISO/IEC 18004 QR Code encoder (Byte mode, Error Correction Level M, Versions 1–15).
 * Zero external dependencies and zero network/API calls — designed for offline EPC069-12 SEPA QR
 * (which requires ECC Level M and up to 331 bytes) and HTTPS payment link QR codes.
 */

interface VersionSpec {
  version: number
  totalData: number
  ecPerBlock: number
  g1Blocks: number
  g1Data: number
  g2Blocks: number
  g2Data: number
  align: readonly number[]
}

/** ISO/IEC 18004 Table 9 (ECC Level M) & Annex E alignment coordinates for Versions 1–15. */
const ECC_M_VERSIONS: readonly VersionSpec[] = [
  { version: 1, totalData: 16, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, align: [] },
  { version: 2, totalData: 28, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, align: [6, 18] },
  { version: 3, totalData: 44, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, align: [6, 22] },
  { version: 4, totalData: 64, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, align: [6, 26] },
  { version: 5, totalData: 86, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, align: [6, 30] },
  { version: 6, totalData: 108, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, align: [6, 34] },
  { version: 7, totalData: 124, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, align: [6, 22, 38] },
  { version: 8, totalData: 154, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, align: [6, 24, 42] },
  { version: 9, totalData: 182, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, align: [6, 26, 46] },
  { version: 10, totalData: 216, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, align: [6, 28, 50] },
  { version: 11, totalData: 254, ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51, align: [6, 30, 54] },
  { version: 12, totalData: 290, ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37, align: [6, 32, 58] },
  { version: 13, totalData: 334, ecPerBlock: 22, g1Blocks: 8, g1Data: 37, g2Blocks: 1, g2Data: 38, align: [6, 34, 62] },
  { version: 14, totalData: 365, ecPerBlock: 24, g1Blocks: 4, g1Data: 40, g2Blocks: 5, g2Data: 41, align: [6, 26, 46, 66] },
  { version: 15, totalData: 415, ecPerBlock: 24, g1Blocks: 5, g1Data: 41, g2Blocks: 5, g2Data: 42, align: [6, 26, 48, 70] },
]

// GF(256) with primitive polynomial 0x11D (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function rsComputeEcc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount)
  const rem = new Uint8Array(ecCount)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0]
    for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1]
    rem[ecCount - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) rem[j] ^= gfMul(gen[j + 1], factor)
    }
  }
  return rem
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of ECC_M_VERSIONS) {
    const countBits = spec.version <= 9 ? 8 : 16
    const totalBitsNeeded = 4 + countBits + byteLength * 8
    if (totalBitsNeeded <= spec.totalData * 8) return spec
  }
  throw new Error(`QR payload (${byteLength} bytes) exceeds Version 15 ECC-M capacity (412 bytes).`)
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = []
  const pushBits = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }
  // Byte mode indicator (0100)
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (const b of bytes) pushBits(b, 8)

  const capacityBits = spec.totalData * 8
  const terminator = Math.min(4, capacityBits - bits.length)
  for (let i = 0; i < terminator; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = new Uint8Array(spec.totalData)
  for (let i = 0; i < bits.length / 8; i++) {
    let val = 0
    for (let b = 0; b < 8; b++) val = (val << 1) | bits[i * 8 + b]
    data[i] = val
  }
  const padBytes = [0xec, 0x11]
  for (let i = bits.length / 8, p = 0; i < spec.totalData; i++, p++) data[i] = padBytes[p & 1]

  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (let i = 0; i < spec.g1Blocks; i++) {
    const block = data.slice(offset, offset + spec.g1Data)
    offset += spec.g1Data
    dataBlocks.push(block)
    ecBlocks.push(rsComputeEcc(block, spec.ecPerBlock))
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const block = data.slice(offset, offset + spec.g2Data)
    offset += spec.g2Data
    dataBlocks.push(block)
    ecBlocks.push(rsComputeEcc(block, spec.ecPerBlock))
  }

  const maxDataLen = Math.max(spec.g1Data, spec.g2Data)
  const totalBlocks = spec.g1Blocks + spec.g2Blocks
  const interleaved = new Uint8Array(spec.totalData + totalBlocks * spec.ecPerBlock)
  let out = 0
  for (let col = 0; col < maxDataLen; col++) {
    for (const block of dataBlocks) {
      if (col < block.length) interleaved[out++] = block[col]
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (const block of ecBlocks) interleaved[out++] = block[col]
  }
  return interleaved
}

function formatBits(mask: number): number {
  // ECC Level M = 00, mask = 0..7
  const data = (0b00 << 3) | (mask & 7)
  let rem = data << 10
  const poly = 0x537
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >>> bit) & 1) rem ^= poly << (bit - 10)
  }
  return ((data << 10) | rem) ^ 0x5412
}

function versionBits(version: number): number {
  let rem = version << 12
  const poly = 0x1f25
  for (let bit = 17; bit >= 12; bit--) {
    if ((rem >>> bit) & 1) rem ^= poly << (bit - 12)
  }
  return (version << 12) | rem
}

const MASK_FNS: readonly ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
]

function writeFormatInfo(matrix: boolean[][], mask: number): void {
  const size = matrix.length
  const bits = formatBits(mask)
  const bit = (i: number) => ((bits >>> i) & 1) === 1
  // Around top-left finder
  for (let i = 0; i <= 5; i++) matrix[8][i] = bit(14 - i)
  matrix[8][7] = bit(8)
  matrix[8][8] = bit(7)
  matrix[7][8] = bit(6)
  for (let i = 0; i <= 5; i++) matrix[5 - i][8] = bit(5 - i)
  // Bottom-left and top-right
  for (let i = 0; i <= 6; i++) matrix[size - 1 - i][8] = bit(14 - i)
  for (let i = 0; i <= 7; i++) matrix[8][size - 8 + i] = bit(7 - i)
}

function penaltyScore(matrix: boolean[][]): number {
  const n = matrix.length
  let score = 0

  // Rule 1: runs of 5+ same-color modules in rows and columns
  for (let r = 0; r < n; r++) {
    let run = 1
    for (let c = 1; c < n; c++) {
      if (matrix[r][c] === matrix[r][c - 1]) run++
      else { if (run >= 5) score += 3 + (run - 5); run = 1 }
    }
    if (run >= 5) score += 3 + (run - 5)
  }
  for (let c = 0; c < n; c++) {
    let run = 1
    for (let r = 1; r < n; r++) {
      if (matrix[r][c] === matrix[r - 1][c]) run++
      else { if (run >= 5) score += 3 + (run - 5); run = 1 }
    }
    if (run >= 5) score += 3 + (run - 5)
  }

  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = matrix[r][c]
      if (matrix[r][c + 1] === v && matrix[r + 1][c] === v && matrix[r + 1][c + 1] === v) score += 3
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns with 4 light modules on either side
  const isPattern = (get: (i: number) => boolean, start: number) =>
    (get(start) && !get(start + 1) && get(start + 2) && get(start + 3) && get(start + 4) && !get(start + 5) && get(start + 6) && !get(start + 7) && !get(start + 8) && !get(start + 9) && !get(start + 10)) ||
    (!get(start) && !get(start + 1) && !get(start + 2) && !get(start + 3) && get(start + 4) && !get(start + 5) && get(start + 6) && get(start + 7) && get(start + 8) && !get(start + 9) && get(start + 10))
  for (let r = 0; r < n; r++) {
    for (let c = 0; c <= n - 11; c++) {
      if (isPattern(i => matrix[r][i], c)) score += 40
      if (isPattern(i => matrix[i][r], c)) score += 40
    }
  }

  // Rule 4: dark/light balance
  let dark = 0
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (matrix[r][c]) dark++
  const percent = (dark * 100) / (n * n)
  const k = Math.floor(Math.abs(percent - 50) / 5)
  score += k * 10
  return score
}

export interface QrMatrix {
  version: number
  size: number
  mask: number
  modules: boolean[][]
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const spec = selectVersion(bytes.length)
  const size = 17 + 4 * spec.version
  const codewords = buildCodewords(bytes, spec)

  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return
    modules[r][c] = dark
    isFunction[r][c] = true
  }

  // 1. Finder patterns + 1-module light separator
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr, c = left + dc
        if (r < 0 || c < 0 || r >= size || c >= size) continue
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const border = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const center = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFn(r, c, inOuter && (border || center))
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // 2. Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0)
    setFn(i, 6, i % 2 === 0)
  }

  // 3. Alignment patterns
  const drawAlign = (cr: number, cc: number) => {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
        setFn(cr + dr, cc + dc, dark)
      }
    }
  }
  for (const r of spec.align) {
    for (const c of spec.align) {
      // Skip only the three finder-pattern corners; alignment patterns centered on timing lines (v7+) MUST be drawn.
      const overlapsFinder =
        (r <= 8 && c <= 8) ||
        (r <= 8 && c >= size - 8) ||
        (r >= size - 8 && c <= 8)
      if (overlapsFinder) continue
      drawAlign(r, c)
    }
  }

  // 4. Reserve format information strips and place dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) { setFn(8, i, false); setFn(i, 8, false) }
  }
  for (let i = 0; i < 8; i++) setFn(8, size - 1 - i, false)
  for (let i = 0; i < 7; i++) setFn(size - 1 - i, 8, false)
  setFn(4 * spec.version + 9, 8, true)

  // 5. Version info for v >= 7
  if (spec.version >= 7) {
    const vBits = versionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFn(a, b, dark)
      setFn(b, a, dark)
    }
  }

  // 6. Place interleaved data + ECC bits in zigzag columns
  let bitIndex = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step
      for (let j = 0; j < 2; j++) {
        const c = right - j
        if (isFunction[r][c]) continue
        let dark = false
        if (bitIndex < totalBits) {
          dark = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1
          bitIndex++
        }
        modules[r][c] = dark
      }
    }
    upward = !upward
  }

  // 7. Evaluate all 8 masks and pick the lowest penalty
  let bestMask = 0
  let bestScore = Number.POSITIVE_INFINITY
  let bestMatrix = modules
  for (let mask = 0; mask < 8; mask++) {
    const candidate = modules.map(row => row.slice())
    const fn = MASK_FNS[mask]
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunction[r][c] && fn(r, c)) candidate[r][c] = !candidate[r][c]
      }
    }
    writeFormatInfo(candidate, mask)
    const score = penaltyScore(candidate)
    if (score < bestScore) {
      bestScore = score
      bestMask = mask
      bestMatrix = candidate
    }
  }

  return { version: spec.version, size, mask: bestMask, modules: bestMatrix }
}

const escapeAttr = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

export interface QrSvgOptions {
  sizePx?: number
  quietZone?: number
  label?: string
  fg?: string
  bg?: string
}

/** Render a crisp, scalable offline SVG QR code with a 4-module ISO/IEC 18004 quiet zone. */
export function renderQrSvg(text: string, options: QrSvgOptions = {}): string {
  const { modules, size } = encodeQrMatrix(text)
  const quiet = options.quietZone ?? 4
  const total = size + quiet * 2
  const fg = options.fg ?? '#111111'
  const bg = options.bg ?? '#ffffff'
  const sizeAttr = options.sizePx ? ` width="${options.sizePx}" height="${options.sizePx}"` : ''
  const label = options.label ? ` aria-label="${escapeAttr(options.label)}"` : ''

  // Coalesce horizontal runs into compact path segments so SVG size stays minimal.
  const segments: string[] = []
  for (let r = 0; r < size; r++) {
    let c = 0
    while (c < size) {
      if (!modules[r][c]) { c++; continue }
      const start = c
      while (c < size && modules[r][c]) c++
      segments.push(`M${start + quiet} ${r + quiet}h${c - start}v1h-${c - start}z`)
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}"${sizeAttr} role="img"${label} shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${escapeAttr(bg)}"/><path fill="${escapeAttr(fg)}" d="${segments.join('')}"/></svg>`
}
