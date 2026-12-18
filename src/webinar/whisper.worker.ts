import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import wasm from '../../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm?url';
import mjs from '../../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs?url';

// Run locally, even on machines without WebGPU. Only model files are fetched remotely.
env.allowLocalModels = false;
const backend = env.backends.onnx.wasm!;
backend.numThreads = 1;
backend.wasmPaths = { wasm:new URL(wasm,self.location.href).href, mjs:new URL(mjs,self.location.href).href };
let recognizer: AutomaticSpeechRecognitionPipeline;
self.onmessage = async ({data}:{data:{samples?:Float32Array; language:string}}) => {
  try {
    if (!data.samples) {
      const english=data.language==='english';
      recognizer = await pipeline<'automatic-speech-recognition'>('automatic-speech-recognition',english?'onnx-community/whisper-base.en':'onnx-community/whisper-base',{
        device:'wasm', dtype:'q8', revision:english?'51eefc0af78b103839eda9e7e4f4186acc6517fe':'27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
        progress_callback:p=>{
          if (p.status==='progress') self.postMessage({progress:p.loaded, file:p.file});
        },
      });
      self.postMessage({ready:true});
      return;
    }
    const result = await recognizer(data.samples,{...(data.language==='english'?{}:{language:data.language,task:'transcribe'}),
      max_new_tokens:160, no_repeat_ngram_size:6});
    self.postMessage({text:(Array.isArray(result) ? result[0] : result).text.trim()});
  } catch {
    self.postMessage({error:data.samples ? 'speech' : 'model'});
  }
};
