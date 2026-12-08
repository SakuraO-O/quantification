// Per-request timings only. Never retain credentials or business payloads.
export class QueryTrace {
  readonly id = crypto.randomUUID();
  readonly started = performance.now();
  times: Record<string,number> = {};
  queries = 0;
  async run<T>(name:string, work:()=>Promise<T>):Promise<T> {
    const start=performance.now();if(name==='db')this.queries++;
    try{return await work();}finally{this.times[name]=(this.times[name]||0)+performance.now()-start;}
  }
  headers() {
    return {'X-Request-ID':this.id,'X-Query-Count':String(this.queries),
      'Server-Timing':Object.entries({...this.times,total:performance.now()-this.started}).map(([k,v])=>`${k};dur=${v.toFixed(2)}`).join(', ')};
  }
}
const requests=new WeakMap<Request,QueryTrace>();
export function traceFor(request:Request) {let trace=requests.get(request);if(!trace){trace=new QueryTrace();requests.set(request,trace);}return trace;}
