import { maxRecordingBytes } from '@astelume/core-sdk'

// Captures locally. Only the owner can decide when to submit the returned Blob.
export function recordAudio(
  onStart: () => void,
  onClip: (blob: Blob) => void,
  onFailure: () => void,
) {
  let cancelled = false
  let requested = false
  let active: MediaStream | undefined
  let recorder: MediaRecorder | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const release = () => {
    clearTimeout(timer)
    const stream = active
    active = undefined
    for (const track of stream?.getTracks() ?? []) track.stop()
  }
  const cancel = () => {
    cancelled = true
    release()
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop()
    } catch {
      /* a stopped device may already be gone */
    }
  }
  const fail = () => {
    if (cancelled) return
    cancel()
    onFailure()
  }
  async function start() {
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia)
      throw new Error('无录音设备')
    active = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (cancelled) return release()
    const device = new MediaRecorder(active)
    recorder = device
    const chunks: Blob[] = []
    let size = 0
    device.ondataavailable = ({ data }) => {
      if (cancelled) return
      size += data.size
      if (size > maxRecordingBytes) return fail()
      if (data.size) chunks.push(data)
    }
    device.onerror = fail
    device.onstop = () => {
      release()
      if (cancelled) return
      if (!requested || !size) return fail()
      cancelled = true
      onClip(new Blob(chunks, { type: device.mimeType || chunks[0]?.type || 'audio/webm' }))
    }
    timer = setTimeout(fail, 180000)
    device.start(1000)
    onStart()
  }
  void start().catch(fail)
  return {
    cancel,
    stop() {
      if (cancelled || requested || !recorder) return
      requested = true
      try {
        recorder.stop()
        release()
      } catch {
        fail()
      }
    },
  }
}
