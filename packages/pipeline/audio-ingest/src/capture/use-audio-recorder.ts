"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { PipelineStageError, type PipelineError } from "../../../shared/src/error"
import { toAudioIngestError } from "../errors"
import { CALL_CHANNEL, MICROPHONE_CHANNEL, type CallAudioStatus } from "./call-audio"
import { loadCallEchoCanceller, type CallEchoCanceller } from "./echo-canceller"
import { buildMicrophoneConstraints, type MicrophoneProcessing } from "./capture-constraints"
import {
  DEFAULT_OVERLAP_MS,
  DEFAULT_SEGMENT_MS,
  MIN_FINAL_SEGMENT_MS,
  SampleBuffer,
  StreamingResampler,
  TARGET_SAMPLE_RATE,
  createFinalSegmentFromRemaining,
  createWavBlob,
  drainSegments,
  interleave,
} from "./audio-processing"

export interface RecordedSegment {
  blob: Blob
  seqNo: number
  startMs: number
  endMs: number
  durationMs: number
  overlapMs: number
}

interface UseAudioRecorderOptions {
  onSegmentReady?: (segment: RecordedSegment) => void
  segmentDurationMs?: number
  overlapMs?: number
  preferredInputDeviceId?: string
  /**
   * Whether the browser's echo cancellation, noise suppression and automatic
   * gain run on the capture ("browser", the default) or the microphone is
   * recorded as-is ("raw"). See capture-constraints.ts.
   */
  microphoneProcessing?: MicrophoneProcessing
  /**
   * Emit incremental segments during recording for a live transcript preview.
   * Disable for final-pass-only providers (e.g. Deepgram): the full recording is
   * still accumulated and returned by stopRecording(); only segment chunking and
   * the onSegmentReady callback are skipped. Defaults to true.
   */
  emitSegments?: boolean
}

/** A call channel that never gets above this peak has nothing on it. */
const CALL_AUDIBLE_PEAK = 0.01

interface UseAudioRecorderReturn {
  isRecording: boolean
  isPaused: boolean
  /** Whole seconds of audio recorded, pauses excluded. */
  duration: number
  /**
   * Start capturing. With the stream of an online call (see call-audio.ts)
   * the recording has two channels, microphone then call, and the microphone
   * always gets the browser's processing: it is one voice on a call, which is
   * what that processing is for. What it leaves of the far side in the
   * microphone is taken out here; see echo-canceller.ts.
   * The recorder owns the stream from here and stops it when it finishes.
   */
  startRecording: (callAudio?: MediaStream) => Promise<void>
  stopRecording: () => Promise<Blob | null>
  pauseRecording: () => void
  resumeRecording: () => void
  /** State of the far side of an online call; null when recording the room. */
  callAudioStatus: CallAudioStatus | null
  /** Put a newly shared stream in place of the call audio, mid-recording. */
  replaceCallAudio: (callAudio: MediaStream) => void
  error: PipelineError | null
  errorCode: string | null
  /** Live Web Audio analyser tapping the mic input for visualisation; null while not recording. */
  analyser: AnalyserNode | null
}

