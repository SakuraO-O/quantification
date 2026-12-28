import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const sid='11111111-1111-1111-1111-111111111111';
async function rpc(db,name,args=[]){return (await db.query(`select ${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as result`,args.map(v=>typeof v==='object'&&v!==null?JSON.stringify(v):v))).rows[0].result;}
async function setup(t,before=null){
 const db=new PGlite();t.after(()=>db.close());
 await db.exec('create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);');
 for(const f of readdirSync('supabase/migrations').sort().filter(f=>!before||f<before))await db.exec(readFileSync('supabase/migrations/'+f,'utf8').replace('create extension if not exists pgcrypto;',''));
 await db.query("insert into securities(security_id,symbol,market,name,asset_type,currency) values($1,'sh600900','CN','长江电力','股票','CNY')",[sid]);
 return db;
}
async function doc(db,period='2024-12-31',type='annual_report',scope={}){
 return (await db.query(`insert into source_documents(security_id,source,source_record_id,title,document_type,report_period,document_url,content_hash,evidence_scope)
 values($1,'cninfo',gen_random_uuid()::text,'真实报告测试',$2,$3,'https://static.cninfo.com.cn/test.pdf',$4,$5) returning source_document_id`,[sid,type,period,'a'.repeat(64),JSON.stringify(scope)])).rows[0].source_document_id;
}
async function event(db,document,total='100000000',stage='implemented'){
 return (await db.query(`insert into dividend_events(security_id,fiscal_year,report_period,plan_key,announcement_id,event_stage,
 cash_dividend_per_share,cash_dividend_total,source_document_id,ex_date,share_basis_date,approval_basis,approval_date,bonus_shares_per_share,transfer_shares_per_share,is_current)
 values($1,2024,'2024-12-31','plan-2024',gen_random_uuid()::text,$2,0.5,$3,$4,'2025-06-01','2025-05-31','shareholder_resolution','2025-05-01',0,0,true) returning dividend_event_id`,[sid,stage,total,document])).rows[0].dividend_event_id;
}
test('joint dividend editing preserves share metadata, independent annual state and atomic precision',async t=>{
 const db=await setup(t),document=await doc(db,'2024-12-31','dividend_announcement'),id=await event(db,document,null);
 const p={request_id:'22222222-2222-2222-2222-222222222222',id,version:1,mode:'confirm',evidence_id:document};
 await assert.rejects(rpc(db,'dividend_save',[p,'owner']),/invalid_value/);
 const saved=await rpc(db,'dividend_save',[{...p,mode:'edit',amount:'0.5',total:'123456789.123456'},'owner']);
 const row=(await db.query('select * from data_dividend_records where id=$1',[saved.id])).rows[0];
 assert.equal(row.amount_status,'verified');assert.equal(row.total_status,'verified');
 assert.equal(row.cash_dividend_total,'123456789.123456');assert.equal(new Date(row.share_basis_date).toISOString().slice(0,10),'2025-05-31');
 assert.equal((await db.query('select status from dividend_year_reviews where security_id=$1',[sid])).rows[0].status,'pending');
 assert.equal((await rpc(db,'dividend_save',[{...p,mode:'edit',amount:'0.5',total:'123456789.123456'},'owner'])).replayed,true);
 await assert.rejects(rpc(db,'dividend_save',[{...p,request_id:'33333333-3333-3333-3333-333333333333',mode:'edit',amount:'0.6',total:'1'},'owner']),/version_changed/);
 assert.equal((await db.query('select count(*)::int n from dividend_events')).rows[0].n,2);
});
test('a missing-total snapshot cannot support joint verification and failed audit rolls back both fields',async t=>{
 const db=await setup(t),document=await doc(db,'2024-12-31','structured_dividend_event'),id=await event(db,document,null);
 const payload={request_id:'22222222-2222-2222-2222-222222222222',id,version:1,mode:'edit',amount:'0.5',total:'100',evidence_id:document};
 await assert.rejects(rpc(db,'dividend_save',[payload,'owner']),/evidence_incomplete/);
 const formal=await doc(db,'2024-12-31','dividend_announcement');
 await db.exec(`create function reject_dividend_audit() returns trigger language plpgsql as $$ begin
 if new.event_type='dividend_save' then raise exception 'audit_down';end if;return new;end $$;
 create trigger reject_dividend_audit before insert on review_events for each row execute function reject_dividend_audit();`);
 await assert.rejects(rpc(db,'dividend_save',[{...payload,evidence_id:formal},'owner']),/audit_down/);
 const original=(await db.query('select is_current,verification_status,cash_dividend_total from dividend_events where dividend_event_id=$1',[id])).rows[0];
 assert.equal(original.is_current,true);assert.equal(original.cash_dividend_total,null);assert.equal(original.verification_status,'candidate');
});
test('annual zero requires saved explicit full-year coverage and remains separate from single plans',async t=>{
 const db=await setup(t),document=await doc(db);
 const payload={security_id:sid,year:2024,version:0,evidence_id:document,scope_checked:true,conclusion:'zero'};
 await assert.rejects(rpc(db,'dividend_annual_save',[payload,'owner']),/zero_evidence/);
 await db.query("update source_documents set evidence_scope=$1 where source_document_id=$2",[JSON.stringify({full_year:true,cash_dividend_conclusion:'zero'}),document]);
 await rpc(db,'dividend_annual_save',[payload,'owner']);
 const year=(await db.query('select * from dividend_year_reviews where security_id=$1',[sid])).rows[0];assert.equal(year.status,'complete');assert.equal(year.zero_confirmed,true);
});
test('source jobs deduplicate objects, reject late writes and preserve previous successful data on retry',async t=>{
 const db=await setup(t);
 const first=await rpc(db,'data_enqueue',[sid,'financial','fetch','retry']);
 assert.equal((await rpc(db,'data_enqueue',[sid,'financial','fetch','retry'])).job_id,first.job_id);
 assert.equal(await rpc(db,'data_dispatch_claim',[first.job_id]),true);assert.equal(await rpc(db,'data_dispatch_claim',[first.job_id]),false);
 const claimed=await rpc(db,'data_claim',[first.job_id]);assert(claimed.lease_token);
 const insert=()=>db.query("insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type) values($1,'2024-12-31','net_profit',100,'CNY','annual')",[sid]);
 await assert.rejects(insert(),/object_busy/);
 await db.query("select set_config('request.headers',$1,false)",[JSON.stringify({'x-data-job':claimed.job_id,'x-data-lease':claimed.lease_token})]);await insert();
 await db.exec("update data_jobs set lease_until=now()-interval '1 second'");
 await assert.rejects(db.query('update financial_facts set value=110'),/stale_worker/);
 await db.query("select set_config('request.headers','{}',false)");
 await rpc(db,'data_reap');
 assert.equal((await rpc(db,'data_finish',[claimed.job_id,claimed.lease_token,{status:'succeeded'}])).stale,true);
 assert.equal((await db.query('select value::text from financial_facts')).rows[0].value,'100');
 assert.equal((await db.query('select consecutive_failures from data_source_objects')).rows[0].consecutive_failures,1);
});
test('automatic backoff is a persisted due job, and a connection check only unlocks manual retry',async t=>{
 const db=await setup(t);
 const first=await rpc(db,'data_enqueue',[sid,'dividend','fetch','retry']);const claimed=await rpc(db,'data_claim',[first.job_id]);
 await rpc(db,'data_finish',[claimed.job_id,claimed.lease_token,{status:'failed',error:'timeout'}]);
 const overview=(await db.query('select * from data_source_overview where security_id=$1 and category=$2',[sid,'dividend'])).rows[0];assert.equal(overview.state,'backoff');assert(overview.next_retry_at);
 const promoted=await rpc(db,'data_enqueue',[sid,'dividend','fetch','retry']);const next=await rpc(db,'data_claim',[promoted.job_id]);
 await rpc(db,'data_finish',[next.job_id,next.lease_token,{status:'failed',error:'401 auth',account_error:true}]);
 const before=(await db.query('select * from data_source_objects')).rows[0];assert.equal(before.state,'paused');
 await assert.rejects(rpc(db,'data_enqueue',[sid,'dividend','fetch','retry']),/account_paused/);
 const check=await rpc(db,'data_enqueue',[sid,'dividend','check','retry']);const checkClaim=await rpc(db,'data_claim',[check.job_id]);
 await rpc(db,'data_finish',[check.job_id,checkClaim.lease_token,{status:'succeeded'}]);
 const after=(await db.query('select * from data_source_objects')).rows[0];assert.equal(after.state,'ready');assert.deepEqual(after.last_success_at,before.last_success_at);assert.deepEqual(after.last_attempt_at,before.last_attempt_at);
});
test('read-model compare-and-set and separate dependencies retain amounts after a profit correction',async t=>{
 const db=await setup(t);
 await db.query("insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type) values($1,'2024-12-31','net_profit',100,'CNY','annual')",[sid]);
 const hash=await rpc(db,'data_input_hash',[sid]);
 assert.equal(await rpc(db,'data_store_result',[sid,hash,{single_rows:[],annual_rows:[],market:[]},'test']),true);
 const before=await rpc(db,'data_hashes',[sid]);
 await db.exec('update financial_facts set value=110');
 assert.equal(await rpc(db,'data_store_result',[sid,hash,{},'test']),false);
 const after=await rpc(db,'data_hashes',[sid]);assert.equal(after.amount,before.amount);assert.notEqual(after.payout,before.payout);assert.notEqual(after.financial,before.financial);
 await db.exec('set role authenticated');await assert.rejects(rpc(db,'data_claim',[]),/permission denied/);await assert.rejects(rpc(db,'data_market_records',[]),/permission denied/);
});

