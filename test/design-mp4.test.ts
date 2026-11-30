import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { bitrate, CODECS, encodeMp4, Mp4Writer, pickCodec, videoSize } from '../src/shared/design/mp4'

const size = { width: 1080, height: 1080 }
const sample = Uint8Array.of(0, 0, 0, 2, 0x65, 0x88)
const metadata = {
  decoderConfig: {
    codec: 'avc1.42e033',
    description: Uint8Array.of(1, 0x42, 0xe0, 0x33, 0xff, 0xe1, 0, 4, 0x67, 0x42, 0xe0, 0x33, 1, 0, 2, 0x68, 0xce)
  }
}

function boxes(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const types: string[] = []
  for (let offset = 0; offset < bytes.length;) {
    const length = view.getUint32(offset)
    assert.ok(length >= 8 && offset + length <= bytes.length)
    types.push(Buffer.from(bytes.subarray(offset + 4, offset + 8)).toString('ascii'))
    offset += length
  }
  return types
}

test('MP4 dimensions round down to even and fit the 3840-pixel long side', () => {
  assert.deepEqual(videoSize(1081, 1351), { width: 1080, height: 1350, scaled: false })
  assert.deepEqual(videoSize(8000, 4000), { width: 3840, height: 1920, scaled: true })
  assert.deepEqual(videoSize(1, 8000), { width: 2, height: 3840, scaled: true })
  assert.deepEqual(videoSize(4269, 4269), { width: 3840, height: 3840, scaled: true })
  assert.deepEqual(videoSize(3840, 1), { width: 3840, height: 2, scaled: false })
})

test('MP4 bitrate stays between 1 and 50 Mbps', () => {
  assert.equal(bitrate(1080, 1080, 30), 3_499_200)
  assert.equal(bitrate(2, 2, 30), 1_000_000)
  assert.equal(bitrate(3840, 3840, 60), 50_000_000)
})

test('codec probing prefers high, main, then baseline with the selected video settings', async () => {
  assert.deepEqual(CODECS, ['avc1.640033', 'avc1.4d0033', 'avc1.42e033'])
  const tried: string[] = []
  assert.equal(await pickCodec(async config => {
    assert.deepEqual(config, { ...size, codec: config.codec, bitrate: 3_499_200, framerate: 30 })
    tried.push(config.codec)
    return config.codec === 'avc1.42e033'
  }, videoSize(1081, 1081), 30), 'avc1.42e033')
  assert.deepEqual(tried, CODECS)
  assert.equal(await pickCodec(async () => false, size, 30), null)
  let probes = 0
  assert.equal(await pickCodec(async () => { probes++; return true }, size, 30), CODECS[0])
  assert.equal(probes, 1)
})

test('MP4 writer puts the movie metadata ahead of the media data', () => {
  const writer = new Mp4Writer(1080, 1080, 30)
  writer.chunk({ data: sample, timestamp: 0, duration: 33_333, key: true }, metadata)
  writer.chunk({ data: sample, timestamp: 33_333, duration: 33_334, key: true })
  assert.deepEqual(boxes(writer.finish()), ['ftyp', 'moov', 'mdat'])
})

type FrameInit = { timestamp: number; duration: number }

function fakeWebCodecs(t: TestContext, supported: boolean, failAt?: number) {
  const state = {
    frames: [] as (FrameInit & { keyFrame: boolean })[],
    probed: [] as VideoEncoderConfig[],
    configured: undefined as VideoEncoderConfig | undefined,
    maxQueue: 0,
    frameCloses: 0,
    encoderCloses: 0,
    flushes: 0
  }
  class Frame {
    constructor(_source: CanvasImageSource, readonly init: FrameInit) {}
    close() { state.frameCloses++ }
  }
  class Encoder extends EventTarget {
    static async isConfigSupported(config: VideoEncoderConfig) {
      state.probed.push(config)
      return { supported, config }
    }
    encodeQueueSize = 0
    state = 'unconfigured'
    constructor(private readonly init: VideoEncoderInit) { super() }
    configure(config: VideoEncoderConfig) {
      state.configured = config
      this.state = 'configured'
    }
    encode(frame: Frame, opts: { keyFrame: boolean }) {
      const index = state.frames.length
      state.frames.push({ ...frame.init, ...opts })
      this.encodeQueueSize++
      state.maxQueue = Math.max(state.maxQueue, this.encodeQueueSize)
      setImmediate(() => {
        this.encodeQueueSize--
        if (this.state === 'closed') return
        if (index === failAt) {
          this.state = 'closed'
          this.init.error(new DOMException('Device lost', 'EncodingError'))
          return
        }
        const chunk = {
          ...frame.init, type: opts.keyFrame ? 'key' : 'delta', byteLength: sample.byteLength,
          copyTo: (out: Uint8Array) => out.set(sample)
        } as EncodedVideoChunk
        this.init.output(chunk, index === 0 ? metadata : undefined)
        this.dispatchEvent(new Event('dequeue'))
      })
    }
    async flush() {
      state.flushes++
      while (this.encodeQueueSize > 0) await new Promise(resolve => setImmediate(resolve))
    }
    close() { state.encoderCloses++; this.state = 'closed' }
  }

  for (const [name, value] of [['VideoEncoder', Encoder], ['VideoFrame', Frame]] as const) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else Reflect.deleteProperty(globalThis, name)
    })
  }

  return state
}

