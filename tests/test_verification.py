import json
from copy import deepcopy
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import threading
import unittest
from unittest.mock import Mock

from codex.trend_observer.verification import (
    compare_reference, parse_wind_receipt, parse_wind_dividend, WindReference, run_verification_worker,
    run_publish_request, WorkerHeartbeat,
)
from codex.trend_observer.review_dependencies import bind_dependencies
from codex.trend_observer.quarterly import build_quarterly


def candidate():
    return dict(kind='financial',symbol='sh600000',report_period='2024-12-31',metric_code='net_profit',
                unit='CNY',period_type='annual',value='4218000000.123456',metadata_complete=True,
                source='eastmoney',fact_hash='fact-v1',content_hash='source-v1',review_data={'revision_basis':'latest_available'})


def reference():
    return dict(wind_code='600000.SH',report_period='2024-12-31',unit='CNY',currency='CNY',
                period_type='annual',revision_basis='latest_available',value='4218000000.123456',source='Wind')


def receipt(value='42.18'):
    return {'content':[{'text':json.dumps({'data':{'data':[{'columns':[{'name':'Wind代码'},
        {'name':'2024年度归母净利润','unit':'亿元','currency':'CNY','revision_basis':'最新调整后'}],
        'rows':[['600000.SH',value]]}]}})}]}


def dividend_candidate():
    return dict(candidate(),kind='dividend',metric_code='cash_dividend_per_share',value='1.2',
        unit='CNY/share',period_type='event',fiscal_year=2024,
        fields={'plan_key':'2024-final','event_stage':'implemented','ex_date':'2025-06-01','approval_basis':None,
                'cash_dividend_total':'100','bonus_shares_per_share':'0','transfer_shares_per_share':'0'})


def dividend_receipt(*, field='分红现金总额', value='100', unit='元', currency='CNY'):
    columns=[{'name':'Wind代码'}, {'name':'分红报告期'}, {'name':'分红所属报告年度'},
        {'name':'分红方案进度'}, {'name':'分红除权除息日'},
        {'name':'分红税前每股派息','unit':'元/股','currency':'CNY'},
        {'name':'分红现金总额','unit':'元','currency':'CNY'},
        {'name':'分红送股比例','unit':'股/股'}, {'name':'分红转增比例','unit':'股/股'},
        {'name':'修订口径'}, {'name':'分红批准依据'}, {'name':'分红方案标识'}]
    row=['600000.SH','2024-12-31',2024,'已实施','2025-06-01','1.2','100','0','0',
         'latest_available',None,'2024-final']
    index=next(i for i,column in enumerate(columns) if column['name']==field)
    columns[index].update(unit=unit,currency=currency);row[index]=value
    return {'content':[{'text':json.dumps({'data':{'data':[{'columns':columns,'rows':[row]}]}})}]}