test('point basis migration preserves identity, history and current explicit precedence with stored rows',async t=>{
 const file='20261207040000_financial_basis_completion.sql';const db=await setup(t,file);
 const d=await doc(db,'2024-12-31');
 const insert=async(period,version,value)=> (await db.query(`insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type,source_document_id,version,is_current,verification_status)
 values($1,'2024-12-31','asset_liability_ratio',$2,'percent',$3,$4,$5,true,'verified') returning financial_fact_id,created_at`,[sid,value,period,d,version])).rows[0];
 const old=await insert('annual',1,30),point=await insert('quarter_end',2,35);
 await db.exec(readFileSync('supabase/migrations/'+file,'utf8'));
 const rows=(await db.query('select financial_fact_id,period_type,value::text,is_current,created_at from financial_facts order by version')).rows;
 assert.equal(rows[0].financial_fact_id,old.financial_fact_id);assert.equal(rows[0].value,'30');assert.equal(rows[0].is_current,false);
 assert.equal(rows[0].period_type,'quarter_end');assert.deepEqual(rows[0].created_at,old.created_at);
 assert.equal(rows[1].financial_fact_id,point.financial_fact_id);assert.equal(rows[1].is_current,true);
});
test('legacy annual zero without evidence is invalidated but explicit stored full-year proof survives',async t=>{
 const file='20261207050000_annual_evidence_compatibility.sql';const db=await setup(t,file);
 const plain=await doc(db,'2024-12-31'),proof=await doc(db,'2023-12-31','annual_report',{full_year:true,cash_dividend_conclusion:'zero'});
 await db.query("insert into dividend_year_reviews(security_id,fiscal_year,status,source_document_id) values($1,2024,'complete',$2),($1,2023,'complete',$3)",[sid,plain,proof]);
 await db.exec(readFileSync('supabase/migrations/'+file,'utf8'));
 const rows=(await db.query('select * from dividend_year_reviews order by fiscal_year desc')).rows;
 assert.equal(rows[0].status,'pending');assert.equal(rows[0].version,2);assert.equal(rows[1].status,'complete');assert.equal(rows[1].zero_confirmed,true);
 assert.equal(rows[1].evidence_scope.cash_dividend_conclusion,'zero');
 assert.equal((await db.query("select count(*)::int n from review_events where event_type='annual_evidence_invalidated'")).rows[0].n,1);
});
test('market queries keep complete price-signal pairs across pages and source/date filters',async t=>{
 const db=await setup(t);const market=Array.from({length:61},(_,i)=>({trade_date:new Date(Date.UTC(2026,9,1+i)).toISOString().slice(0,10),raw_close:10+i,close:9+i,source:i%2?'tencent':'eastmoney',signal:{close:9+i,ma20:8+i}}));
 const hash=await rpc(db,'data_input_hash',[sid]);await rpc(db,'data_store_result',[sid,hash,{market},'test']);
 const first=await rpc(db,'data_market_records',[sid,'2026-10-01','2026-11-30',0,null]);
 const second=await rpc(db,'data_market_records',[sid,'2026-10-01','2026-11-30',1,null]);
 assert.equal(first.total,61);assert.equal(first.items.length,50);assert.equal(second.items.length,11);
 assert.equal(new Set([...first.items,...second.items].map(r=>r.m.trade_date)).size,61);
 assert.equal(first.items[0].m.signal.close,first.items[0].m.close);
 const selected=await rpc(db,'data_market_records',[sid,'2026-10-02','2026-10-04',0,'tencent']);assert.equal(selected.total,2);
 assert.deepEqual(selected.items.map(r=>r.m.trade_date),['2026-10-04','2026-10-02']);
});
test('read-model writes require the actual task object and a live lease',async t=>{
 const db=await setup(t);const queued=await rpc(db,'data_enqueue',[sid,'calculation','calculate','manual']);const task=await rpc(db,'data_claim',[queued.job_id]);
 await db.query("select set_config('request.headers',$1,false)",[JSON.stringify({'x-data-job':task.job_id,'x-data-lease':task.lease_token})]);
 await assert.rejects(rpc(db,'data_store_result',['22222222-2222-2222-2222-222222222222','hash',{},'test']),/wrong_object/);
 await db.exec("update data_jobs set lease_until=now()-interval '1 second'");
 await assert.rejects(rpc(db,'data_store_result',[sid,'hash',{},'test']),/stale_worker/);
 assert.equal((await db.query('select count(*)::int n from data_detail_results')).rows[0].n,0);
});

