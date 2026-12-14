/** Collect mono PCM, even on platforms without an Opus decoder. No monitoring. */
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(1024);
    this.pos = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.block[this.pos++] = channel[i];
        if (this.pos === this.block.length) {
          this.port.postMessage(this.block, [this.block.buffer]);
          this.block = new Float32Array(1024);
          this.pos = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("hum-capture", Capture);
