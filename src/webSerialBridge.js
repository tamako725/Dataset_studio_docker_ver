const ESPRESSIF_VENDOR_ID = 0x303A
const TOUCH_AREAS = { 1: 'head', 2: 'hand', 3: 'belly' }

const TOUCH_LINE = /^(?:PRESSURE|STATE|BOOT)\s+t=(\d+)\s+stable_mask=(\d+)\s+raw_mask=(\d+)\s+1=([01])\s+2=([01])\s+3=([01])/
const IMU_LINE = /^IMU\s+t=(\d+)\s+roll=(-?\d+(?:\.\d+)?)\s+pitch=(-?\d+(?:\.\d+)?)\s+yaw=(-?\d+(?:\.\d+)?)\s+ax=(-?\d+(?:\.\d+)?)\s+ay=(-?\d+(?:\.\d+)?)\s+az=(-?\d+(?:\.\d+)?)\s+gx=(-?\d+(?:\.\d+)?)\s+gy=(-?\d+(?:\.\d+)?)\s+gz=(-?\d+(?:\.\d+)?)/

function parseSerialLine(line) {
  const touch = line.trim().match(TOUCH_LINE)
  if (touch) {
    const channels = { 1: touch[4] === '1', 2: touch[5] === '1', 3: touch[6] === '1' }
    return {
      stream: 'touch',
      device_time_ms: Number(touch[1]),
      data: {
        stable_mask: Number(touch[2]),
        raw_mask: Number(touch[3]),
        channels,
        channel_areas: TOUCH_AREAS,
        active_areas: Object.entries(channels).filter(([, active]) => active).map(([channel]) => TOUCH_AREAS[channel]),
      },
    }
  }
  const imu = line.trim().match(IMU_LINE)
  if (!imu) return null
  const names = ['roll', 'pitch', 'yaw', 'ax', 'ay', 'az', 'gx', 'gy', 'gz']
  return {
    stream: 'spatial',
    device_time_ms: Number(imu[1]),
    data: Object.fromEntries(names.map((name, index) => [name, Number(imu[index + 2])])),
  }
}

function deviceId(port) {
  const info = port.getInfo()
  const vendor = info.usbVendorId?.toString(16) || 'serial'
  const product = info.usbProductId?.toString(16) || 'device'
  return `esp32-web-${vendor}-${product}`
}

function isEspressifPort(port) {
  return port.getInfo().usbVendorId === ESPRESSIF_VENDOR_ID
}

export class WebSerialBridge {
  constructor({ upload, onStatus }) {
    this.upload = upload
    this.onStatus = onStatus
    this.port = null
    this.reader = null
    this.buffer = ''
    this.packets = []
    this.flushTimer = null
    this.uploading = false
    this.stopping = false
    this.decoder = new TextDecoder()
  }

  get supported() {
    return typeof navigator !== 'undefined' && 'serial' in navigator && window.isSecureContext
  }

  async autoConnect() {
    if (!this.supported) {
      this.onStatus({ state: 'unsupported', message: '需要 HTTPS 下的 Chrome 或 Edge' })
      return
    }
    this.onStatus({ state: 'scanning' })
    try {
      const ports = await navigator.serial.getPorts()
      const port = ports.find(isEspressifPort)
      if (!port) {
        this.onStatus({ state: 'permission_required' })
        return
      }
      await this.connect(port)
    } catch (error) {
      this.onStatus({ state: 'error', message: error.message })
    }
  }

  async requestConnection() {
    if (!this.supported) {
      this.onStatus({ state: 'unsupported', message: '需要 HTTPS 下的 Chrome 或 Edge' })
      return
    }
    try {
      const port = await navigator.serial.requestPort({ filters: [{ usbVendorId: ESPRESSIF_VENDOR_ID }] })
      await this.connect(port)
    } catch (error) {
      if (error.name !== 'NotFoundError') this.onStatus({ state: 'error', message: error.message })
    }
  }

  async connect(port) {
    if (this.port || this.stopping) return
    this.onStatus({ state: 'connecting' })
    await port.open({ baudRate: 115200 })
    try {
      await port.setSignals({ dataTerminalReady: false, requestToSend: false })
    } catch {
      // Some USB serial implementations do not expose modem signals.
    }
    this.port = port
    this.stopping = false
    this.flushTimer = window.setInterval(() => this.flush(), 500)
    this.onStatus({ state: 'connected', deviceId: deviceId(port) })
    void this.readLoop()
  }

  async readLoop() {
    try {
      while (!this.stopping && this.port?.readable) {
        this.reader = this.port.readable.getReader()
        try {
          while (!this.stopping) {
            const { value, done } = await this.reader.read()
            if (done) break
            this.consumeBytes(value)
          }
        } finally {
          this.reader.releaseLock()
          this.reader = null
        }
      }
    } catch (error) {
      if (!this.stopping) this.onStatus({ state: 'disconnected', message: error.message })
    } finally {
      if (!this.stopping) await this.closePort()
    }
  }

  consumeBytes(value) {
    this.buffer += this.decoder.decode(value, { stream: true })
    const lines = this.buffer.split(/\r?\n/)
    this.buffer = lines.pop() || ''
    for (const line of lines) {
      const packet = parseSerialLine(line)
      if (!packet) continue
      packet.captured_at_ms = Date.now()
      this.packets.push(packet)
    }
    if (this.packets.length >= 25) void this.flush()
    if (this.buffer.length > 8192) this.buffer = this.buffer.slice(-4096)
  }

  async flush() {
    const currentPort = this.port
    if (this.uploading || !this.packets.length || !currentPort) return
    const currentDeviceId = deviceId(currentPort)
    const packets = this.packets.splice(0, 250)
    this.uploading = true
    try {
      await this.upload({ device_id: currentDeviceId, sent_at_ms: Date.now(), packets })
      this.onStatus({ state: 'connected', deviceId: currentDeviceId })
    } catch (error) {
      this.packets = [...packets, ...this.packets].slice(-2000)
      this.onStatus({ state: 'upload_error', deviceId: currentDeviceId, message: error.message })
    } finally {
      this.uploading = false
    }
  }

  async closePort() {
    window.clearInterval(this.flushTimer)
    this.flushTimer = null
    const port = this.port
    this.port = null
    if (port) {
      try { await port.close() } catch { /* Port may already be disconnected. */ }
    }
  }

  async stop() {
    this.stopping = true
    window.clearInterval(this.flushTimer)
    try { await this.reader?.cancel() } catch { /* Reader may already be closed. */ }
    await this.flush()
    await this.closePort()
  }
}

export { parseSerialLine }
