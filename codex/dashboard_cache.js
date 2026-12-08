(function(global){
 'use strict';
 class VersionCache {
  constructor(limit=8,bytes=16*1024*1024){this.limit=limit;this.maxBytes=bytes;this.bytes=0;this.entries=new Map();}
  get(key){const entry=this.entries.get(key);if(entry){this.entries.delete(key);this.entries.set(key,entry);}return entry;}
  set(key,value,stamp,scope){this.delete(key);const size=new TextEncoder().encode(JSON.stringify(value)).length;if(size>this.maxBytes)return;
   this.entries.set(key,{value,stamp,scope,size});this.bytes+=size;while(this.entries.size>this.limit||this.bytes>this.maxBytes)this.delete(this.entries.keys().next().value);}
  delete(key){const e=this.entries.get(key);if(e)this.bytes-=e.size;this.entries.delete(key);}
  invalidate(predicate){for(const [key,e] of this.entries)if(predicate(e))this.delete(key);}
  clear(){this.entries.clear();this.bytes=0;}
 }
 function stamp(revisions,tab){if(!revisions)return '';
  const fields=tab==='financial'?['financial']:tab==='dividend'?['amount','payout']:tab==='market'?['market']:['source'];
  const objects=Object.entries(revisions.objects||{}).sort(([a],[b])=>a.localeCompare(b)).map(([id,o])=>[id,...fields.map(k=>o.inputs?.[k]),...(tab==='sources'?[]:[o.generation,o.calculation_version])]);
  return JSON.stringify([revisions.catalog_rev,revisions.day,revisions.publication_version,objects]);
 }
 global.TrendVersionCache={VersionCache,stamp};
})(typeof window==='undefined'?globalThis:window);
