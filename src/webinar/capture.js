// AudioWorklet runs on the rendering thread. No playback or video data.
class WebinarInput extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Float32Array(4096);
    this.length = 0;
    this.port.onmessage = () => {
      this.port.postMessage(this.samples.slice(0,this.length));
      this.port.postMessage(null);
      this.done = true;
    };
  }
  process([input]) {
    if (this.done) return false;
    if (input?.length) {
      for (let i=0;i<input[0].length;i++) {
        let value = 0;
        for (const channel of input) value += channel[i];
        this.samples[this.length++] = value/input.length;
        if (this.length === this.samples.length) {
          this.port.postMessage(this.samples);
          this.length = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('webinar-input',WebinarInput);
