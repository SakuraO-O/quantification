import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

const directory=new URL('../supabase/migrations/',import.meta.url);
const migration=readFileSync(new URL('20261129055924_portfolio_configuration_display.sql',directory),'utf8');
const categories=['海外','红利','成长','债券','大宗商品','现金'];
const user='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
test('portfolio SQL implements partial data, raw calculations and atomic saves',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);');
 for(const file of readdirSync(directory).filter(x=>x.endsWith('.sql')).sort())await db.exec(readFileSync(new URL(file,directory),'utf8').replace('create extension if not exists pgcrypto;',''));
 await db.query('insert into auth.users(id) values($1)',[user]);
 const packet=async()=>(await db.query('select compute_portfolio_allocation() as result')).rows[0].result;
 const save=async(type,values,date='2026-11-29')=>(await db.query('select save_portfolio_allocation_and_compute($1,$2,$3,$4) as result',[type,date,JSON.stringify(categories.map((category,i)=>({category,value:values[i]}))),user])).rows[0].result;
 const reset=()=>db.exec('truncate portfolio_allocations');
 await t.test('empty and one-sided configuration never fabricates zero or a balanced state',async()=>{
  await reset();let p=await packet();assert.equal(p.status,'unconfigured');assert.equal(p.target_data_date,null);assert(p.rows.every(r=>r.deviation===null&&r.deviation_state===null));
  const saved=await save('target_ratio',[20,20,20,25,10,5],'2026-11-26');assert.equal(saved.allocation.rows[0].target_ratio,20);assert.equal(saved.allocation.status,'partial');p=await packet();assert.equal(p.status,'partial');assert.equal(p.target_data_date,'2026-11-26');assert.equal(p.actual_data_date,null);assert.equal(p.rows[0].target_ratio,20);assert.equal(p.rows[0].actual_ratio,null);assert.equal(p.rows[0].target_amount,null);
  await reset();await save('actual_amount',[220400,200000,200000,250000,100000,29600]);p=await packet();assert.equal(p.status,'partial');assert.equal(p.rows[0].actual_ratio,22.04);assert.equal(p.rows[0].target_ratio,null);assert.equal(p.rows[0].deviation_state,null);
 });
 await t.test('owner returns all fields with unrounded calculations and precise thresholds',async()=>{
  await save('target_ratio',[20,20,20,25,10,5],'2026-11-26');let p=await packet();assert.equal(p.status,'ready');assert.deepEqual(p.rows.map(r=>r.category),categories);assert.equal(p.rows[0].target_amount,200000);assert.equal(p.rows[0].deviation,2.04);assert.equal(p.rows[0].deviation_state,'关注');assert.equal(p.rows[0].theoretical_adjustment_amount,-20400);
  for(const [delta,state] of [[-5.01,'明显低配'],[-5,'关注'],[-2,'均衡'],[2,'均衡'],[5,'关注'],[5.01,'明显超配']]){
   await save('actual_amount',[(20+delta)*10000,200000,(20-delta)*10000,250000,100000,50000].map(v=>Number(v.toFixed(2))));
   p=await packet();assert.equal(p.rows[0].deviation_state,state);
  }
 });
 await t.test('data dates are independent maxima while latest saved values remain editable',async()=>{
  await reset();await save('target_ratio',[20,20,20,25,10,5],'2026-11-26');await save('actual_amount',[1,2,3,4,5,6],'2026-11-28');
  await save('target_ratio',[21,19,20,25,10,5],'2026-11-20');let p=await packet();assert.equal(p.target_data_date,'2026-11-26');assert.equal(p.actual_data_date,'2026-11-28');assert.equal(p.rows[0].target_ratio,21);assert.equal(p.rows[0].actual_amount,1);
 });
 await t.test('malformed batches, precision, duplicate or extra categories and zero totals cannot write',async()=>{
  await reset();const invalid=[['target_ratio',[20.01,19.99,20,25,10,5]],['target_ratio',[101,0,0,0,0,0]],['target_ratio',[20,20,20,25,10,4]],['actual_amount',[1.001,2,3,4,5,6]],['actual_amount',[-1,2,3,4,5,6]],['actual_amount',[0,0,0,0,0,0]]];
  for(const [type,values] of invalid)await assert.rejects(save(type,values),/invalid_portfolio|total_100|all_zero/);
  const valid=categories.map(category=>({category,value:1}));
  for(const values of [[...valid,{category:'其他',value:1}],[...valid.slice(0,5),valid[0]],valid.map((x,i)=>i?x:{...x,value:null})])await assert.rejects(db.query('select save_portfolio_allocation_and_compute($1,$2,$3,$4)',['actual_amount','2026-11-29',JSON.stringify(values),user]),/invalid_portfolio/);
  assert.equal((await db.query('select count(*)::int n from portfolio_allocations')).rows[0].n,0);
 });
 await t.test('a calculation failure rolls back the entire save and version',async()=>{
  await save('actual_amount',[1,2,3,4,5,6]);const before=(await db.query('select count(*)::int n,max(version) v from portfolio_allocations')).rows[0];
  await db.exec("create or replace function public.compute_portfolio_allocation() returns jsonb language plpgsql as $$ begin raise exception 'simulated_compute_failure';end;$$");
  await assert.rejects(save('actual_amount',[2,2,3,4,5,6]),/simulated_compute_failure/);
  assert.deepEqual((await db.query('select count(*)::int n,max(version) v from portfolio_allocations')).rows[0],before);
  await db.exec(migration);
 });
 await t.test('service-only configuration RPCs cannot be called by browser database roles',async()=>{
  for(const role of ['anon','authenticated']){await db.exec(`set role ${role}`);await assert.rejects(packet(),/permission denied/);await assert.rejects(save('actual_amount',[1,2,3,4,5,6]),/permission denied/);await db.exec('reset role');}
 });
});
