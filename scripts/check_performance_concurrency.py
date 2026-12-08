"""Native PostgreSQL concurrency check. Requires an isolated local CI database."""
import json
import os
from pathlib import Path
import select
import subprocess
import time
from urllib.parse import urlparse

DSN = os.environ.get('PERFORMANCE_TEST_DSN', '')
parsed = urlparse(DSN)
if parsed.hostname not in ('127.0.0.1', 'localhost') or parsed.path != '/observer_performance_test':
    raise SystemExit('An isolated localhost observer_performance_test database is required')
BASE = ['psql', DSN, '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1']

def sql(statement):
    result=subprocess.run(BASE,input=statement,text=True,capture_output=True,timeout=30)
    if result.returncode:raise RuntimeError('Isolated SQL failed: '+result.stderr)
    return result.stdout.strip()

def literal(value):
    text = json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else str(value)
    return "'" + text.replace("'", "''") + "'"

sql('create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);')
for file in sorted(Path('supabase/migrations').glob('*.sql')):
    sql(file.read_text())
sid = '11111111-1111-1111-1111-111111111111'
sql(f"insert into securities(security_id,symbol,market,name,asset_type,currency) values('{sid}','sh600900','CN','fixture','股票','CNY');insert into financial_facts(security_id,report_period,metric_code,value,unit,period_type) values('{sid}','2025-12-31','net_profit',100,'CNY','annual');")
inputs = json.loads(sql(f"select data_detail_inputs_v2('{sid}');"))
worker = subprocess.Popen(BASE, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
writer = None
try:
    worker.stdin.write(f"begin;select 1 from securities where security_id='{sid}' for update;select 1 from data_object_revisions where security_id='{sid}' for update;\n\\echo LOCKED\n")
    worker.stdin.flush()
    deadline = time.monotonic() + 10
    output=''
    while True:
        if time.monotonic() > deadline:
            raise AssertionError('worker did not acquire locks')
        if select.select([worker.stdout], [], [], 0.5)[0]:
            chunk=os.read(worker.stdout.fileno(),4096).decode()
            if not chunk:raise AssertionError('worker closed before acquiring locks')
            output+=chunk
            if 'LOCKED' in output:break
    writer = subprocess.Popen(BASE, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    writer.stdin.write("set application_name='performance-input-writer';set lock_timeout='10s';set statement_timeout='12s';update financial_facts set value=110;\n")
    writer.stdin.flush()
    deadline=time.monotonic()+5
    while sql("select count(*) from pg_stat_activity where application_name='performance-input-writer' and wait_event_type='Lock'") != '1':
        if time.monotonic()>deadline:raise AssertionError('concurrent input writer never reached the worker lock')
        time.sleep(0.05)
    payload = {'single_rows': [], 'annual_rows': [], 'market': []}
    worker.stdin.write(f"select data_store_result_v2('{sid}',{literal(inputs['input_hash'])},{literal(payload)},'test',{literal(inputs['input_revisions'])});commit;\n\\q\n")
    worker.stdin.flush()
    out, error = worker.communicate(timeout=10)
    if worker.returncode or 't' not in out.splitlines():
        raise AssertionError('worker save failed: ' + error)
    writer.stdin.write('\\q\n');writer.stdin.flush()
    _, error = writer.communicate(timeout=10)
    if writer.returncode:
        raise AssertionError('concurrent writer failed: ' + error)
    valid = sql(f"select data_page_models_v2('[{{\"security_id\":\"{sid}\",\"period\":\"2025-12-31\"}}]')->'models'->0->'valid'->>'financial';")
    if valid != 'false':
        raise AssertionError('the old worker result appeared current after a concurrent input commit')
    print('Native concurrent writer/worker CAS and revision invalidation: passed')
finally:
    for process in (worker, writer):
        if process and process.poll() is None:
            process.kill();process.wait()
