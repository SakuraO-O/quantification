import {assert,assertEquals,assertRejects} from 'jsr:@std/assert';
import {QueryTrace,traceFor} from './performance.ts';
Deno.test('request timings count failed reads and stay isolated without credentials',async()=>{
 const request=new Request('https://test.invalid',{headers:{Authorization:'Bearer secret'}}),trace=traceFor(request);
 assertEquals(trace,traceFor(request));assert(trace!==traceFor(new Request('https://test.invalid')));
 await trace.run('db',()=>Promise.resolve(1));await assertRejects(()=>trace.run('db',()=>Promise.reject(new Error('failed'))));
 assertEquals(trace.queries,2);assert(trace.headers()['Server-Timing'].includes('db;dur='));
 assert(!JSON.stringify(trace.headers()).includes('secret'));assertEquals(new QueryTrace().queries,0);
});
