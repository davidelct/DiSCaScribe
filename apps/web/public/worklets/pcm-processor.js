/** Posts each block as an array of channels, so two-channel captures stay aligned. */
class PCMWorkletProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0]
    if (input && input[0]) {
      const channels = input.map((channel) => channel.slice())
      this.port.postMessage(channels, channels.map((channel) => channel.buffer))
    }
    return true
  }
}

registerProcessor("pcm-processor", PCMWorkletProcessor)
