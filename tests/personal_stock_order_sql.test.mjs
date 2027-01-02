import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

const accounts=['11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222'];
const rpc=async(db,name,args)=>(await db.query(
  `select ${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,args)).rows[0].result;

test('personal orders stay isolated, accept published stocks and fence stale saves',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);');
  for(const name of readdirSync('supabase/migrations').sort()){
    await db.exec(readFileSync('supabase/migrations/'+name,'utf8').replace('create extension if not exists pgcrypto;',''));
  }
  await db.query('insert into auth.users values($1),($2)',accounts);
  const batch=(await db.query("insert into dashboard_batches(phase,tasks) values('manual','{}') returning batch_id")).rows[0];
  const attempt=await rpc(db,'begin_dashboard_publication',[batch.batch_id]);
  const payload={latest_market_date:'2026-12-31',assets:[
    {symbol:'sh600900',asset_type:'股票'},{symbol:'sh600036',asset_type:'股票'},{symbol:'sz399006',asset_type:'指数'}
  ]};
  const version=await rpc(db,'finish_dashboard_publication',[attempt.check_id,JSON.stringify(payload),true,'{}','fixture','preference-fixture']);
  const get=user=>rpc(db,'personal_stock_order_get',[user]);
  const save=(user,symbols,revision)=>rpc(db,'personal_stock_order_save',[user,symbols,revision]);
  await db.exec('set role authenticated');
  await assert.rejects(get(accounts[1]),/permission denied/);
  await assert.rejects(db.query('select * from personal_stock_order'),/permission denied/);
  await db.exec('set role service_role');
  const withOrder=['sh600036','sh600900'];
  assert.deepEqual(await get(accounts[0]),{symbols:[],revision:0});
  assert.deepEqual(await save(accounts[0],withOrder,0),{symbols:withOrder,revision:1});
  assert.deepEqual(await get(accounts[1]),{symbols:[],revision:0});
  await save(accounts[1],['sh600900'],0);
  await assert.rejects(save(accounts[0],['sh600900'],0),/stock_order_changed/);
  await assert.rejects(save(accounts[0],['sh600900','sh600900'],1),/invalid_stock_order/);
  await assert.rejects(save(accounts[0],['sh600901'],1),/stock_order_assets_changed/);
  await assert.rejects(save(accounts[0],['sz399006'],1),/stock_order_assets_changed/);
  assert.deepEqual(await get(accounts[0]),{symbols:withOrder,revision:1});
  assert.deepEqual(await save(accounts[0],[],1),{symbols:[],revision:2});
  assert.deepEqual(await get(accounts[1]),{symbols:['sh600900'],revision:1});
  await db.exec('reset role');
  assert.equal((await rpc(db,'dashboard_runtime_status',[])).current_version_id,version.dashboard_version_id);
});