test('unchanged candidate amounts confirm together and adopted evidence remains a browsable source',async t=>{
 const db=await setup(t),original=await doc(db,'2024-12-31','structured_dividend_event'),formal=await doc(db,'2024-12-31','dividend_announcement');
 const id=await event(db,original,'100');
 const before=(await db.query('select created_at from dividend_events where dividend_event_id=$1',[id])).rows[0].created_at;
 await rpc(db,'dividend_save',[{request_id:'55555555-5555-5555-5555-555555555555',id,version:1,mode:'edit',amount:'0.5',total:'100',evidence_id:formal},'owner']);
 const row=(await db.query('select * from data_dividend_records where id=$1',[id])).rows[0];assert.equal(row.amount_status,'verified');assert.equal(row.total_status,'verified');assert.equal(row.version,1);assert.deepEqual(row.created_at,before);
 const sources=(await db.query("select id from data_source_records where category='dividend'")).rows;assert(sources.some(s=>s.id===formal));assert(sources.some(s=>s.id===original));
});

test('all fourteen supported source metrics can replace their current fact without expanding the legacy Wind queue',async t=>{
 const db=await setup(t),first=await doc(db),second=await doc(db);
 const definitions=(await db.query("select metric_code,unit from metric_definitions where metric_code in ('net_profit','deducted_net_profit','revenue','operating_cashflow','roe','asset_liability_ratio','earnings_per_share','free_cashflow','interest_debt_ratio','operating_cashflow_per_share','capital_ratio','net_interest_margin','non_performing_loan_ratio','provision_coverage')")).rows;
 assert.equal(definitions.length,14);
 for(const {metric_code,unit} of definitions){
  const period_type=['asset_liability_ratio','interest_debt_ratio','capital_ratio','non_performing_loan_ratio','provision_coverage'].includes(metric_code)?'quarter_end':'annual';
  const original=(await db.query("insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type,source_document_id,is_current) values($1,'2024-12-31',$2,1,$3,$4,$5,true) returning financial_fact_id",[sid,metric_code,unit,period_type,first])).rows[0].financial_fact_id;
  const result=await rpc(db,'review_observe',['financial',sid,{source_document_id:second,observation_hash:metric_code+'-new',fact:{report_period:'2024-12-31',metric_code,value:'2',unit,period_type}},'source']);
  assert.equal(result.changed,true,metric_code);assert.notEqual(result.id,original);
  const item=await rpc(db,'review_item',['financial',result.id]);assert.equal(item.value,'2');assert.equal(item.version,2);
 }
 assert.equal((await db.query("select count(*)::int n from quarterly_review_records where kind='financial'")).rows[0].n,6);
 assert.equal((await db.query('select count(*)::int n from review_jobs')).rows[0].n,0);
 await db.exec('set role authenticated');await assert.rejects(db.query('select * from review_current_records'),/permission denied/);
});
test('older financial and dividend facts remain observable outside the legacy workbench reporting window',async t=>{
 const db=await setup(t),recent=await doc(db,'2026-12-31'),old=await doc(db,'2010-12-31'),next=await doc(db,'2010-12-31');
 await db.query("insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type,source_document_id,is_current) values($1,'2026-12-31','revenue',10,'CNY','annual',$2,true),($1,'2010-12-31','revenue',1,'CNY','annual',$3,true)",[sid,recent,old]);
 const dividend=(await db.query("insert into dividend_events(security_id,report_period,fiscal_year,plan_key,announcement_id,event_stage,cash_dividend_per_share,source_document_id,is_current) values($1,'2010-12-31',2010,'old-plan','old-announcement','proposal',0.5,$2,true) returning dividend_event_id",[sid,old])).rows[0].dividend_event_id;
 const oldItem=await rpc(db,'review_item',['dividend',dividend]);assert.equal(oldItem.metadata_complete,false);
 const financial=await rpc(db,'review_observe',['financial',sid,{source_document_id:next,observation_hash:'old-revenue-new',fact:{report_period:'2010-12-31',metric_code:'revenue',value:'2',unit:'CNY',period_type:'annual'}},'source']);assert.equal(financial.changed,true);
 const plan=await rpc(db,'review_observe',['dividend',sid,{source_document_id:next,observation_hash:'old-plan-new',fact:{report_period:'2010-12-31',fiscal_year:2010,plan_key:'old-plan',announcement_id:'old-announcement',event_stage:'proposal',value:'0.6'}},'source']);assert.equal(plan.changed,true);
 assert.equal((await rpc(db,'review_item',['dividend',plan.id])).value,'0.6');
 assert.equal((await db.query("select count(*)::int n from quarterly_review_records where report_period='2010-12-31'")).rows[0].n,0);
 assert.equal((await db.query('select count(*)::int n from review_jobs')).rows[0].n,0);
});


