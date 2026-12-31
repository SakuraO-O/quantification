import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const sid='11111111-1111-1111-1111-111111111111';
async function setup(t){const db=new PGlite();t.after(()=>db.close());await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);');for(const f of readdirSync('supabase/migrations').sort())await db.exec(readFileSync('supabase/migrations/'+f,'utf8').replace('create extension if not exists pgcrypto;',''));await db.query("insert into securities(security_id,symbol,market,name,asset_type,currency) values($1,'sh600900','CN','长江电力','股票','CNY')",[sid]);return db;}
async function rpc(db,name,args=[]){return (await db.query(`select ${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,args.map(v=>v&&typeof v==='object'?JSON.stringify(v):v))).rows[0].result;}
const rev=async db=>(await db.query('select * from data_object_revisions where security_id=$1',[sid])).rows[0];
async function save(db,payload){const input=await rpc(db,'data_detail_inputs_v2',[sid]);return rpc(db,'data_store_result_v2',[sid,input.input_hash,payload,'test',input.input_revisions]);}
test('projected versions preserve global status assets and exact selected quarterly data',async t=>{
 const db=await setup(t),q={review_contract:1,amount:'123.12345678901234',large:Array(1000).fill('evidence')};
 const payload={assets:[{security_id:sid,symbol:'sh600900',market:'CN',quarterly:q,review_field_dependencies:{dividend_yield:['a']}},{symbol:'SPX',market:'US',quarterly:q}],schema_version:1};
 const id=(await db.query("insert into dashboard_versions(is_complete,payload,calculation_version,content_hash) values(true,$1,'test','test') returning dashboard_version_id",[JSON.stringify(payload)])).rows[0].dashboard_version_id;
 const summary=await rpc(db,'dashboard_read_packet',[id,null,false,false]);assert.equal(summary.version.payload.assets.length,2);assert.equal(summary.version.payload.assets[0].quarterly,undefined);assert.deepEqual(summary.version.payload.assets[0].review_field_dependencies,{dividend_yield:['a']});
 const detail=await rpc(db,'dashboard_read_packet',[id,'sh600900',true,false]);assert.equal(detail.version.payload.assets.length,1);assert.deepEqual(detail.version.payload.assets[0].quarterly,q);assert.equal(detail.summary_assets.length,2);assert.equal(detail.summary_assets[1].market,'US');assert(!JSON.stringify(summary).includes('evidence'));
 await db.exec('set role authenticated');await assert.rejects(rpc(db,'dashboard_read_packet',[id,null,false,false]),/permission denied/);
});
test('transactional revisions batch once, ignore no-ops, preserve independent amounts and roll back',async t=>{
 const db=await setup(t);let before=await rev(db);
 await db.query("insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type) select $1,make_date(y,12,31),'net_profit',100,'CNY','annual' from generate_series(2020,2025) y",[sid]);
 let after=await rev(db);assert.equal(after.financial,before.financial+1);assert.equal(after.payout,before.payout+1);assert.equal(after.amount,before.amount);
 before=after;await db.exec('update financial_facts set value=value');assert.deepEqual(await rev(db),before);
 await db.exec('begin');await db.exec('update financial_facts set value=110');await db.exec('rollback');assert.deepEqual(await rev(db),before);
 await db.exec('delete from financial_facts');after=await rev(db);assert.equal(after.financial,before.financial+1);
 await db.exec('set role authenticated');await assert.rejects(rpc(db,'data_revisions'),/permission denied/);
});
test('generations are atomic, precise, bounded and fenced by live input revisions',async t=>{
 const db=await setup(t),payload={market_calculation_version:'market-valuation-v1',single_rows:[{period:'2025-12-31',cells:{net_profit:{value:'123.12345678901234'}}}],annual_rows:[{year:2025,payout_ratio:'4.123456'}],market:[{trade_date:'2026-12-04',raw_close:20,close:18,source:'test',volume_unit:null}]};
 const input=await rpc(db,'data_detail_inputs_v2',[sid]);assert.equal(await save(db,payload),true);
 let row=(await db.query('select * from data_detail_results')).rows[0];assert.equal(row.read_schema_version,2);assert(row.read_generation);const original=row.read_generation;
 const model=await rpc(db,'data_page_models_v2',[[{security_id:sid,period:'2025-12-31'}]]);assert.equal(model.models[0].single_rows[0].cells.net_profit.value,'123.12345678901234');assert.equal(model.models[0].valid.financial,true);
 const market=await rpc(db,'data_market_records_v2',[sid,'2026-12-04','2026-12-04',0,null]);assert.equal(market.total,1);assert.equal(market.items[0].m.volume_unit,null);assert.equal(market.items[0].current,true);
 await db.query("insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type) values($1,'2025-12-31','net_profit',100,'CNY','annual')",[sid]);
 assert.equal(await rpc(db,'data_store_result_v2',[sid,input.input_hash,payload,'test',input.input_revisions]),false);assert.equal((await db.query('select read_generation from data_detail_results')).rows[0].read_generation,original);
 await assert.rejects(save(db,{...payload,market:[payload.market[0],payload.market[0]]}),/duplicate key/);assert.equal((await db.query('select read_generation from data_detail_results')).rows[0].read_generation,original);
 assert.equal((await db.query('select count(*)::int n from data_market_rows')).rows[0].n,1);
 await save(db,payload);await save(db,payload);assert.equal((await db.query('select count(distinct generation)::int n from data_market_rows')).rows[0].n,2);
 // Legacy writer clears the v2 marker rather than mixing new payload with old projected rows.
 await rpc(db,'data_store_result',[sid,(await rpc(db,'data_detail_inputs',[sid])).input_hash,payload,'v1']);row=(await db.query('select * from data_detail_results')).rows[0];assert.equal(row.read_generation,null);assert.equal(row.input_revisions,null);
});
test('raw quotes affect payout/amount, qfq-only changes and task states do not',async t=>{
 const db=await setup(t);
 await db.query("insert into market_daily(security_id,trade_date,open,high,low,close,volume,source,raw_close) values($1,'2026-12-04',10,11,9,10,100,'test',12)",[sid]);
 let before=await rev(db);await db.exec('update market_daily set close=11');let after=await rev(db);assert.equal(after.market,before.market+1);assert.equal(after.amount,before.amount);assert.equal(after.payout,before.payout);
 before=after;await db.exec('update market_daily set raw_close=13');after=await rev(db);assert.equal(after.amount,before.amount+1);assert.equal(after.payout,before.payout+1);
 before=after;await rpc(db,'data_enqueue',[sid,'financial','fetch','retry']);after=await rev(db);assert.equal(after.financial,before.financial);assert(after.source>before.source);
});
test('source changes cover adopted evidence, foreign references and truncate invalidation',async t=>{
 const db=await setup(t);
 const d=(await db.query("insert into source_documents(security_id,source,source_record_id,title,document_type,report_period,content_hash) values($1,'test','doc','report','annual_report','2025-12-31','a') returning source_document_id",[sid])).rows[0].source_document_id;
 let before=await rev(db);await db.query("update source_documents set normalized_facts=$2 where source_document_id=$1",[d,JSON.stringify([{value:1}])]);let after=await rev(db);assert.equal(after.financial,before.financial+1);
 before=after;await db.exec('truncate data_market_rows'); // derived cache is not a source input
 assert.deepEqual(await rev(db),before);await db.exec('truncate financial_facts');after=await rev(db);assert(after.financial>before.financial);assert.equal(after.amount,before.amount);
});


test('aggregated page and detail preserve fresh periods, candidates, exact totals and evidence',async t=>{
 const db=await setup(t);
 const doc=(await db.query("insert into source_documents(security_id,source,source_record_id,title,document_type,report_period,content_hash,document_url) values($1,'test','doc','report','annual_report','2025-12-31','a','https://static.cninfo.com.cn/a.pdf') returning source_document_id",[sid])).rows[0].source_document_id;
 const fact=(await db.query("insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type,source_document_id) values($1,'2025-12-31','net_profit',123.12345678901234,'CNY','annual',$2) returning financial_fact_id",[sid,doc])).rows[0].financial_fact_id;
 const page=await rpc(db,'data_read_page_packet',['financial',{view:'period'},0]);assert.equal(page.total,1);assert.equal(page.items[0].value,'123.12345678901234');assert.equal(page.items[0].verification_status,'candidate');assert.equal(page.items[0].document_url,undefined);assert.equal(page.read_schema_version,2);
 const quarter=await rpc(db,'data_read_page_packet',['financial',{view:'quarter'},0]);assert.equal(quarter.total,1);assert.equal(quarter.items[0].report_period,'2025-12-31');assert.deepEqual(quarter.model_packet.models,[]);assert.equal(quarter.items[0].is_current,true);
 const detail=await rpc(db,'data_read_detail',['financial',fact,null,null,{view:'period'}]);assert.equal(detail.item.id,fact);assert.equal(detail.history.length,1);assert.equal(detail.sources[0].source_document_id,doc);assert.equal(detail.navigation[0].id,fact);
 const source=await rpc(db,'data_read_page_packet',['sources',{view:'records',category:'financial'},0]);assert.equal(source.total,1);assert.equal(source.items.length,1);assert.equal(source.items[0].associated_data,undefined);
 const annual=await rpc(db,'data_read_page_packet',['dividend',{view:'years',year:'2025'},0]);assert.equal(annual.total,1);assert.equal(annual.items[0].fiscal_year,2025);
});
test('source fetch time does not invalidate calculations and cross-issuer evidence remains covered',async t=>{
 const db=await setup(t),other='22222222-2222-2222-2222-222222222222';
 await db.query("insert into securities(security_id,symbol,market,name,asset_type,currency) values($1,'sh600036','CN','银行','股票','CNY')",[other]);
 const doc=(await db.query("insert into source_documents(security_id,source,source_record_id,title,document_type,report_period,content_hash) values($1,'test','doc','report','annual_report','2025-12-31','a') returning source_document_id",[sid])).rows[0].source_document_id;
 await db.query("insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type,source_document_id) values($1,'2025-12-31','net_profit',1,'CNY','annual',$2)",[other,doc]);
 const before=await rev(db);await db.exec("update source_documents set fetched_at=now()+interval '1 second'");assert.equal((await rev(db)).financial,before.financial);assert((await rev(db)).source>before.source);
 const filtered=await rpc(db,'data_market_records_v2',[sid,null,null,0,null]);assert.equal(Object.keys(filtered.revisions.objects).length,2);
 const inputDetail=await rpc(db,'data_read_detail',['context',null,sid,'2025-12-31',null]);assert.equal(Object.keys(inputDetail.revisions.objects).length,2);
 const old=(await db.query('select financial from data_object_revisions where security_id=$1',[other])).rows[0].financial;
 await db.exec("update source_documents set content_hash='b'");assert.equal((await db.query('select financial from data_object_revisions where security_id=$1',[other])).rows[0].financial,old+1);
});
test('v2 projection rejects a stale worker lease atomically and legacy market stays explicitly non-current',async t=>{
 const db=await setup(t),payload={market:[{trade_date:'2026-12-04',close:10,raw_close:11,source:'test'}],single_rows:[],annual_rows:[]};
 await rpc(db,'data_store_result',[sid,(await rpc(db,'data_detail_inputs',[sid])).input_hash,payload,'v1']);
 const page=await rpc(db,'data_market_records_v2',[sid,'2026-12-04','2026-12-04',0,null]);assert.equal(page.items.length,1);assert.equal(page.items[0].current,false);assert.deepEqual(page.fallback_objects,[sid]);
 const job=await rpc(db,'data_enqueue',[sid,'calculation','calculate','manual']);const claimed=await rpc(db,'data_claim',[job.job_id]);
 await db.query("select set_config('request.headers',$1,false)",[JSON.stringify({'x-data-job':claimed.job_id,'x-data-lease':'stale'})]);
 await assert.rejects(save(db,payload),/stale_worker/);assert.equal((await db.query('select read_generation from data_detail_results')).rows[0].read_generation,null);assert.equal((await db.query('select count(*)::int n from data_market_rows')).rows[0].n,0);
});


test('maintenance deleting current projected rows invalidates completeness without deleting source facts',async t=>{
 const db=await setup(t);await save(db,{single_rows:[],annual_rows:[],market:[{trade_date:'2026-12-04',close:10,source:'test'}]});
 await db.exec('delete from data_market_rows');const row=(await db.query('select read_schema_version,read_generation,payload from data_detail_results')).rows[0];assert.equal(row.read_schema_version,null);assert.equal(row.read_generation,null);assert.equal(row.payload.market.length,1);
});


test('large signal coverage batches revise each object once and preserve exact no-ops',async t=>{
 const db=await setup(t);
 const before=await rev(db);
 await db.query(`insert into asset_daily_signals(security_id,trade_date,close,calculation_version,pe_history)
 select $1,'2020-01-01'::date+n,20,'trend-v2.5.0',jsonb_build_object('start','2010-01-01','end','2020-01-01','status','full','sample_count',2400,'evidence',repeat('x',400)) from generate_series(0,999) n`,[sid]);
 const inserted=await rev(db);assert.equal(inserted.market,before.market+1);assert.equal(inserted.amount,before.amount);
 // Share a transaction so the existing updated_at trigger produces the same stamp for an exact no-op.
 await db.exec('begin');
 await db.exec(`update asset_daily_signals set pe_history=pe_history||'{"status":"partial"}'::jsonb`);
 const changed=await rev(db);assert.equal(changed.market,inserted.market+1);
 await db.exec('update asset_daily_signals set pe_history=pe_history');assert.deepEqual(await rev(db),changed);
 await db.exec("delete from asset_daily_signals where trade_date<'2021-01-01'");assert.equal((await rev(db)).market,changed.market+1);await db.exec('commit');
});


test('fresh migration replay retains the reviewed signal-join trigger rather than reinstalling the earlier body',async t=>{
 const db=await setup(t);
 const expected=readFileSync('supabase/migrations/20261213071850_signal_revision_join.sql','utf8').split('as $$')[1].split('$$;')[0];
 const actual=(await db.query("select prosrc from pg_proc where oid='public.data_revision_changed()'::regprocedure")).rows[0].prosrc;
 assert.equal(actual,expected);
});
test('comparison projection pins version, preserves annual evidence and restricts access',async t=>{
 const db=await setup(t),annual={layout:'nonfinancial',years:[2025],rows:{2025:{revenue:{value:100,sources:[{document_id:'evidence',value:'100'}],review_dependencies:['annual:test:2025']}}}};
 const assets=[{security_id:sid,symbol:'sh600900',asset_type:'股票',name:'A',annual,quarterly:{large:Array(1000).fill('unused')},pe:10},{symbol:'sz000651',asset_type:'股票',name:'B',annual:null,close:20,trade_date:'2026-12-29',data_status:'delayed',data_issue:'行情日期滞后',price_available:true},{symbol:'sz000333',asset_type:'股票',name:'unselected',annual}];
 const id=(await db.query("insert into dashboard_versions(is_complete,payload,calculation_version,content_hash) values(true,$1,'test','compare') returning dashboard_version_id",[JSON.stringify({assets})])).rows[0].dashboard_version_id;
 const run=async (symbols,version=id)=>(await db.query('select dashboard_compare_packet($1,$2::text[]) result',[version,symbols])).rows[0].result;
 const result=await run(['sz000651','sh600900']);const compact=(await db.query('select dashboard_compare_view_packet($1,$2::text[]) result',[id,['sz000651','sh600900']])).rows[0].result;assert.deepEqual(compact.version.payload.assets[1].annual.rows['2025'].revenue.value,100);assert.deepEqual(compact.version.payload.assets[1].annual.rows['2025'].revenue.review_dependencies,['annual:test:2025']);assert(!JSON.stringify(compact).includes('evidence'));assert.deepEqual(result.version.payload.assets[1].annual,annual);assert.equal(result.version.dashboard_version_id,id);assert.deepEqual(result.version.payload.assets.map(a=>a.symbol),['sz000651','sh600900']);assert.deepEqual(result.version.payload.assets[1].annual,annual);assert(!JSON.stringify(result).includes('unused'));assert(!JSON.stringify(result).includes('unselected'));
 const source=readFileSync('supabase/functions/dashboard-api/compare.js','utf8');
 const {compare}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 const published=compact.version.payload.assets;
 const own=compare(published,new URLSearchParams('range=5&common=0&read_schema_version=2'));
 assert.deepEqual(own.years,[2021,2022,2023,2024,2025]);
 assert.equal(own.companies[0].values[2].at(-1),null);
 assert.equal(own.companies[1].values[2].at(-1),100/1e8);
 assert.deepEqual(
   [own.companies[0].quote.close,own.companies[0].quote.date,own.companies[0].quote.delayed,own.companies[0].quote.dataIssue],
   [20,'2026-12-29',true,'行情日期滞后']
 );
 assert.deepEqual(compare(published,new URLSearchParams('range=5&common=1')).years,[]);
 assert.equal(await run(['sh600900','sz000651'],'99999999-9999-9999-9999-999999999999'),null);
 await assert.rejects(run(['sh600900','sh600900']),/invalid_symbols/);
 await db.exec('set role authenticated');await assert.rejects(run(['sh600900','sz000651']),/permission denied/);
});