export function useAudioRecorder(options: UseAudioRecorderOptions = {}): UseAudioRecorderReturn {
  const {
    onSegmentReady,
    segmentDurationMs = DEFAULT_SEGMENT_MS,
    overlapMs = DEFAULT_OVERLAP_MS,
    preferredInputDeviceId,
    microphoneProcessing = "browser",
    emitSegments = true,
  } = options
  const [isRecording, setIsRecording] = useState(false)
  const [isPaused, setIsPaused] = useState(false)
  const [duration, setDuration] = useState(0)
  const [error, setError] = useState<PipelineError | null>(null)
  const [errorCode, setErrorCode] = useState<string | null>(null)
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null)

  const [callAudioStatus, setCallAudioStatus] = useState<CallAudioStatus | null>(null)

  const micStreamRef = useRef<MediaStream | null>(null)
  const callStreamRef = useRef<MediaStream | null>(null)
  const callSourceRef = useRef<MediaStreamAudioSourceNode | null>(null)
  /** Where the call audio enters the graph; non-null for the whole of a two-channel recording. */
  const callInputRef = useRef<GainNode | null>(null)
  const callResamplerRef = useRef<StreamingResampler | null>(null)
  const echoCancellerRef = useRef<CallEchoCanceller | null>(null)
  const callHeardRef = useRef(false)
  const audioContextRef = useRef<AudioContext | null>(null)
  const processorRef = useRef<AudioWorkletNode | ScriptProcessorNode | null>(null)
  const resamplerRef = useRef<StreamingResampler | null>(null)
  const bufferRef = useRef(new SampleBuffer())
  const allSamplesRef = useRef<Float32Array[]>([])
  const recordedSamplesRef = useRef(0)
  const seqRef = useRef(0)
  const pausedRef = useRef(false)
  const isRecordingRef = useRef(false)
  const segmentAdvanceSamples = Math.round((segmentDurationMs / 1000) * TARGET_SAMPLE_RATE) - Math.round((overlapMs / 1000) * TARGET_SAMPLE_RATE)
  const segmentSamples = Math.round((segmentDurationMs / 1000) * TARGET_SAMPLE_RATE)
  const overlapSamples = Math.round((overlapMs / 1000) * TARGET_SAMPLE_RATE)
  const onSegmentRef = useRef(onSegmentReady)
  const emitSegmentsRef = useRef(emitSegments)

  useEffect(() => {
    onSegmentRef.current = onSegmentReady
  }, [onSegmentReady])

  useEffect(() => {
    emitSegmentsRef.current = emitSegments
  }, [emitSegments])

  // The clock is the audio itself. A timer would fall behind: browsers hold
  // timers back in a background tab, where the scribe sits during a call.
  const countRecorded = useCallback((samples: number) => {
    recordedSamplesRef.current += samples
    setDuration(Math.floor(recordedSamplesRef.current / TARGET_SAMPLE_RATE))
  }, [])

  const cleanupAudio = useCallback(async () => {
    processorRef.current?.disconnect()
    processorRef.current = null
    setAnalyser(null)

    if (audioContextRef.current) {
      await audioContextRef.current.close().catch(() => undefined)
    }
    audioContextRef.current = null

    micStreamRef.current?.getTracks().forEach((track) => track.stop())
    micStreamRef.current = null
    resamplerRef.current = null

    callStreamRef.current?.getTracks().forEach((track) => track.stop())
    callStreamRef.current = null
    callSourceRef.current = null
    callInputRef.current = null
    callResamplerRef.current = null
    echoCancellerRef.current?.destroy()
    echoCancellerRef.current = null
    setCallAudioStatus(null)
  }, [])

  const connectCallAudio = useCallback((stream: MediaStream) => {
    const audioContext = audioContextRef.current
    const callInput = callInputRef.current
    if (!audioContext || !callInput) {
      stream.getTracks().forEach((track) => track.stop())
      return
    }
    callSourceRef.current?.disconnect()
    callStreamRef.current?.getTracks().forEach((track) => track.stop())
    callStreamRef.current = stream

    const source = audioContext.createMediaStreamSource(stream)
    source.connect(callInput)
    callSourceRef.current = source

    callHeardRef.current = false
    const track = stream.getAudioTracks()[0]
    setCallAudioStatus(track.readyState === "live" ? "waiting" : "lost")
    // Fires when the user stops sharing or the shared tab closes, not when we
    // stop the track ourselves.
    track.addEventListener("ended", () => {
      if (callStreamRef.current === stream) setCallAudioStatus("lost")
    })
  }, [])

  const emitSegment = useCallback(
    (samples: Float32Array) => {
      if (!onSegmentRef.current) return
      const seqNo = seqRef.current
      const startSamples = seqNo * segmentAdvanceSamples
      const startMs = Math.round((startSamples / TARGET_SAMPLE_RATE) * 1000)
      const endMs = startMs + segmentDurationMs
      const blob = createWavBlob(samples, TARGET_SAMPLE_RATE)
      onSegmentRef.current({
        blob,
        seqNo,
        startMs,
        endMs,
        durationMs: segmentDurationMs,
        overlapMs,
      })
      seqRef.current += 1
    },
    [overlapMs, segmentAdvanceSamples, segmentDurationMs],
  )

  const processSegments = useCallback(() => {
    drainSegments(bufferRef.current, segmentSamples, overlapSamples, emitSegment)
  }, [emitSegment, overlapSamples, segmentSamples])

  const handleSamples = useCallback(
    (channels: Float32Array[]) => {
      if (pausedRef.current || !isRecordingRef.current) {
        return
      }
      const resampler = resamplerRef.current
      if (!resampler) return
      const resampled = resampler.process(channels[MICROPHONE_CHANNEL])

      const callResampler = callResamplerRef.current
      if (callResampler) {
        // Both resamplers are fed blocks of the same length, so the channels
        // stay sample-aligned. There is no live preview of a two-channel
        // recording: segments are mono.
        const call = channels[CALL_CHANNEL] ?? new Float32Array(channels[MICROPHONE_CHANNEL].length)
        if (!callHeardRef.current && call.some((sample) => Math.abs(sample) > CALL_AUDIBLE_PEAK)) {
          callHeardRef.current = true
          setCallAudioStatus("heard")
        }
        const resampledCall = callResampler.process(call)
        if (resampled.length > 0) {
          const echoCanceller = echoCancellerRef.current
          allSamplesRef.current.push(
            echoCanceller ? echoCanceller.process(resampled, resampledCall) : interleave(resampled, resampledCall),
          )
          countRecorded(resampled.length)
        }
        return
      }

      if (resampled.length === 0) return
      // Always accumulate the full recording for the final pass.
      allSamplesRef.current.push(resampled)
      countRecorded(resampled.length)
      // Only chunk/emit live segments when enabled (skipped for final-pass-only providers).
      if (emitSegmentsRef.current) {
        bufferRef.current.push(resampled)
        processSegments()
      }
    },
    [countRecorded, processSegments],
  )

  const setupProcessor = useCallback(async (audioContext: AudioContext, sourceNode: AudioNode, channelCount: 1 | 2) => {
    try {
      await audioContext.audioWorklet.addModule("/worklets/pcm-processor.js")
      const node = new AudioWorkletNode(audioContext, "pcm-processor", {
        channelCount,
        channelCountMode: "explicit",
        channelInterpretation: channelCount === 2 ? "discrete" : "speakers",
      })
      node.port.onmessage = (event: MessageEvent<Float32Array[]>) => handleSamples(event.data)
      const gain = audioContext.createGain()
      gain.gain.value = 0
      sourceNode.connect(node)
      node.connect(gain)
      gain.connect(audioContext.destination)
      processorRef.current = node
    } catch (error) {
      console.warn("AudioWorklet unavailable, falling back to ScriptProcessor", error)
      const scriptNode = audioContext.createScriptProcessor(4096, channelCount, 1)
      scriptNode.onaudioprocess = (event) => {
        handleSamples(Array.from({ length: channelCount }, (_, index) => event.inputBuffer.getChannelData(index).slice()))
      }
      sourceNode.connect(scriptNode)
      scriptNode.connect(audioContext.destination)
      processorRef.current = scriptNode
    }
  }, [handleSamples])

  const startRecording = useCallback(async (callAudio?: MediaStream) => {
    try {
      // Held from the start so a failure below also ends the share.
      callStreamRef.current = callAudio ?? null
      setError(null)
      setErrorCode(null)
      setDuration(0)
      recordedSamplesRef.current = 0
      bufferRef.current.clear()
      allSamplesRef.current = []
      seqRef.current = 0

      const buildAudioConstraints = (deviceId?: string) => buildMicrophoneConstraints(callAudio ? "browser" : microphoneProcessing, deviceId)

      let microphoneStream: MediaStream
      try {
        microphoneStream = await navigator.mediaDevices.getUserMedia({
          audio: buildAudioConstraints(preferredInputDeviceId),
        })
      } catch (error) {
        const errorName = error instanceof Error ? error.name : ""
        if ((errorName === "NotFoundError" || errorName === "OverconstrainedError") && preferredInputDeviceId) {
          microphoneStream = await navigator.mediaDevices.getUserMedia({
            audio: buildAudioConstraints(""),
          })
        } else {
          throw error
        }
      }

      micStreamRef.current = microphoneStream
      const activeTrack = microphoneStream.getAudioTracks()[0]
      const activeSettings = activeTrack?.getSettings?.()
      console.info("[audio-recorder] microphone stream active", {
        hasTrack: !!activeTrack,
        deviceIdHash: activeSettings?.deviceId ? String(activeSettings.deviceId).slice(-6) : "",
      })

      const audioContext = new AudioContext()
      audioContextRef.current = audioContext
      resamplerRef.current = new StreamingResampler(audioContext.sampleRate, TARGET_SAMPLE_RATE)

      const mixNode = audioContext.createGain()
      mixNode.gain.value = 1

      const micSource = audioContext.createMediaStreamSource(microphoneStream)
      micSource.connect(mixNode)

      // Passive tap for live visualisation. An analyser is a read-only sink; it
      // is not connected onward to the destination, so it never affects the
      // recorded audio or the transcription pipeline.
      const liveAnalyser = audioContext.createAnalyser()
      liveAnalyser.fftSize = 1024
      liveAnalyser.smoothingTimeConstant = 0.8
      micSource.connect(liveAnalyser)
      setAnalyser(liveAnalyser)

      if (callAudio) {
        callResamplerRef.current = new StreamingResampler(audioContext.sampleRate, TARGET_SAMPLE_RATE)
        echoCancellerRef.current = await loadCallEchoCanceller()
        // Meeting audio arrives in stereo; the explicit count mixes it to one
        // channel before it takes its place beside the microphone.
        const callInput = audioContext.createGain()
        callInput.channelCount = 1
        callInput.channelCountMode = "explicit"
        callInputRef.current = callInput
        const merger = audioContext.createChannelMerger(2)
        mixNode.channelCount = 1
        mixNode.channelCountMode = "explicit"
        mixNode.connect(merger, 0, MICROPHONE_CHANNEL)
        callInput.connect(merger, 0, CALL_CHANNEL)
        callInput.connect(liveAnalyser)
        callStreamRef.current = null
        connectCallAudio(callAudio)
        await setupProcessor(audioContext, merger, 2)
      } else {
        await setupProcessor(audioContext, mixNode, 1)
      }

      setIsRecording(true)
      isRecordingRef.current = true
      pausedRef.current = false
      setIsPaused(false)
    } catch (err) {
      const pipelineError = toAudioIngestError(err, "capture_error")
      setError(pipelineError)
      setErrorCode(pipelineError.code)
      await cleanupAudio()
      throw new PipelineStageError(
        pipelineError.code,
        pipelineError.message,
        pipelineError.recoverable,
        pipelineError.details,
      )
    }
  }, [cleanupAudio, connectCallAudio, microphoneProcessing, preferredInputDeviceId, setupProcessor])

  const finalizeRecording = useCallback(async (): Promise<Blob | null> => {
    try {
      if (emitSegmentsRef.current) {
        const remaining = bufferRef.current.drain()
        const minSamples = Math.round((MIN_FINAL_SEGMENT_MS / 1000) * TARGET_SAMPLE_RATE)
        const finalSegment = createFinalSegmentFromRemaining(remaining, minSamples, segmentSamples)
        if (finalSegment) {
          emitSegment(finalSegment)
        }
      }

      const allChunks = allSamplesRef.current
      const totalSamples = allChunks.reduce((sum, chunk) => sum + chunk.length, 0)
      if (totalSamples === 0) {
        return null
      }
      const merged = new Float32Array(totalSamples)
      let offset = 0
      for (const chunk of allChunks) {
        merged.set(chunk, offset)
        offset += chunk.length
      }
      return createWavBlob(merged, TARGET_SAMPLE_RATE, callResamplerRef.current ? 2 : 1)
    } catch (err) {
      console.error("Failed to finalize recording", err)
      const pipelineError = toAudioIngestError(err, "processing_error")
      setError(pipelineError)
      setErrorCode(pipelineError.code)
      return null
    } finally {
      await cleanupAudio()
    }
  }, [cleanupAudio, emitSegment, segmentSamples])

  const stopRecording = useCallback(async (): Promise<Blob | null> => {
    if (!isRecordingRef.current) {
      return null
    }
    isRecordingRef.current = false
    setIsRecording(false)
    setIsPaused(false)
    pausedRef.current = false
    return finalizeRecording()
  }, [finalizeRecording])

  const pauseRecording = useCallback(() => {
    if (!isRecordingRef.current || pausedRef.current) {
      return
    }
    pausedRef.current = true
    setIsPaused(true)
    audioContextRef.current?.suspend().catch(() => undefined)
  }, [])

  const resumeRecording = useCallback(() => {
    if (!isRecordingRef.current || !pausedRef.current) {
      return
    }
    pausedRef.current = false
    setIsPaused(false)
    audioContextRef.current?.resume().catch(() => undefined)
  }, [])

  useEffect(() => {
    return () => {
      void cleanupAudio()
    }
  }, [cleanupAudio])

  return {
    isRecording,
    isPaused,
    duration,
    startRecording,
    stopRecording,
    pauseRecording,
    resumeRecording,
    callAudioStatus,
    replaceCallAudio: connectCallAudio,
    error,
    errorCode,
    analyser,
  }
}
