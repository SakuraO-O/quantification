/** Isolated SQL validation benchmark. Never connects to Supabase or creates financial claims. */
import {PGlite} from '@electric-sql/pglite';
import {readFileSync,readdirSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
const iterations=Number(process.argv[2]||30);
if(!Number.isInteger(iterations)||iterations<1||iterations>100)throw new Error('iterations must be 1..100');
const db=new PGlite();
try {
 await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);');
 for(const f of readdirSync('supabase/migrations').sort())await db.exec(readFileSync('supabase/migrations/'+f,'utf8').replace('create extension if not exists pgcrypto;',''));
 await db.exec(`insert into securities(security_id,symbol,market,name,asset_type,currency)
 select md5('fixture-'||i)::uuid,'fixture-'||i,'CN','synthetic','股票','CNY' from generate_series(1,14) i;
 insert into market_daily(security_id,trade_date,open,high,low,close,raw_close,volume,source)
 select security_id,date '2020-01-01'+d,10,11,9,10,12,100,'synthetic' from securities cross join generate_series(0,1250) d;
 insert into asset_daily_signals(security_id,trade_date,close,calculation_version)
 select security_id,trade_date,close,'synthetic' from market_daily;`);
 const old="select jsonb_object_agg(security_id,data_hashes(security_id)) from securities where is_active and asset_type='股票'";
 const modern='select data_revisions()';
 await db.query(old);await db.query(modern);
 const before=[],after=[];
 for(let i=0;i<iterations;i++){
  let t=performance.now();await db.query(old);before.push(performance.now()-t);
  t=performance.now();await db.query(modern);after.push(performance.now()-t);
 }
 const median=a=>[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)];
 console.log(JSON.stringify({scope:'isolated SQL input validation, not browser/network or production',securities:14,days:1251,iterations,
 old_median_ms:median(before),revision_median_ms:median(after),sql_validation_speedup:median(before)/median(after),
 ...(iterations>=30?{old_p95_ms:[...before].sort((a,b)=>a-b)[Math.ceil(iterations*.95)-1],revision_p95_ms:[...after].sort((a,b)=>a-b)[Math.ceil(iterations*.95)-1]}:{})}));
}finally{await db.close();}
