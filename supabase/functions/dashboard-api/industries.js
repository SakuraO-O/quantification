// Project-maintained comparison classification. This is not an external taxonomy.
export const comparisonIndustries={
 sh600900:['hydropower','水电'],sh600795:['thermal-power','火电'],
 sz000429:['toll-road','高速公路'],sz000333:['home-appliances','白色家电'],sz000651:['home-appliances','白色家电'],sh600690:['home-appliances','白色家电'],
 sh600036:['bank','银行'],sh601318:['insurance','保险'],
 sh601088:['coal','煤炭'],sh601225:['coal','煤炭'],
 sh600938:['oil-gas','油气'],sh601919:['container-shipping','集装箱航运'],
 sz000807:['aluminium','电解铝'],sz000933:['aluminium','电解铝'],sh600941:['telecom','电信运营']
};
export function classification(symbol){const v=comparisonIndustries[symbol];return v?{code:v[0],name:v[1],source:'项目人工分类',version:'2026-12-28'}:null;}
