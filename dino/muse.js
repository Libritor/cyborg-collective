// A Muse 2 headband over Web Bluetooth (Chrome or Edge, on a secure page or
// localhost), with its extra electrode (AUX) turned on. The protocol is the
// one the open-source muse-js library uses (MIT licence): the same service,
// characteristics, commands and packing; written again here so the page loads
// nothing from another site.
//
// Each EEG packet: 2 bytes of packet number, then 12 samples of 12 bits,
// 0.48828125 uV per step around 2048. 256 samples a second per channel.
// Channels: TP9, AF7, AF8, TP10 (the band's own) and AUX (the extra electrode
// on the micro-USB lead; this page asks for it over the back of the head, Oz).

const SERVICE = 0xfe8d
const CONTROL = '273e0001-4c4d-454d-96be-f03bac821358'
const TELEMETRY = '273e000b-4c4d-454d-96be-f03bac821358'
export const CHANNELS = ['TP9', 'AF7', 'AF8', 'TP10', 'AUX']
const EEG = [
  '273e0003-4c4d-454d-96be-f03bac821358',
  '273e0004-4c4d-454d-96be-f03bac821358',
  '273e0005-4c4d-454d-96be-f03bac821358',
  '273e0006-4c4d-454d-96be-f03bac821358',
  '273e0007-4c4d-454d-96be-f03bac821358',
]

function command(text) {
  const bytes = new TextEncoder().encode('X' + text + '\n')
  bytes[0] = bytes.length - 1
  return bytes
}

/** Decodes one EEG packet: { index, samples: 12 numbers in uV }. Exported for the test. */
export function decodeEeg(view) {
  const index = view.getUint16(0)
  const bytes = new Uint8Array(view.buffer, view.byteOffset + 2, 18)
  const samples = []
  for (let i = 0; i < bytes.length; i += 3) {
    samples.push((bytes[i] << 4) | (bytes[i + 1] >> 4))
    samples.push(((bytes[i + 1] & 0xf) << 8) | bytes[i + 2])
  }
  return { index, samples: samples.map((n) => 0.48828125 * (n - 0x800)) }
}

export class Muse {
  constructor() {
    this.onSamples = null // (channel name, Float32Array of uV, packet number) per packet
    this.onBattery = null // (percent)
    this.onDisconnect = null
    this.device = null
    this.control = null
  }

  static available() {
    return typeof navigator !== 'undefined' && !!navigator.bluetooth
  }

  async connect() {
    this.device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] })
    this.device.addEventListener('gattserverdisconnected', () => this.onDisconnect && this.onDisconnect())
    const server = await this.device.gatt.connect()
    const service = await server.getPrimaryService(SERVICE)
    this.control = await service.getCharacteristic(CONTROL)
    for (let c = 0; c < EEG.length; c++) {
      const ch = await service.getCharacteristic(EEG[c])
      ch.addEventListener('characteristicvaluechanged', (e) => {
        const { index, samples } = decodeEeg(e.target.value)
        this.onSamples && this.onSamples(CHANNELS[c], Float32Array.from(samples), index)
      })
      await ch.startNotifications()
    }
    try {
      const tel = await service.getCharacteristic(TELEMETRY)
      tel.addEventListener('characteristicvaluechanged', (e) => {
        this.onBattery && this.onBattery(e.target.value.getUint16(2) / 512)
      })
      await tel.startNotifications()
    } catch {
      // No battery reading: not needed.
    }
    // Halt, preset 20 (EEG with the AUX channel), start, resume.
    await this.send('h')
    await this.send('p20')
    await this.send('s')
    await this.send('d')
    return this.device.name
  }

  async send(text) {
    await this.control.writeValue(command(text))
  }

  async disconnect() {
    try {
      if (this.control) await this.send('h')
    } catch {
      // already gone
    }
    if (this.device && this.device.gatt.connected) this.device.gatt.disconnect()
  }
}

/** Keeps the last `seconds` of each channel, sample by sample, in order. */
export class Ring {
  constructor(fs, seconds, names) {
    this.n = Math.round(fs * seconds)
    this.data = {}
    this.count = {}
    for (const name of names) {
      this.data[name] = new Float32Array(this.n)
      this.count[name] = 0
    }
  }

  push(name, samples) {
    const d = this.data[name]
    for (const v of samples) d[this.count[name]++ % this.n] = v
  }

  /** The last `len` samples of `name`, oldest first; null if not yet that many, or more than it keeps. */
  last(name, len) {
    const c = this.count[name]
    if (c < len || len > this.n) return null
    const out = new Float32Array(len)
    const d = this.data[name]
    for (let i = 0; i < len; i++) out[i] = d[(c - len + i) % this.n]
    return out
  }

  /** Samples of every channel that has data; the shortest decides. */
  available() {
    return Math.min(...Object.values(this.count))
  }
}