test('financial server paging keeps all six cells together, precise values, complete totals and global navigation',async t=>{
 const db=await setup(t);
 await db.query(`insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type)
 select $1,(make_date(y,1,1)+q*interval '3 months'-interval '1 day')::date,m,'123456789.12345678901234','CNY',
 case when m='asset_liability_ratio' then 'quarter_end' when q=4 then 'annual' else 'year_to_date' end
 from generate_series(2000,2025) y cross join generate_series(1,4) q
 cross join unnest(array['revenue','net_profit','deducted_net_profit','operating_cashflow','roe','asset_liability_ratio']) m`,[sid]);
 const ids=new Set();let seen=0;
 for(let page=0;page<3;page++) {
  const result=await rpc(db,'data_financial_page',[{view:'period'},page,false]);
  assert.equal(result.total,104);assert.equal(result.page,page);assert.equal(result.page_size,50);
  assert.equal(result.items.length,page===2?24:300);
  const periods=new Set(result.items.map(r=>r.report_period));assert.equal(periods.size,page===2?4:50);
  for(const row of result.items){assert(!ids.has(row.id));ids.add(row.id);seen++;assert.equal(row.value,'123456789.12345678901234');}
  for(const period of periods)assert.equal(result.items.filter(r=>r.report_period===period).length,6);
 }
 assert.equal(seen,624);
 const nav=await rpc(db,'data_financial_page',[{view:'period'},0,true]);assert.equal(nav.items.length,624);
 const p1=await rpc(db,'data_financial_page',[{view:'period'},0,false]);
 assert.deepEqual(nav.items.slice(0,300).map(r=>r.id),p1.items.map(r=>r.id));
 const metric=await rpc(db,'data_financial_page',[{view:'metric',metric:'revenue'},1,false]);assert.equal(metric.total,104);assert.equal(metric.items.length,50);
 const year=await rpc(db,'data_financial_page',[{view:'year',metric:'revenue',period:'03-31',history:true},0,false]);assert.equal(year.total,26);assert.equal(year.items.length,156);
 const quarter=await rpc(db,'data_financial_page',[{view:'quarter',quarter:'2',year:'2025'},0,true]);assert.equal(quarter.items.length,6);assert(quarter.items.slice(0,5).every(r=>r.kind==='calculation'&&r.period==='2025-06-30'));assert.equal(quarter.items[5].kind,'financial');
 const original=p1.items[0];await db.query('update financial_facts set is_current=false where financial_fact_id=$1',[original.id]);
 await db.query(`insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type,version) values($1,$2,$3,5,'CNY',$4,2)`,[sid,original.report_period,original.metric_code,original.period_type]);
 assert.equal((await rpc(db,'data_financial_page',[{view:'metric'},0,false])).total,624);
 assert.equal((await rpc(db,'data_financial_page',[{view:'metric',history:true},0,false])).total,625);
 const options=await rpc(db,'data_detail_options');assert.equal(options.financial_years.length,26);assert.equal(options.stocks.length,1);assert.equal(options.financial,undefined);
 await db.exec('set role authenticated');await assert.rejects(rpc(db,'data_financial_page',[{view:'period'},0,false]),/permission denied/);await assert.rejects(rpc(db,'data_detail_options'),/permission denied/);
});

