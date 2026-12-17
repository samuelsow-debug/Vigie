import { detectRunways } from './airSitDetect';

self.onmessage=({data:{site,grey,w,h}})=>{
  self.postMessage(detectRunways(site,grey,w,h));
};
