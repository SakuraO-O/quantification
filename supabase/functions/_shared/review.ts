// Presentation invalidation only. Python remains the owner of financial arithmetic.
export function safeJob(job: Record<string, unknown> | null) {
  if (!job) return null;
  const {lease_token: _lease, ...safe} = job;
  return safe;
}

export function safeSummary(summary: Record<string, unknown>) {
  return {...summary, latest_job: safeJob(summary.latest_job as Record<string, unknown> | null)};
}

export function applyReviewInvalidations(assets: Array<Record<string, unknown>>, summary: Record<string, unknown>) {
  const invalidations = (summary.invalidations || []) as Array<Record<string, unknown>>;
  return assets.map(original => {
    const changed = invalidations.filter(x => (x.security_id && x.security_id === original.security_id) || (x.symbol && x.symbol === original.symbol));
    if (!changed.length) return original;
    const keys = new Set(changed.map(x => String(x.object_key)));
    const visit = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(visit);
      if (!node || typeof node !== 'object') return node;
      const result: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(node)) result[key] = visit(value);
      const fieldDependencies = result.review_field_dependencies as Record<string, string[]> | undefined;
      if (fieldDependencies) {
        for (const [field, dependencies] of Object.entries(fieldDependencies)) {
          if (Array.isArray(dependencies) && dependencies.some(key => keys.has(key))) {
            result[field] = null;
            if (field === 'payout_ratio') result.payout_issue = '年报利润或全年分红依据已变化，等待重算';
          }
        }
      } else if (Array.isArray(result.review_dependencies) && result.review_dependencies.some(k => keys.has(String(k)))) {
        for (const key of (result.review_values || []) as string[]) result[key] = null;
        result.status = '更新待确认';
        result.reason = '原依据已变化，等待核实和更新看板';
      }
      return result;
    };
    const fiscalYears = new Set(changed.filter(x => ['annual','dividend'].includes(String(x.kind))).map(x => String(x.fiscal_year)));
    const annualKeys = [...fiscalYears].map(year => `annual:${original.security_id}:${year}`).filter(key => !keys.has(key));
    for (const key of annualKeys) keys.add(key);
    const asset: Record<string, unknown> = {...original, review_issue: '原依据已变化，等待更新看板'};
    if (original.annual) asset.annual = visit(original.annual);
    for (const key of annualKeys) keys.delete(key);
    asset.quarterly = visit(original.quarterly);
    // Older snapshots have no dependency contract. Do not present them as confirmed.
    if (!(original.quarterly as Record<string, unknown>)?.review_contract) asset.quarterly = null;
    // Derived list conclusions depend on financial/dividend inputs and are not
    // independently recalculated by Edge. Hide until the next Python snapshot.
    const fieldDependencies = original.review_field_dependencies as Record<string, string[]> | undefined;
    const derivedFields = ['dividend_yield','last_year_dividend','implemented_dividend_per_share','approved_dividend_per_share','total_return_3y'];
    for (const field of derivedFields) {
      const affected = !fieldDependencies || (fieldDependencies[field] || []).some(key => keys.has(key));
      if (!affected) continue;
      asset[field] = null;
      if (field === 'dividend_yield') {
        asset.dividend_yield_status = '更新待确认';asset.dividend_yield_issue = asset.review_issue;
      }
      if (field === 'total_return_3y') asset.total_return_3y_status = '更新待确认';
    }
    for (const field of ['fundamental_assessment','fundamental_status','dividend_safety_status']) asset[field] = null;
    const quarterly = asset.quarterly as Record<string, unknown> | null;
    if (quarterly?.dividend_year_complete) {
      const complete = {...quarterly.dividend_year_complete as Record<string, unknown>};
      for (const change of changed) if (['annual','dividend'].includes(String(change.kind))) complete[String(change.fiscal_year)] = false;
      quarterly.dividend_year_complete = complete;
    }
    return asset;
  });
}