test('paged models return only requested periods and their current/prior facts, annual filters precede paging',async t=>{
 const db=await setup(t);
 await db.query(`insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type)
 select $1,p::date,'net_profit',100,'CNY','year_to_date' from unnest(array['2026-03-31','2026-06-30','2026-09-30']) p`,[sid]);
 const payload={single_rows:['2026-03-31','2026-06-30','2026-09-30'].map(period=>({period,cells:{net_profit:{value:100}}})),annual_rows:[{year:2025},{year:2026}],market:Array(2000).fill({trade_date:'2026-06-30'})};
 assert.equal(await rpc(db,'data_store_result',[sid,await rpc(db,'data_input_hash',[sid]),payload,'test']),true);
 const data=await rpc(db,'data_page_models',[[{security_id:sid,period:'2026-06-30'}]]);
 assert.equal(data.models.length,1);assert.equal(data.models[0].single_rows.length,1);assert.equal(data.models[0].single_rows[0].period,'2026-06-30');
 assert.equal(data.models[0].annual_rows.length,1);assert.equal(data.models[0].annual_rows[0].year,2026);assert.equal(data.models[0].market,undefined);
 assert.deepEqual(data.financial.map(f=>f.report_period).sort(),['2026-03-31','2026-06-30']);
 const annual=await rpc(db,'data_annual_page',[{stock:sid,year:'2025',complete:'pending'},0]);assert.equal(annual.total,1);assert.equal(annual.items.length,1);
});

