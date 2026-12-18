import captureUrl from './capture.js?url&no-inline';

export type Progress = {
  phase:'opening'|'loading'|'listening'|'transcribing'|'finishing';
  seconds:number; duration:number; mb:number; voice:boolean;
};
export const initial:Progress = {phase:'opening',seconds:0,duration:0,mb:0,voice:false};
export type Input = File | 'tab' | 'mic';
export const hz = 16000;

// Maintain one clock across decoder frames, including 44.1 kHz inputs.
export class SpeechBuffer {
  private pcm = new Float32Array(27*hz);
  private filled = 0;
  private fraction = 0;
  private integral = 0;
  private power = 0;
  private quiet = 0;
  private voiced = 0;
  seconds = 0;
  voice = false;
  constructor(private output:(samples:Float32Array)=>void) {}
  add(data:Float32Array,rate:number) {
    const step = hz/rate;
    for (let i=0;i<data.length;i++) {
      let left = step;
      while (this.fraction+left >= 1) {
        this.integral += data[i]*(1-this.fraction);
        this.sample(this.integral);
        left -= 1-this.fraction;
        this.fraction = this.integral = 0;
      }
      this.integral += data[i]*left;
      this.fraction += left;
    }
  }
  private sample(value:number) {
    this.pcm[this.filled++] = value;
    this.power += value*value;
    if (this.filled % 320) return;
    this.seconds += .02;
    this.voice = this.power/320 > .000004;
    this.power = 0;
    if (this.voice) { this.voiced++; this.quiet = 0; }
    else this.quiet++;
    // Prefer pauses between sentences. Whisper consumes at most 30 seconds at a time.
    if (this.filled === this.pcm.length || (this.filled >= hz*18 && this.quiet>=12)) this.flush();
  }
  flush() {
    if (this.voiced >= 6) this.output(this.pcm.slice(0,this.filled));
    this.filled = this.power = this.voiced = this.quiet = 0;
  }
}

async function decode(file:File,pcm:SpeechBuffer,signal:AbortSignal,tick:(duration:number)=>Promise<void>) {
  // Decode only the audio stream, with backpressure from the recognizer, even for large MP4 files.
  const { Input, ALL_FORMATS, BlobSource, AudioSampleSink } = await import('mediabunny');
  const input = new Input({source:new BlobSource(file),formats:ALL_FORMATS});
  try {
    const track = await input.getPrimaryAudioTrack();
    if (track && await track.canDecode()) {
      const duration = await track.computeDuration().catch(()=>0);
      let last = -1;
      for await (const sample of new AudioSampleSink(track).samples()) {
        try {
          signal.throwIfAborted();
          const mono = new Float32Array(sample.numberOfFrames);
          const plane = new Float32Array(sample.numberOfFrames);
          for(let ch=0;ch<sample.numberOfChannels;ch++) {
            sample.copyTo(plane,{planeIndex:ch,format:'f32-planar'});
            for(let i=0;i<mono.length;i++) mono[i]+=plane[i]/sample.numberOfChannels;
          }
          pcm.add(mono,sample.sampleRate);
        } finally { sample.close(); }
        if (Math.floor(pcm.seconds)!==last) { last=Math.floor(pcm.seconds); await tick(duration); }
      }
      if (pcm.seconds>0) return;
    }
  } catch {
    signal.throwIfAborted();
    if (pcm.seconds>0) throw Error('partial');
  } finally { input.dispose(); }
  // Native decoding covers small recordings on browsers without AudioDecoder.
  if (file.size > 80*1024*1024) throw Error('codec');
  const ctx = new OfflineAudioContext(1,1,hz);
  const audio = await ctx.decodeAudioData(await file.arrayBuffer()).catch(()=>{throw Error('codec');});
  for(let i=0;i<audio.length;i+=hz) {
    signal.throwIfAborted();
    const mono = new Float32Array(Math.min(hz,audio.length-i));
    for(let ch=0;ch<audio.numberOfChannels;ch++) {
      const channel=audio.getChannelData(ch);
      for(let j=0;j<mono.length;j++) mono[j]+=channel[i+j]/audio.numberOfChannels;
    }
    pcm.add(mono,audio.sampleRate);
    await tick(audio.duration);
  }
}