test('MP4 returns the unsupported result before requesting frames', async t => {
  const state = fakeWebCodecs(t, false)
  assert.equal(await encodeMp4(size, 30, 1, () => assert.fail('unexpected render')), null)
  assert.deepEqual(state.probed.map(config => config.codec), CODECS)
  assert.equal(state.configured, undefined)
})

test('MP4 draws and closes one source frame at a time with bounded encoder backpressure', async t => {
  const state = fakeWebCodecs(t, true)
  const source = {} as HTMLCanvasElement
  const bytes = await encodeMp4(size, 30, 62, async index => {
    assert.equal(state.frameCloses, index)
    return source
  })
  assert.ok(bytes)
  assert.deepEqual(boxes(bytes), ['ftyp', 'moov', 'mdat'])
  assert.deepEqual(state.configured, state.probed[0])
  assert.deepEqual(state.configured?.avc, { format: 'avc' })
  assert.equal(state.maxQueue, 4)
  assert.equal(state.frameCloses, 62)
  assert.equal(state.encoderCloses, 1)
  assert.equal(state.flushes, 1)
  assert.deepEqual(state.frames.slice(0, 3), [
    { timestamp: 0, duration: 33_333, keyFrame: true },
    { timestamp: 33_333, duration: 33_334, keyFrame: false },
    { timestamp: 66_667, duration: 33_333, keyFrame: false }
  ])
  assert.deepEqual(state.frames.filter(frame => frame.keyFrame).map(frame => frame.timestamp), [0, 2_000_000])
})

test('MP4 closes the encoder when rendering fails', async t => {
  const state = fakeWebCodecs(t, true)
  const error = new Error('Raster failed')
  await assert.rejects(encodeMp4(size, 30, 2, index => {
    if (index === 1) throw error
    return {} as HTMLCanvasElement
  }), error)
  assert.equal(state.frameCloses, 1)
  assert.equal(state.encoderCloses, 1)
  assert.equal(state.flushes, 0)
})

test('MP4 rejects an encoder error while waiting for capacity', { timeout: 2000 }, async t => {
  const state = fakeWebCodecs(t, true, 0)
  await assert.rejects(encodeMp4(size, 30, 20, () => ({} as HTMLCanvasElement)), /Device lost/)
  assert.equal(state.frameCloses, 4)
  assert.equal(state.encoderCloses, 0)
  assert.equal(state.flushes, 0)
})

test('MP4 preserves fractional fps and requests keys at the nearest two-second boundaries', async t => {
  const state = fakeWebCodecs(t, true)
  const source = {} as HTMLCanvasElement
  const fps = 29.97
  const frameCount = 541
  const bytes = await encodeMp4(size, fps, frameCount, () => source)
  assert.ok(bytes)
  assert.deepEqual(boxes(bytes), ['ftyp', 'moov', 'mdat'])
  assert.equal(state.configured?.framerate, fps)
  assert.equal(state.frames.length, frameCount)
  assert.deepEqual(state.frames.flatMap((frame, i) => frame.keyFrame ? [i] : []),
    [0, 60, 120, 180, 240, 300, 360, 420, 480, 539])
  const last = state.frames[frameCount - 1]
  assert.equal(last.timestamp + last.duration, Math.round(frameCount * 1_000_000 / fps))
})