class VerificationTest(unittest.TestCase):
    def test_equal_decimal_sources_verify_without_rounding_candidate(self):
        item=candidate(); result=compare_reference(item,reference())
        self.assertEqual(result['status'],'auto');self.assertEqual(item['value'],'4218000000.123456')
        self.assertEqual(result['reference']['difference'],'0.000000')

    def test_missing_identity_metadata_and_nonfinite_values_do_not_verify(self):
        for key in ('wind_code','report_period','unit','currency','period_type','revision_basis'):
            ref=reference();ref.pop(key)
            self.assertEqual(compare_reference(candidate(),ref)['status'],'basis',key)
        for value in (None,'NaN','Infinity','-Infinity'):
            self.assertEqual(compare_reference(candidate(),dict(reference(),value=value))['status'],'failed')
        self.assertEqual(compare_reference(dict(candidate(),source='Wind'),reference())['status'],'basis')

    def test_candidate_revision_basis_must_be_explicit_and_match_the_reference(self):
        for kind in ('financial','dividend'):
            item=dividend_candidate() if kind=='dividend' else candidate()
            ref=parse_wind_dividend(dividend_receipt(),item) if kind=='dividend' else reference()
            for basis in (None,'','unknown','latest','original_report'):
                with self.subTest(kind=kind,basis=basis):
                    item['review_data']={} if basis is None else {'revision_basis':basis}
                    self.assertEqual(compare_reference(item,ref)['status'],'basis')
            for basis in ('original_report','latest_available'):
                item['review_data']={'revision_basis':basis};ref['revision_basis']=basis
                self.assertEqual(compare_reference(item,ref)['status'],'auto')

    def test_rounding_requires_receipt_precision_not_percent_tolerance(self):
        ref=dict(reference(),value='4218000000',tolerance='500000',precision_evidence={'unit':'亿元','display_value':'42.18'})
        self.assertEqual(compare_reference(candidate(),ref)['status'],'auto')
        ref.pop('precision_evidence');self.assertEqual(compare_reference(candidate(),ref)['status'],'diff')
        ref.update(value='0');result=compare_reference(candidate(),ref)
        self.assertIsNone(result['reference']['difference_ratio'])

    def test_receipt_metadata_is_not_invented_from_request(self):
        raw=receipt();ref=parse_wind_receipt(raw,candidate())
        self.assertEqual(Decimal(ref['value']),Decimal('4218000000'))
        self.assertEqual(Decimal(ref['tolerance']),Decimal('500000'))
        body=json.loads(raw['content'][0]['text']);column=body['data']['data'][0]['columns'][1]
        column.pop('currency');column.pop('revision_basis');raw['content'][0]['text']=json.dumps(body)
        ref=parse_wind_receipt(raw,candidate())
        self.assertIsNone(ref['currency']);self.assertIsNone(ref['revision_basis'])
        body['data']['data'][0]['rows']*=2;raw['content'][0]['text']=json.dumps(body)
        with self.assertRaisesRegex(ValueError,'多条'):parse_wind_receipt(raw,candidate())

    def test_cached_period_is_shared_but_retry_fetches_new_evidence(self):
        with TemporaryDirectory() as temp:
            runner=Mock(return_value=SimpleNamespace(returncode=0,stdout=json.dumps(receipt())))
            provider=WindReference(Path(temp)/'bin/cli.js',Path(temp)/'cache',runner=runner)
            first=provider(candidate());provider(dict(candidate(),fact_hash='another-fact'))
            self.assertEqual(runner.call_count,1);self.assertEqual(len(first['receipt_sha256']),64)
            provider(dict(candidate(),attempt_seq=2));self.assertEqual(runner.call_count,2)

    def test_worker_passes_attempt_and_stops_on_source_failure(self):
        store=Mock();item=candidate();job=dict(job_id='j',attempt_seq=3,lease_token='lease',item=item)
        store.rpc.side_effect=[None,None,job,None]
        provider=Mock(side_effect=RuntimeError('授权失效'));provider.pause_on_failure=False
        self.assertEqual(run_verification_worker(store,provider,limit=10),1)
        result=store.rpc.call_args_list[-1].args
        self.assertEqual(result[0],'review_complete');self.assertEqual(result[1]['p_attempt'],3)
        self.assertEqual(result[1]['p_result']['status'],'failed');provider.assert_called_once()

    def test_heartbeat_continues_while_the_main_thread_is_busy_and_reports_exit(self):
        store=Mock();reported=threading.Event()
        store.rpc.side_effect=lambda *_: reported.set()
        with WorkerHeartbeat(store,interval=0.01) as heartbeat:
            reported.clear()
            self.assertTrue(reported.wait(1), 'background heartbeat must not wait for a Wind query')
        self.assertEqual(store.rpc.call_args.args,('review_heartbeat',{'p_state':'offline'}))
        self.assertFalse(heartbeat.thread.is_alive())

    def test_heartbeat_reports_failure_and_stops_on_exception(self):
        store=Mock()
        with self.assertRaisesRegex(RuntimeError,'query failed'):
            with WorkerHeartbeat(store,interval=60):
                raise RuntimeError('query failed')
        self.assertEqual(store.rpc.call_args.args,('review_heartbeat',{'p_state':'failed'}))

    def test_publish_failure_is_not_reported_as_success(self):
        store=Mock();store.rpc.return_value={'attempt_seq':2,'lease_token':'lease'}
        publisher=Mock();publisher.publish.side_effect=RuntimeError('输入版本已变化')
        with self.assertRaises(RuntimeError):run_publish_request(store,'job',2,publisher)
        self.assertEqual(store.rpc.call_args.args[1]['p_result']['status'],'failed')

    def test_dependencies_include_previous_cumulative_period_and_yoy(self):
        docs=[{'source_document_id':'doc','document_type':'annual_report','report_period':'2024-12-31'}]
        facts=[dict(report_period=p,metric_code='net_profit',value=v,period_type=b,
                    source_document_id='doc',is_current=True,verification_status='verified')
               for p,v,b in [('2024-09-30','100','year_to_date'),('2024-12-31','150','annual')]]
        payload=bind_dependencies(build_quarterly(facts,[],docs,[]),'sid',[])
        column=payload['metrics']['net_profit']['years'][-1]
        self.assertEqual(column['quarters'][3]['value'],50)
        self.assertIn('financial:sid:2024-09-30:net_profit',column['quarters'][3]['review_dependencies'])
        self.assertIn('financial:sid:2023-12-31:net_profit',column['comparison']['review_dependencies'])

    def test_dividend_identity_and_annual_scope_cannot_be_guessed(self):
        item=dividend_candidate();ref=parse_wind_dividend(dividend_receipt(),item)
        self.assertEqual(compare_reference(item,ref)['status'],'auto')
        for key in ('plan_key','ex_date','fiscal_year'):
            broken=deepcopy(ref);broken.pop(key);self.assertEqual(compare_reference(item,broken)['status'],'basis')

    def test_dividend_total_equal_raw_numbers_with_different_units_do_not_verify(self):
        item=dividend_candidate();ref=parse_wind_dividend(dividend_receipt(unit='万元'),item)
        self.assertEqual(ref['cash_dividend_total'],'1000000')
        self.assertEqual(compare_reference(item,ref)['status'],'diff')
        item['fields']['cash_dividend_total']='1000000'
        self.assertEqual(compare_reference(item,ref)['status'],'auto')

    def test_dividend_total_scales_preserve_decimal_precision_and_receipt_evidence(self):
        item=dividend_candidate()
        item['fields']['cash_dividend_total']='123456789.01234567'
        for unit,value in [('元','123456789.01234567'),('万元','12345.678901234567'),
                           ('百万元','123.45678901234567'),('亿元','1.2345678901234567')]:
            with self.subTest(unit=unit):
                ref=parse_wind_dividend(dividend_receipt(value=value,unit=unit),item)
                result=compare_reference(item,ref)
                self.assertEqual(result['status'],'auto')
                evidence=json.loads(json.dumps(result['reference']))['field_metadata']['cash_dividend_total']
                self.assertEqual((evidence['raw_value'],evidence['raw_unit'],evidence['raw_currency']),
                                 (value,unit,'CNY'))
                self.assertEqual(Decimal(evidence['value']),Decimal(item['fields']['cash_dividend_total']))
                self.assertEqual(evidence['unit'],'CNY')
        # A large total with 14 decimal places exceeds Decimal's default precision.
        value='123456789012345.12345678901234'
        item['fields']['cash_dividend_total']=value
        ref=parse_wind_dividend(dividend_receipt(value=value),item)
        self.assertEqual(ref['cash_dividend_total'],value)
        self.assertEqual(compare_reference(item,ref)['status'],'auto')

    def test_dividend_total_requires_its_own_unit_and_currency_even_for_zero(self):
        item=dividend_candidate()
        for value in ('100','0'):
            item['fields']['cash_dividend_total']=value
            for unit,currency in [(None,'CNY'),('未知','CNY'),('元',None),('元','USD'),('%','CNY')]:
                with self.subTest(value=value,unit=unit,currency=currency):
                    ref=parse_wind_dividend(dividend_receipt(value=value,unit=unit,currency=currency),item)
                    result=compare_reference(item,ref)
                    self.assertEqual(result['status'],'basis')
                    self.assertIn('现金总额',result['reason'])
                    self.assertIsNotNone(ref['field_metadata']['cash_dividend_total']['error'])

    def test_dividend_per_share_and_both_share_ratios_use_explicit_scales(self):
        for field,target,value,unit in [
                ('分红税前每股派息','value','12','元/10股'),
                ('分红送股比例','bonus_shares_per_share','2','股/10股'),
                ('分红转增比例','transfer_shares_per_share','20','%')]:
            with self.subTest(field=field):
                item=dividend_candidate()
                if target!='value':item['fields'][target]='0.2'
                raw=dividend_receipt(field=field,value=value,unit=unit)
                ref=parse_wind_dividend(raw,item)
                self.assertEqual(compare_reference(item,ref)['status'],'auto')
                # Identical raw numbers in the wrong scale are a real difference.
                if target!='value':
                    item['fields'][target]=value
                    self.assertEqual(compare_reference(item,ref)['status'],'diff')
                else:
                    item['value']=value
                    self.assertEqual(compare_reference(item,ref)['status'],'diff')

    def test_dividend_missing_or_ambiguous_units_never_inherit_another_column(self):
        for field in ('分红税前每股派息','分红送股比例','分红转增比例'):
            for unit in (None,'每10股','倍'):
                with self.subTest(field=field,unit=unit):
                    item=dividend_candidate()
                    ref=parse_wind_dividend(dividend_receipt(field=field,value='0',unit=unit),item)
                    self.assertEqual(compare_reference(item,ref)['status'],'basis')

    def test_dividend_invalid_total_is_not_a_zero_or_a_match(self):
        item=dividend_candidate()
        for value in (None,'NaN','Infinity','-Infinity'):
            with self.subTest(value=value):
                ref=parse_wind_dividend(dividend_receipt(value=value),item)
                self.assertEqual(compare_reference(item,ref)['status'],'failed')
        ref=parse_wind_dividend(dividend_receipt(value='-100'),item)
        self.assertEqual(compare_reference(item,ref)['status'],'basis')
        ref=parse_wind_dividend(dividend_receipt(value='0'),item)
        item['fields']['cash_dividend_total']='0'
        self.assertEqual(compare_reference(item,ref)['status'],'auto')

    def test_dividend_old_or_inconsistent_normalization_evidence_requires_refetch(self):
        item=dividend_candidate();ref=parse_wind_dividend(dividend_receipt(),item)
        for field in ref['field_metadata']:
            with self.subTest(field=field):
                broken=deepcopy(ref);broken['field_metadata'].pop(field)
                self.assertEqual(compare_reference(item,broken)['status'],'basis')
        broken=deepcopy(ref);broken.pop('field_metadata')
        self.assertEqual(compare_reference(item,broken)['status'],'basis')
        broken=deepcopy(ref);broken['field_metadata']['cash_dividend_total']['raw_unit']='万元'
        self.assertEqual(compare_reference(item,broken)['status'],'basis')
        broken=deepcopy(ref);broken['cash_dividend_total']='1000000'
        self.assertEqual(compare_reference(item,broken)['status'],'basis')


if __name__=='__main__':unittest.main()
