// Runs on the audio thread: forwards raw microphone samples, stamped with the context time of their first frame.
class Recorder extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) this.port.postMessage({ time: currentTime, data: channel.slice() });
    return true;
  }
}

registerProcessor('orchestra-recorder', Recorder);