test('year ranges and six numeric sorts run before logical paging and share navigation order',async t=>{
 const db=await setup(t);
 for(let i=0;i<64;i++){
  const year=2000+Math.floor(i/4),month=['03-31','06-30','09-30','12-31'][i%4],period=`${year}-${month}`;
  for(const metric of ['revenue','net_profit','deducted_net_profit','operating_cashflow','roe','asset_liability_ratio']){
   await db.query(`insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type)
    values($1,$2,$3,$4,$5,$6)`,[sid,period,metric,i===63?null:i-30,metric==='roe'||metric==='asset_liability_ratio'?'percent':'CNY',metric==='asset_liability_ratio'?'quarter_end':month==='12-31'?'annual':'year_to_date']);
  }
 }
 for(const metric of ['revenue','net_profit','deducted_net_profit','operating_cashflow','roe','asset_liability_ratio']){
  const filter={view:'period',year_from:'2000',year_to:'2015',sort_by:metric,sort_dir:'asc'};
  const first=await rpc(db,'data_financial_page',[filter,0,false]),second=await rpc(db,'data_financial_page',[filter,1,false]);
  assert.equal(first.total,64);assert.equal(first.items.length,300);assert.equal(second.items.length,84);
  const values=[...first.items,...second.items].filter(f=>f.metric_code===metric).map(f=>f.value);
  assert.deepEqual(values.slice(0,63).map(Number),Array.from({length:63},(_,i)=>i-30));assert.equal(values[63],null);
  const nav=await rpc(db,'data_financial_page',[filter,0,true]);
  assert.equal(nav.items[0].id,first.items[0].id);
  const bounded=await rpc(db,'data_financial_page',[{...filter,year_from:'2001',year_to:'2002'},0,false]);assert.equal(bounded.total,8);
 }
 const packet=await rpc(db,'data_read_page',['financial',{view:'metric',year_from:'2001',year_to:'2002'},0]);
 assert.equal(packet.total,48);assert(packet.items.every(f=>f.created_at));assert.equal(packet.items[0].verified_at,null);
});

test('new annual readiness rejects a legacy calculation while keeping financial and market dependencies independent',async t=>{
 const db=await setup(t);
 const inputs=await rpc(db,'data_detail_inputs_v2',[sid]);
 await rpc(db,'data_store_result_v2',[sid,inputs.input_hash,{single_rows:[],annual_rows:[{year:2024,last_year_dividend:99}],market:[]},'data-details-v1',inputs.input_revisions]);
 const model=await rpc(db,'data_page_models_v2',[[{security_id:sid,period:'2024-12-31'}]]);
 assert.equal(model.models[0].valid.amount,false);assert.equal(model.models[0].valid.payout,false);
 assert.equal(model.models[0].valid.financial,true);assert.equal(model.models[0].valid.market,true);
});

test('quarter sort uses the saved Python result and keeps Q1 originals editable',async t=>{
 const db=await setup(t);
 for(const [period,value] of [['2025-03-31',100],['2025-06-30',200]])await db.query(`insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type) values($1,$2,'revenue',$3,'CNY','year_to_date')`,[sid,period,value]);
 const inputs=await rpc(db,'data_detail_inputs_v2',[sid]);
 const payload={annual_rows:[],market:[],single_rows:[{period:'2025-03-31',cells:{revenue:{value:100}}},{period:'2025-06-30',cells:{revenue:{value:-5}}}]};
 await rpc(db,'data_store_result_v2',[sid,inputs.input_hash,payload,'data-details-v2',inputs.input_revisions]);
 const filter={view:'quarter',year_from:'2025',year_to:'2025',sort_by:'revenue',sort_dir:'asc'};
 const page=await rpc(db,'data_read_page',['financial',filter,0]);
 assert.deepEqual(page.items.map(i=>i.report_period),['2025-06-30','2025-03-31']);
 assert(page.items[1].raw_ids.revenue);
 const nav=await rpc(db,'data_navigation',['financial',filter]);assert.equal(nav.items[0].kind,'calculation');
 assert.equal(nav.items[6].kind,'financial');assert.equal(nav.items[6].id,page.items[1].raw_ids.revenue);
});

test('nonfinancial navigation covers the full filtered set and old annual evidence remains queryable',async t=>{
 const db=await setup(t);
 for(let i=0;i<61;i++){const document=await doc(db,'2001-12-31');await db.query(`insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type,version,is_current,source_document_id) values($1,'2001-12-31','revenue',100,'CNY','annual',$2,false,$3)`,[sid,i+1,document]);}
 const nav=await rpc(db,'data_navigation',['sources',{view:'records',category:'financial'}]);
 assert.equal(nav.items.length,61);assert(nav.items.every(e=>e.kind==='source'));
 assert.equal(new Set(nav.items.map(e=>e.id)).size,61);
 await db.query(`insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type) values($1,'2001-12-31','net_profit',100,'CNY','annual')`,[sid]);
 const annual=await rpc(db,'data_annual_page',[{view:'years',year_from:'2001',year_to:'2001'},0]);
 assert.equal(annual.total,1);assert.equal(annual.items[0].fiscal_year,2001);
 await assert.rejects(db.exec(`set role anon;select data_navigation('sources','{}');`),/permission denied/);
});

