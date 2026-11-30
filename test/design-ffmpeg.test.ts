import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { encodeWithFfmpeg, findFfmpeg, installedFfmpeg, FFMPEG_FAILED } from '../src/core/design/ffmpeg'
import { NO_MP4 } from '../src/shared/design/mp4'

const setting = String.raw`C:\tools\ffmpeg.exe`

test('an existing Settings path takes precedence over PATH', () => {
  assert.equal(findFfmpeg(setting, {
    exists: candidate => candidate === setting,
    onPath: () => assert.fail('should not look on PATH')
  }), setting)
})

test('a missing Settings path falls back to PATH', () => {
  assert.equal(findFfmpeg(setting, { exists: () => false, onPath: name => name }), 'ffmpeg')
})

test('an empty Settings path goes straight to PATH', () => {
  assert.equal(findFfmpeg('', { exists: () => assert.fail('should not check an empty path'), onPath: name => name }), 'ffmpeg')
})

test('the fallback is unavailable when neither location has ffmpeg', () => {
  assert.equal(findFfmpeg(setting, { exists: () => false, onPath: () => null }), null)
})

test('an existing relative Settings path resolves to an absolute executable before checking PATH', async t => {
  const directory = await fs.mkdtemp(path.join(process.cwd(), 'test', '.ffmpeg-relative-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const executable = path.join(directory, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  await fs.writeFile(executable, '', { mode: 0o755 })
  assert.equal(installedFfmpeg(path.relative(process.cwd(), executable)), executable)
})

async function* pngs() {
  for (const value of [10, 20, 30]) yield Uint8Array.of(value)
}

const size = { width: 1080, height: 1080 }
const temp = () => fs.mkdtemp(path.join(os.tmpdir(), 'gd-ffmpeg-test-'))

test('ffmpeg gets numbered frames and writes an H.264 fast-start MP4', async t => {
  const dir = await temp()
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  let calls = 0
  const bytes = await encodeWithFfmpeg(setting, size, 30, pngs(), {
    tmp: async () => dir,
    run: async (file, args) => {
      calls++
      assert.equal(file, setting)
      assert.deepEqual(args, [
        '-y', '-framerate', '30', '-i', path.join(dir, 'frame-%06d.png'),
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(dir, 'out.mp4')
      ])
      const names = ['frame-000001.png', 'frame-000002.png', 'frame-000003.png']
      assert.deepEqual((await fs.readdir(dir)).sort(), names)
      assert.deepEqual(await Promise.all(names.map(async name => (await fs.readFile(path.join(dir, name)))[0])), [10, 20, 30])
      await fs.writeFile(path.join(dir, 'out.mp4'), Uint8Array.of(1, 2, 3))
      return { code: 0, stderr: '' }
    }
  })
  assert.equal(calls, 1)
  assert.deepEqual([...bytes], [1, 2, 3])
  await assert.rejects(fs.stat(dir), { code: 'ENOENT' })
})

test('a failed encode removes its temporary frames', async t => {
  const dir = await temp()
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  await assert.rejects(encodeWithFfmpeg(setting, size, 30, pngs(), {
    tmp: async () => dir,
    run: async () => ({ code: 1, stderr: 'failed' })
  }), { message: FFMPEG_FAILED })
  await assert.rejects(fs.stat(dir), { code: 'ENOENT' })
})

test('a failed frame render removes its temporary frames before starting ffmpeg', async t => {
  const dir = await temp()
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  async function* broken() {
    yield Uint8Array.of(1)
    throw new Error('Failed to draw a frame')
  }
  await assert.rejects(encodeWithFfmpeg(setting, size, 30, broken(), {
    tmp: async () => dir,
    run: async () => assert.fail('encode should wait for all frames')
  }), { message: 'Failed to draw a frame' })
  await assert.rejects(fs.stat(dir), { code: 'ENOENT' })
})

test('MP4 capability and FFmpeg errors follow the release copy rules', () => {
  for (const copy of [NO_MP4, FFMPEG_FAILED]) {
    assert.match(copy, /^(?:[A-Z]|ffmpeg )[\x20-\x7e]*\.$/)
    assert.doesNotMatch(copy, / - |, and /)
  }
  assert.equal(NO_MP4, "This PC can't make MP4 video. Export a GIF instead, or add ffmpeg to make MP4 here.")
})
