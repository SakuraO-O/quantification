import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

const sid='9a1869bc-f2ed-4efe-a319-0673b59d58f1';
const request='0a1e8b78-927d-4dda-aa6e-403e1ca3dfb9';
const other='0a1e8b78-927d-4dda-aa6e-403e1ca3dfb8';
const old='11111111-1111-1111-1111-111111111111';
const rpc=async(db,name,args=[])=> (await db.query(
  `select ${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as result`,
  args.map(value=>value&&typeof value==='object'?JSON.stringify(value):value)
)).rows[0].result;

async function install(t) {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);');
  for (const path of readdirSync('supabase/migrations').sort()) {
    await db.exec(readFileSync('supabase/migrations/'+path,'utf8').replace('create extension if not exists pgcrypto;',''));
  }
  await db.query("insert into securities(security_id,symbol,market,name,asset_type,currency) values($1,'sh601899','CN','紫金矿业','股票','CNY')",[old]);
  await rpc(db,'stock_directory_replace',['深圳A股',[{symbol:'sz000001',security_id:sid,name:'平安银行',listing_date:'1991-04-03',industry:'J 金融业'}]]);
  return db;
}

test('registration is atomic, deduplicated and service-owned',async t=>{
  const db=await install(t);
  const register=(id,ranges={market:1,financial:10})=>rpc(db,'stock_observation_enqueue',['sz000001','add',ranges,'bank',id,'maintainer']);
  assert.equal(await rpc(db,'stock_observation_is_open'),false);
  await assert.rejects(register(request),/stock_observation_closed/);
  await db.exec("update stock_observation_release set enabled=true");
  await assert.rejects(register(request,{valuation:1}),/stock_invalid_range/);
  await assert.rejects(rpc(db,'stock_observation_enqueue',['sh510300','add',{market:1},null,request,'maintainer']),/stock_identity_unavailable/);
  assert.equal((await db.query('select count(*)::int n from securities')).rows[0].n,1);
  await db.exec('set role authenticated');
  await assert.rejects(register(request),/permission denied/);
  await assert.rejects(db.query('select * from stock_observations'),/permission denied/);
  await db.exec('set role service_role');
  const first=await register(request);
  assert.equal((await register(other)).task_id,first.task_id);
  assert.equal((await register(request)).job_id,first.job_id);
  const settings=(await db.query('select * from stock_observations')).rows[0];
  assert.equal(settings.publish_ready,false);
  assert.deepEqual(settings.enabled,['financial','market']);
  const tasks=await rpc(db,'stock_task_list',[]);
  assert.equal(tasks.length,1);
  assert.equal(tasks[0].published,false);
  assert.equal(tasks[0].name,'平安银行');
  await assert.rejects(rpc(db,'stock_observation_enqueue',['sz000001','supplement',{valuation:0},null,other,'maintainer']),/stock_not_published/);
});

test('source leases, automatic recovery and targeted retry retain successful steps',async t=>{
  const db=await install(t);
  await db.exec("update stock_observation_release set enabled=true");
  const task=await rpc(db,'stock_observation_enqueue',['sz000001','add',{market:1,financial:3},null,request,'maintainer']);
  await db.exec("update stock_observation_release set enabled=false");
  await assert.rejects(rpc(db,'stock_task_retry',[task.task_id,'market']),/stock_observation_closed/);
  const coordinator=await rpc(db,'data_claim',[task.job_id]);
  const child=await rpc(db,'stock_task_begin_step',[task.job_id,coordinator.lease_token,'market']);
  assert.equal(child.category,'market');
  assert.equal(child.parent_job_id,task.job_id);
  await assert.rejects(rpc(db,'stock_task_begin_step',[task.job_id,request,'financial']),/data_stale_worker/);
  await rpc(db,'data_finish',[child.job_id,child.lease_token,{status:'succeeded'}]);
  await rpc(db,'stock_task_checkpoint',[task.job_id,coordinator.lease_token,'market',{status:'succeeded',rows_received:2}]);
  await assert.rejects(rpc(db,'stock_task_checkpoint',[task.job_id,coordinator.lease_token,'ready',{}]),/stock_market_not_ready/);
  await db.query("update data_jobs set lease_until=now()-interval '1 second' where job_id=$1",[task.job_id]);
  assert.equal(await rpc(db,'data_has_due'),true);
  const recovered=(await db.query('select * from stock_observation_tasks')).rows[0];
  assert.notEqual(recovered.job_id,task.job_id);
  assert.equal(recovered.steps.market.rows_received,2);
  await assert.rejects(rpc(db,'stock_task_checkpoint',[task.job_id,coordinator.lease_token,'financial',{status:'succeeded'}]),/data_stale_worker/);
  const retry=await rpc(db,'data_claim',[recovered.job_id]);
  await rpc(db,'stock_task_checkpoint',[retry.job_id,retry.lease_token,'financial',{status:'failed'}]);
  await rpc(db,'stock_task_checkpoint',[retry.job_id,retry.lease_token,'publish',{status:'failed'}]);
  await rpc(db,'data_finish',[retry.job_id,retry.lease_token,{status:'failed'}]);
  await db.exec("update stock_observation_release set enabled=true");
  const resumed=await rpc(db,'stock_task_retry',[task.task_id,'publish']);
  assert.equal(resumed.steps.market.status,'succeeded');
  assert.equal(resumed.steps.financial.status,'failed');
  assert.equal(resumed.steps.publish,undefined);
});
