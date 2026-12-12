import unittest
from copy import deepcopy
from codex.trend_observer.annual_maintenance import annual_maintenance, COVERAGE
from codex.trend_observer.quarterly import _dividend_year


def plan(key, stage, amount, total=100, version=1):
    return dict(dividend_event_id=key, plan_key=key, version=version, is_current=True,
                report_period='2025-12-31', fiscal_year=2025, event_stage=stage,
                cash_dividend_per_share=amount, cash_dividend_total=total,
                verification_status='candidate', bonus_shares_per_share=0, transfer_shares_per_share=0,
                ex_date='2026-06-01' if stage == 'implemented' else None,
                approval_date='2026-05-01' if stage == 'approved' else None,
                approval_basis='shareholder_resolution', share_basis_date='2026-05-31')


class AnnualMaintenanceTest(unittest.TestCase):
    def setUp(self):
        self.profit = dict(financial_fact_id='profit', version=2, value=1000, verification_status='candidate')
        self.document = dict(source_document_id='scope', report_period='2025-12-31', document_type='annual_report',
                             document_url='https://example.com/report.pdf', content_hash='a'*64,
                             evidence_scope=dict(full_year=True, **dict.fromkeys(COVERAGE, True)))

    def calculate(self, events, documents=None, profit=None):
        return annual_maintenance(2025, events, [self.document] if documents is None else documents,
                                  self.profit if profit is None else profit)

    def test_candidate_proposal_is_visible_only_to_maintenance(self):
        events = [plan('interim','implemented',.5), plan('final','proposal',1)]
        result = self.calculate(events)
        self.assertEqual(result['last_year_dividend'],1.5)
        self.assertEqual(result['implemented_dividend_per_share'],.5)
        self.assertEqual(result['cash_dividend_total'],200)
        self.assertIsNone(result['payout_ratio'])
        self.assertIsNone(_dividend_year(2025,events,None,None)['per_share'])

    def test_ratio_does_not_require_manual_review_or_verified_inputs(self):
        result = self.calculate([plan('final','approved',1)])
        self.assertEqual(result['payout_ratio'],10)
        self.assertEqual(result['manual_review_status'],'pending')
        self.assertTrue(result['quality']['profit'])
        self.assertEqual(result['profit_id'],'profit')
        self.assertEqual(result['scope_evidence_ids'],['scope'])

    def test_annual_report_or_approval_alone_does_not_prove_coverage(self):
        document=deepcopy(self.document);document['evidence_scope']={'full_year':True}
        result=self.calculate([plan('interim','approved',.5)],[document])
        self.assertEqual(result['scope_status'],'unknown')
        self.assertIsNone(result['payout_ratio'])
        self.assertEqual(result['last_year_dividend'],.5)

    def test_missing_total_and_nonpositive_profit_keep_independent_values(self):
        result=self.calculate([plan('final','approved',1,None)])
        self.assertEqual(result['last_year_dividend'],1)
        self.assertIsNone(result['cash_dividend_total']);self.assertIsNone(result['payout_ratio'])
        for value in (0,-10):
            result=self.calculate([plan('final','approved',1)],profit={**self.profit,'value':value})
            self.assertEqual(result['profit_value'],value);self.assertIsNone(result['payout_ratio'])

    def test_no_plan_zero_requires_explicit_complete_evidence(self):
        self.assertIsNone(self.calculate([])['last_year_dividend'])
        document=deepcopy(self.document);document['evidence_scope']['cash_dividend_conclusion']='zero'
        result=self.calculate([],[document])
        self.assertEqual(result['last_year_dividend'],0);self.assertEqual(result['payout_ratio'],0)
        result=self.calculate([plan('final','approved',1)],[document])
        self.assertEqual(result['scope_status'],'unknown');self.assertIsNone(result['payout_ratio'])

    def test_plan_versions_cancellation_and_share_basis(self):
        old=plan('final','proposal',99);old['is_current']=False
        canceled=plan('canceled','cancelled',9)
        result=self.calculate([old,plan('final','implemented',1,version=2),canceled])
        self.assertEqual(result['last_year_dividend'],1)
        self.assertEqual(len(result['plans']),1)
        action=plan('action','implemented',0,0);action.update(ex_date='2026-07-01',bonus_shares_per_share=1)
        result=self.calculate([plan('final','implemented',1),action])
        self.assertEqual(result['last_year_dividend'],.5)
        self.assertEqual(result['cash_dividend_total'],100)
        action['bonus_shares_per_share']=None
        result=self.calculate([plan('final','implemented',1),action])
        self.assertIsNone(result['last_year_dividend']);self.assertEqual(result['cash_dividend_total'],100)