test('aggregated annual detail resolves its identity once rather than repeating the whole annual catalogue',async t=>{
 const db=await setup(t),document=await doc(db);
 await event(db,document);
 await db.exec(`alter function public.data_annual_page(jsonb,integer) rename to data_annual_page_original;
 create sequence annual_identity_reads;
 create function public.data_annual_page(p_filters jsonb default '{}',p_page integer default 0) returns jsonb language plpgsql as $$
 begin perform nextval('public.annual_identity_reads');return public.data_annual_page_original(p_filters,p_page);end $$;`);
 const detail=await rpc(db,'data_read_detail',['annual',null,sid,'2024-12-31',null]);
 assert.equal(detail.item.security_id,sid);assert.equal(detail.item.fiscal_year,2024);
 assert.equal(detail.dividends.length,1);assert.equal(detail.sources.length,1);
 assert.equal((await db.query('select last_value::int n from annual_identity_reads')).rows[0].n,1);
});


test('valuation-only changes fence market generations and leave annual revisions intact',async t=>{
 const db=await setup(t);
 const inputs=await rpc(db,'data_detail_inputs_v2',[sid]);
 const payload={single_rows:[],annual_rows:[],market:[{trade_date:'2026-12-11',source:'eastmoney',close:20,valuation:{pb:{value:2}}}],market_calculation_version:'market-valuation-v1'};
 assert.equal(await rpc(db,'data_store_result_v2',[sid,inputs.input_hash,payload,'data-details-v2',inputs.input_revisions]),true);
 assert.equal((await rpc(db,'data_market_records_v2',[])).items[0].current,true);
 await db.query("insert into valuation_daily(security_id,trade_date,valuation_type,value,source,methodology) values($1,'2026-12-11','pb',2,'eastmoney','PB_MRQ')",[sid]);
 const after=await rpc(db,'data_detail_inputs_v2',[sid]);
 assert.equal(after.valuations.length,1);
 assert.equal(after.input_revisions.amount,inputs.input_revisions.amount);
 assert.equal(after.input_revisions.payout,inputs.input_revisions.payout);
 assert.notEqual(after.input_revisions.market,inputs.input_revisions.market);
 assert.notEqual(after.input_hash,inputs.input_hash);
 assert.equal(await rpc(db,'data_store_result_v2',[sid,inputs.input_hash,payload,'data-details-v2',inputs.input_revisions]),false);
 assert.equal((await rpc(db,'data_market_records_v2',[])).items[0].current,false);
 assert.equal(await rpc(db,'data_store_result_v2',[sid,after.input_hash,payload,'data-details-v2',after.input_revisions]),true);
 const hash=await rpc(db,'data_hashes',[sid]);await db.exec('update valuation_daily set value=3');
 assert.notEqual((await rpc(db,'data_hashes',[sid])).market,hash.market);
 // The component marker is required even when a legacy writer copied the current revisions.
 const latest=await rpc(db,'data_detail_inputs_v2',[sid]);delete payload.market_calculation_version;
 assert.equal(await rpc(db,'data_store_result_v2',[sid,latest.input_hash,payload,'data-details-v2',latest.input_revisions]),true);
 assert.equal((await rpc(db,'data_market_records_v2',[])).items[0].current,false);
 await db.exec('set role anon');await assert.rejects(rpc(db,'data_detail_inputs_v2',[sid]),/permission denied/);
});

test('official annual expenditure confirmation is period aware and records the evidence revision',async t=>{
 const db=await setup(t),source=await doc(db,'2025-12-31','annual_report');
 const normalized=[{metric_code:'capital_expenditure',unit:'CNY',period_type:'annual',
   report_period:'2025-12-31',value:'18488466859.29',revision_basis:'original_report'}];
 await db.query('update source_documents set normalized_facts=$1 where source_document_id=$2',[JSON.stringify(normalized),source]);
 const observed=await rpc(db,'review_observe',['financial',sid,{
   fact:{metric_code:'capital_expenditure',unit:'CNY',period_type:'annual',report_period:'2025-12-31',value:'18488466859.29'},
   source_document_id:source,observation_hash:'sample-annual-expenditure'
 },'source']);
 const request={request_id:'28ac33e9-54e5-42e7-b0b8-75b01c1efbdd',id:observed.id,version:1,mode:'edit',value:'18488466859.29',evidence_id:source};
 await assert.rejects(rpc(db,'financial_save',[{...request,value:'18488466859.30'},'reviewer']),/financial_evidence_value_mismatch/);
 const saved=await rpc(db,'financial_save',[request,'reviewer']);
 const row=(await db.query('select verification_status,review_data from financial_facts where financial_fact_id=$1',[saved.item.id])).rows[0];
 assert.equal(row.verification_status,'verified');
 assert.equal(row.review_data.revision_basis,'original_report');
 assert.equal((await rpc(db,'financial_save',[request,'reviewer'])).replayed,true);
});