async function capture(stream:MediaStream,pcm:SpeechBuffer,signal:AbortSignal,stop:AbortSignal,tick:()=>void) {
  const sound = stream.getAudioTracks()[0];
  if (!sound) throw Error('noAudio');
  const context = new AudioContext();
  try {
    await context.resume();
    await context.audioWorklet.addModule(captureUrl);
    signal.throwIfAborted();
    const input = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context,'webinar-input');
    await new Promise<void>((resolve,reject)=>{
      let timer:ReturnType<typeof setTimeout>;
      const finish = ()=>{
        node.port.postMessage('flush');
        timer = setTimeout(resolve,500);
      };
      const abort = ()=>reject(Error('cancel'));
      signal.addEventListener('abort',abort,{once:true});
      stop.addEventListener('abort',finish,{once:true});
      stream.getTracks().forEach(t=>t.addEventListener('ended',finish,{once:true}));
      node.port.onmessage = ({data})=>{
        if (data===null) { clearTimeout(timer); resolve(); return; }
        pcm.add(data,context.sampleRate);
        tick();
      };
      input.connect(node).connect(context.destination);
      if (stop.aborted || sound.readyState==='ended') finish();
    });
    node.disconnect();
    node.port.close();
  } finally {
    stream.getTracks().forEach(t=>t.stop());
    void context.close();
  }
}

export async function transcribe(source:Input,language:string,signal:AbortSignal,stop:AbortSignal,
  update:(progress:Progress)=>void,append:(text:string)=>void) {
  let stream:MediaStream|undefined;
  const release=()=>stream?.getTracks().forEach(t=>t.stop());
  if (typeof source==='string') {
    try {
      stream=await (source==='tab' ? navigator.mediaDevices.getDisplayMedia({video:true,audio:true}) :
        navigator.mediaDevices.getUserMedia({audio:true}));
    } catch { throw Error('permission'); }
    if (signal.aborted || stop.aborted) { release(); return; }
    if (!stream.getAudioTracks().length) { release(); throw Error('noAudio'); }
  }
  const local = new AbortController();
  const abort = ()=>{release();local.abort();};
  signal.addEventListener('abort',abort,{once:true});
  let worker:Worker|undefined;
  try {
    let complete:(value:string)=>void;
    let fail:(e:Error)=>void;
    const failure = new Promise<never>((_,reject)=>{fail=reject;});
    const loaded = new Promise<string>(resolve=>{complete=resolve;});
    const progress = {...initial,phase:'loading' as Progress['phase']};
    const sizes = new Map<string,number>();
    const publish = ()=>{if (!local.signal.aborted) update({...progress});};
    publish();
    worker = new Worker(new URL('./whisper.worker.ts',import.meta.url),{type:'module'});
    worker.onerror = ()=>fail(Error('model'));
    worker.onmessage = ({data})=>{
      if (data.error) return fail(Error(data.error));
      if (data.ready) {
        if (progress.phase==='loading') progress.phase=stream?'listening':'transcribing';
        publish(); complete(''); return;
      }
      if (typeof data.text==='string') return complete(data.text);
      if (data.progress) {
        sizes.set(data.file,data.progress);
        const mb=Math.floor([...sizes.values()].reduce((a,b)=>a+b,0)/1e6);
        if (mb!==progress.mb) {progress.mb=mb; publish();}
      }
    };
    local.signal.addEventListener('abort',()=>fail(Error('cancel')),{once:true});
    worker.postMessage({language});
    let queue:Promise<unknown>=loaded;
    let pending=0;
    const pcm = new SpeechBuffer(samples=>{
      if (++pending>40) { fail(Error('backlog')); return; }
      queue=queue.then(()=>new Promise<string>(resolve=>{
        complete=resolve;
        worker?.postMessage({samples,language},[samples.buffer]);
      })).then(text=>{
        pending--;
        if (text && !local.signal.aborted) append(text);
      }).catch(e=>fail(e));
    });
    const tick = ()=>{
      progress.seconds=Math.floor(pcm.seconds);
      progress.voice=pcm.voice;
      publish();
    };
    const run = async()=>{
      if (source instanceof File) {
        await loaded;
        await decode(source,pcm,local.signal,async duration=>{
          progress.duration=duration;
          tick(); await queue;
        });
      } else {
        await capture(stream!,pcm,local.signal,stop,tick);
        progress.phase='finishing';
        tick();
      }
      pcm.flush();
      await queue;
    };
    await Promise.race([run(),failure]);
  } finally {
    worker?.terminate(); abort();
    signal.removeEventListener('abort',abort);
  }
}