test('a restated annual comparison requires an exact normalized reference and comparability basis',async t=>{
 const db=await setup(t),source=await doc(db,'2025-12-31','annual_report');
 const compare={metric_code:'deducted_net_profit',unit:'CNY',period_type:'annual',report_period:'2024-12-31',
   value:'12345.67',revision_basis:'restated_comparative'};
 await db.query('update source_documents set normalized_facts=$1 where source_document_id=$2',[JSON.stringify([compare]),source]);
 const observed=await rpc(db,'review_observe',['financial',sid,{
   fact:{metric_code:'deducted_net_profit',unit:'CNY',period_type:'annual',report_period:'2024-12-31',value:'12345.67'},
   source_document_id:source,observation_hash:'sample-restated'
 },'source']);
 const request={request_id:'17292aab-096f-47ae-974e-9523cede67fa',id:observed.id,version:1,mode:'edit',value:'12345.67',evidence_id:source};
 await assert.rejects(rpc(db,'financial_save',[request,'reviewer']),/financial_evidence_value_mismatch/);
 await db.query('update source_documents set normalized_facts=$1 where source_document_id=$2',
   [JSON.stringify([{...compare,comparability_key:'same-statements'}]),source]);
 const saved=await rpc(db,'financial_save',[request,'reviewer']);
 const stored=(await db.query('select verification_status,review_data from financial_facts where financial_fact_id=$1',[saved.item.id])).rows[0];
 assert.equal(stored.verification_status,'verified');
 assert.equal(stored.review_data.comparability_key,'same-statements');
});

test('worker RPC budgets retain function permissions and search paths without changing role timeouts',async t=>{
 const migration='20261228030719_data_worker_rpc_budget.sql';
 const db=await setup(t,migration);
 const read=async()=> (await db.query("select oid,proname,proacl::text,proconfig from pg_proc where pronamespace='public'::regnamespace and proname in ('data_input_hash','data_detail_inputs_v2','data_store_result_v2') order by proname")).rows;
 const before=await read();const timeout=(await db.query('show statement_timeout')).rows;
 await db.exec(readFileSync('supabase/migrations/'+migration,'utf8'));
 const after=await read();assert.equal(after.length,3);
 for(let i=0;i<after.length;i++){
  assert.equal(after[i].oid,before[i].oid);assert.equal(after[i].proacl,before[i].proacl);
  assert(after[i].proconfig.includes('statement_timeout=15s'));
  for(const setting of before[i].proconfig)assert(after[i].proconfig.includes(setting));
 }
 assert.deepEqual((await db.query('show statement_timeout')).rows,timeout);
 const inputs=await rpc(db,'data_detail_inputs_v2',[sid]);assert(inputs.input_hash);assert(inputs.input_revisions);
 await db.exec(readFileSync('supabase/migrations/'+migration,'utf8'));assert.deepEqual(await read(),after);
});

test('historical worker RPCs keep a bounded window while normal SQL retains its session setting',async t=>{
 const db=await setup(t);
 const config=(await db.query("select proname,proconfig from pg_proc where proname in ('data_input_hash','data_detail_inputs_v2','data_store_result_v2')")).rows;
 assert.equal(config.length,3);for(const row of config)assert(row.proconfig.includes('statement_timeout=30s'));
 const before=(await db.query('show statement_timeout')).rows;
 assert(await rpc(db,'data_input_hash',[sid]));
 assert.deepEqual((await db.query('show statement_timeout')).rows,before);
});

test('backend role budget leaves frontend roles and function ACLs unchanged',async t=>{
 const name='20261228033210_service_rpc_budget.sql';const db=await setup(t,name);
 const roles=()=>db.query("select rolname,rolconfig from pg_roles where rolname in ('anon','authenticated') order by rolname");
 const before=(await roles()).rows;
 const acl=(await db.query("select oid,proacl::text from pg_proc where pronamespace='public'::regnamespace order by oid")).rows;
 await db.exec(readFileSync('supabase/migrations/'+name,'utf8'));
 assert((await db.query("select rolconfig from pg_roles where rolname='service_role'")).rows[0].rolconfig.includes('statement_timeout=45s'));
 assert.deepEqual((await roles()).rows,before);
 assert.deepEqual((await db.query("select oid,proacl::text from pg_proc where pronamespace='public'::regnamespace order by oid")).rows,acl);
 await db.exec(readFileSync('supabase/migrations/'+name,'utf8'));
});
