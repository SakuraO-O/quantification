# 趋势观察台

指数和股票趋势观察工具。行情、估值、配置和派生信号写入 Supabase，由受控 Edge API 提供给看板。

本项目只用于趋势观察，不构成投资建议。

## 安装依赖

```bash
python -m pip install -r codex/requirements.txt
```

## V2：Supabase 数据管道

先创建 Supabase 项目并在本机或 GitHub Actions 中配置**服务端**环境变量（不得写入前端或仓库）：

```bash
export SUPABASE_URL="https://<project-ref>.supabase.co"
export SUPABASE_SECRET_KEY="<server-secret-key>"
```

首次部署数据库时，安装 Supabase CLI 后执行：

```bash
supabase login
supabase link --project-ref calebaqhmihatnssjgon
supabase db push --dry-run
supabase db push
supabase functions deploy dashboard-api
supabase functions deploy portfolio-config
```

托管的 Edge Function 会自动获得 `SUPABASE_PUBLISHABLE_KEYS` 和 `SUPABASE_SECRET_KEYS`，无需手工复制密钥。只需额外设置
`DASHBOARD_ALLOWED_ORIGINS=https://sakurao-o.github.io,http://127.0.0.1:8766`。函数自行校验 Supabase Auth，因此服务端密钥不会下发到浏览器。

本项目采用单用户模式：`supabase/config.toml` 已关闭邮箱公开注册。在 Supabase Dashboard 的 Authentication → Users 中创建唯一用户；登录后即可查看、保存配置和处理季度核实，无需业务角色或权限字段。服务端仍校验登录令牌，数据库服务密钥不下发浏览器。

接着初始化资产主数据、运行增量同步、发布看板版本：

```bash
python -B -m codex.trend_observer.cli bootstrap
python -B -m codex.trend_observer.cli sync-market --market CN
python -B -m codex.trend_observer.cli sync-valuation --market CN
python -B -m codex.trend_observer.cli sync-fundamentals --force
python -B -m codex.trend_observer.cli publish-dashboard
```

启用资产清单当前为 **13 个指数和 14 只股票，共 27 项**，以 `config.py` 为权威名单；看板读取发布版本中的资产清单，不另行写死股票数量。`sync-market` 同步行情，并为股票独立获取东方财富PE（TTM）/PB（MRQ）；价格与估值分别记录结果。`sync-valuation` 独立同步指数估值。二者都会读取数据水位，正常情况下只请求新增日期及向前重叠的两个交易日；`--force` 仅用于补抓或修订检查。

### 股票报告期、年报年度每股分红与股息率

Python `DashboardPublisher` 统一输出两种期间：`latest_financial_report_period` 为截至行情日已披露且已入库的最新定期报告期，包含季报、半年报和年报；`dividend_reference_year` 为其中最新完整年报所属年度。两者独立于基本面评估的报告期。2026年行情在2025年报入库前使用2024年度分红，入库后切换2025年度；不会因为新年度分红尚待批准而退回旧年度。来源检查失败或来源报告期与已入库报告不一致时，保留已知期间并提示具体原因，不据此推断“尚未披露”。

按公告明确的 `report_period` 归属年度，汇总参考年度截至行情日已经核验的已实施及已批准未实施税前现金分红，包含季度、中期、年终及特别方案。已批准方案需有有效批准依据及不晚于行情日的批准日期；预案、纯授权和未来阶段变化排除，同一方案只计一次。`last_year_dividend` 沿用兼容字段名，业务含义为**年报参考年度合计**；`dividend_yield` 为合计 ÷ 当日有效收盘价 × 100%，保留两位小数。年度事项未查全、金额或股份基准待核对时不输出全年最终值；只有明确查全且有全年不分红依据，才输出真实零。已实施和已批准未实施两部分分别展示，利润缺失只影响支付率，不妨碍已核验分红金额。

送转股改变每股基数时，分红金额按股份数量变化折算到行情日基准，不使用包含现金除息的价格复权因子。原始金额继续保留；已实施方案默认按自身除权前股份基数计价，明确填写 `share_basis_date` 时以该日股份基数为准，只折算此后生效的送转股。存在送转事项的待实施方案缺少该证据时保持缺数。页面每股金额固定四位小数，计算仍使用来源精度。 每股金额与公司现金总额分别校验；现金总额或利润缺失仅阻断股利支付率，不阻断满足年度查全条件的每股合计与股息率。详情可保留已核验部分并说明全年待确认；阶段没有方案记录时显示“暂无记录”，不以空集合合计0冒充零元方案。

分红事实使用带明确“报告期”的东方财富分红送配详情，经 `sync-fundamentals` 写入 `dividend_events.report_period`。来源更正事件时，旧记录保留追溯但标记 `is_current=false`，不重复计入；任一报告期返回的已实施事件数少于已核验历史时同步失败，待人工核查。历史新浪记录的 `fiscal_year` 曾由除息年份减一推断，无法可靠覆盖季度和中期分红；迁移不会把这些旧记录当成已核验事实。发布器、三年含息回报与资产详情只消费已回填且当前有效的事件。`asset_daily_signals.dividend_yield` 不作为看板股息率依据；Edge、前端和飞书读取发布版本，不重算该指标。

本轮为本地实现，尚未提交或发布。后续统一上线时，先应用 `20261129110000_dividend_share_basis.sql`，再发布 `dashboard-api` 和更新任务；检查完整年报来源、年度分红查全及必要的股份基准证据，使用 `trend-v2.4.0` 重算派生信号并重新生成发布版本，最后发布静态页面。股票行情只能由前复权来源生成趋势；旧历史口径未知时补抓完整历史，不能用未复权降级结果继续计算。价格、MA、斜率、趋势带和区间涨幅使用同一基准；“今年”改用去年最后一个交易日作为起点，“近3年”展示前复权价格涨幅。旧快照遇到后续复权重算时，接口拒绝将新历史与旧收盘基准混合，页面提示刷新。修改页面本身不会补齐生产数据或重算结果。

### 股票季度经营与股利支付率

季度页使用 Python 发布的十年结果。财报金额按相邻累计报告计算单季度值；ROE 与资产负债率直接展示报告值。页面只做单位、颜色和图形展示。顶部“当年”是最新已入库定期报告的报告年度；股利支付率采用最新已入库年报的报告年度。未核验的财报数值不展示确定金额。十年表的每股分红包含已实施及已批准未实施金额，并标明未实施部分；待批准的预案不计入确定金额。

`sync-fundamentals` 抓取最近十一年的年报与非年报候选值：扣非归母净利润来自主要财务指标，经营现金流净额总额来自现金流量表。候选值不会直接进入季度图表。维护者须逐项对照正式报告和公告，准备核验清单，然后运行 `python -B scripts/import_quarterly_evidence.py /path/to/reviewed.json`。导入器会重新下载每份官方公告并核对 SHA-256；核验清单需注明核验人、报告期、金额、所属年度、分红方案稳定键和批准依据。正式文件无法核对时保持“数据不足”或“待核对”，不把候选值改成已核验。

核验清单顶层包含 `symbol`（如 `sz000807`）、`market`（`CN`）、`reviewed_by`、`documents`、`facts`、`dividends`、`year_reviews`。每份 `documents` 记录填写本地唯一 `key`、正式公告直达 `url`、文件 `sha256`、公告 `announcement_id`、`title`、`document_type`、`report_period` 和 `announcement_date`。每项 `facts` 填 `report_period`、`metric_code`、原始元数值 `value`、`period_type`（前三季度为 `year_to_date`，年报为 `annual`）和公告 `document` 键。每项 `dividends` 填 `plan_key`、`fiscal_year`、`report_period`、`event_stage`、税前 `cash_dividend_per_share` 和 `cash_dividend_total`，并用 `documents: [{"key":"…","role":"approval"}]` 关联预案、授权、批准或实施公告；已批准方案还需 `approval_basis`。已实施方案还需除息日 `ex_date` 和每股送股、转增比例（无送转填0），以免影响含息总回报。每项还须填写 `supersedes_candidates`：列出同一方案在结构化来源中的候选公告编号，没有时填空列表，防止列表股息率和含息回报重复计入。每项 `year_reviews` 填 `fiscal_year`、`status`（`pending`、`authorization_only` 或 `complete`）与核验依据 `document`。只有确认该年所有分红事项已查全，才能填写 `complete`；无分红年度还需正式不分红依据。

生产数据库已执行 `20261115100347_quarterly_verified_facts.sql`。导入经核验的来源后，需重新运行 `publish-dashboard`；季度结果随发布版本保存，详情 API 只返回所选资产的季度数据，列表不传输这些明细。发布前核对云铝股份和其他股票的正式报告、分红阶段、缺数原因与版本；本地 Mock 浏览器测试只验证展示交互，不能证明生产数据已补齐。

飞书派发只读取完整的 `dashboard_versions`，周一至周六在 08:00—09:30 每 10 分钟检查；同一北京时间业务日期的同类消息只成功派发一次，周日不发送：

```bash
python -B -m codex.trend_observer.cli dispatch-feishu
```

V2 自动任务位于 [.github/workflows/trend_observer_v2.yml](.github/workflows/trend_observer_v2.yml)。北京时间18:45抓取国内行情；20:30先补抓落后行情，再独立抓取国内估值；次日07:30再次补抓国内行情，并执行港美行情、估值、股票基本面及看板发布。08:00—09:30窗口负责发布与派发飞书。同步命令失败后仍继续其他同步及发布，最后以非零状态汇总失败；派发窗口发布失败时不发送旧版本。未配置 Supabase 密钥时安全跳过。GitHub schedule不保证准点，以上是计划时间，需核查实际启动时间。

### 数据规则说明（2026-11-29，本地实现，待发布）

按[飞书需求](https://my.feishu.cn/docx/RIbOdIciJoU492xy829cUO2fn5c)及唯一原型确认的布局，标题栏仅保留核实及退出入口；时间、数据版本、总状态集中显示在正文上方，默认收起，通过“展开明细／收起明细”同时控制各市场截止日、异常明细及四条统计说明。不再额外展示重复的异常摘要行。

`dashboard-api/publication.ts`由已有运行状态和发布资产整理展示结果，不计算投资信号、不推断缺失交易日历。市场日期取最后有效日期的最大值，延迟资产不能拿应有日期冒充实际日期；休市和数据延迟可同时标识。状态优先级及明细由接口统一提供；计划发布时间按现有早晚任务及周一至周六08:00—09:30重试时段说明，不承诺实际完成时间。状态查询失败时保留选定版本与已知信息；内容复用时，不能仅按版本生成时间决定当前版本。

页面每60秒读取已有状态，保留当前展开状态，丢弃旧版本、退出后及乱序的迟到响应。无新数据库迁移；后续须先部署更新后的dashboard-api，再发布静态页面。本轮未提交或部署，也未变更同步、投资计算或生产数据。

### 行情新鲜度与本地修复（v2.2）

- `freshness.py` 是应有行情日期的唯一计算模块：按市场时区、常规收盘时间和数据库交易日历确定最后完整交易日；缺日历时仅回退工作日，不能保证覆盖节假日。提前收市暂保守等待常规收盘时间。
- 主源返回非空旧数据也要尝试备用源；所有来源落后则明确失败，不把旧日期标记为更新成功。盘中／未来日期不写入日线。已达到应有日期且信号版本一致的资产跳过，休市日仍允许补齐上一交易日缺口。
- 当前PE缺失时百分位也必须缺失，即使有历史样本或覆盖值；历史有效估值保留。v2.2计算版本会重建历史信号，而不是只重算新到达的行情。
- 即使估值来源未变化，也会重试基于已有事实的信号计算，防止“事实写入成功、计算失败”永久遗漏。日志写入失败不会阻断后续资产，但会在命令最终结果中报告失败；正常批次记录应有日期、来源日期及备用源诊断。
- 中证系列估值现由独立 `sync-valuation` 调用中证官方 `index-perf` 日频接口，记录 `official_rolling_pe_daily` 口径，不再依赖行情同步附带写入PE。适配器请求支持的历史区间以补齐此前未接入期间的缺口；仅保留有限正数，缺值不填充。2026-09-15只读核验沪深300：2026-09-10为13.62、09-11为13.52。接口字段映射参考 [AKShare中证日频接口](https://github.com/akfamily/akshare/blob/main/akshare/index/index_stock_zh_csindex.py)。生产补回数量以部署后返回的有效记录为准。
- 创业板100（`sz399006`）的日线行情继续由腾讯增量更新；PE 只读取 Supabase 中由用户手动导入的 Wind 日频记录，定时 `sync-valuation` 对该指数直接跳过，不再请求国证当前 PE，也不覆盖手工数据。首次导入覆盖了 2010-06-01 至 2026-10-26 的 3,981 个交易日 PE，并将 PB、股息率百分数保存在独立的估值事实类型中；历史缺失的收盘价由 Wind 补足，已有腾讯行情保留。Wind 文件的历史“市盈率”列未明确标注 TTM，当前数据点曾与 Wind PE(TTM) 快照核对，历史口径仍待来源进一步确认。
- 创业板100的 PE 百分位使用现有近 2,520 个行情交易日窗口内的有效 PE 样本，至少 252 个样本才显示；仅在 PE 与行情同一交易日匹配时显示当日 PE 和百分位，缺失时不沿用上次值。手动补传 PE 后，运行 `rebuild-gem100` 从云端事实重算该指数信号并发布看板，无需再次读取本地 CSV；以后只补传新增或更正的 PE 即可。
- 国证自由现金流（`980092`）和恒生科技（`hkHSTECH`）的行情分别由国证指数、腾讯日线增量更新；定时估值同步跳过两者。PE、PB、股息率由用户按日期手动导入 Supabase，已有 PE 用手工 Wind 数据覆盖。行情和 PE 只按同一交易日匹配，缺失日不向前填充。PE 百分位沿用近 2,520 个行情交易日内至少 252 个有效 PE 样本的规则，历史标签按每个交易日实际可用区间计算。手动导入更正后运行 `rebuild-manual-index --symbol 980092` 或 `rebuild-manual-index --symbol hkHSTECH`，从云端事实重算并发布，无需读取本地文件。
- 恒生指数（`hkHSI`）的腾讯行情继续自动更新；Wind 历史收盘价只补齐云端缺失日期，已有腾讯行情保留。PE、PB、股息率从本地文件手动导入 Supabase，定时估值同步跳过该指数。导入范围为 2015-01-02 至 2026-10-28 共 2,908 个交易日；其中部分早期季度的 Wind 返回列名简写为“市盈率、市净率、股息率”，请求虽指定 TTM/PB_LF，但回执未逐日明确标注口径，详见本地说明。PE 百分位使用近 2,520 个行情交易日内至少 252 个有效 PE 样本，当日 PE 缺失时不沿用前值；历史标签按每个交易日实际样本跨度计算。手动更正后运行 `rebuild-manual-index --symbol hkHSI` 从云端事实重算并发布。
- 本次本地代码修改不等于已上线。后续需提交合并部署工作流，在受影响市场执行估值同步、行情重算后重新发布；不要修改历史晨报快照。生产补数需另外执行并验证。

### 股票三年区间涨跌幅与自然年回报字段

股票观察的「近3年涨跌幅」取 `return_3y`，按同一前复权基准下相隔756个交易日的收盘价计算。自然年价格回报与含息总回报继续随快照发布，计算和缺数规则见 [TOTAL_RETURN_REQUIREMENTS.md](TOTAL_RETURN_REQUIREMENTS.md)。

在新环境初始化这两项自然年回报字段时，先应用 `20261011100059_stock_total_return_facts.sql`，再依次运行：

```bash
python -B -m codex.trend_observer.cli sync-fundamentals --force
python -B -m codex.trend_observer.cli sync-market --market CN --force
python -B -m codex.trend_observer.cli publish-dashboard
```

`sync-market --market CN --force` 对股票抓取完整历史以回填未复权价格；正常定时仍为增量抓取。未复权价格优先取东方财富，失败时从腾讯独立原始日线降级；腾讯前复权历史分段抓取并验证重叠价格。旧版行情库中 8 只股票截至 2026-10-09 只有不足三年的历史，迁移本身不会凭空补齐数据。新增股票上线后需检查 `market_daily.raw_close`、`dividend_events` 送转股比例和最新发布版本的两项三年回报；本地代码修改不等于已执行生产回填。

境内股票加入资产清单后，可在 V2 数据流程手动运行 `onboard-stock`，提供完整证券代码，例如 `sh601899`，首次补齐历史时启用 `force`。任务仅登记并同步指定股票的上市日期、行情、估值、财报和分红。核对任务回执及候选记录后再独立运行 `publish-dashboard`。单源候选仍按原流程核实。

股票观察页面的新增和补充操作使用动态名单。隔离环境先应用迁移、运行 `bootstrap` 和 `sync-stock-directory`，再生成一版基线快照。证券识别使用上交所及深交所 A 股名录，日常晨间任务刷新名录。登记成功后可在数据任务查询范围和执行状态。抓取依次由现有数据任务工作流执行，本地可用 `data-drain --data-job <job_id>` 处理指定任务。

初始化登记、发布候选和已发布股票各有资格条件。首次行情就绪后，发布按数据库配置及当前输入修订核对证券集合。数据任务确认回读后，股票才进入已启用类别的日常同步。候选仍通过数据明细核实。重试发布可复用分类回执和已入库数据。

上线时新入口保持关闭。完成迁移、主分支任务执行器、Edge 和 Pages 部署，并检查三份证券名录已写入后，由数据库维护者把 `public.stock_observation_release` 的单行 `enabled` 设为 `true`。隔离环境可在迁移后显式开启该行。发现故障时将同一行设为 `false`，停止新的登记、补充和手动重试。已受理任务可继续处理。已有动态证券登记后，回退应保留兼容动态集合的发布与任务代码以及原有数据。

股票观察的「排序设置」通过 `dashboard-api/stock-order` 读取和保存登录账户的默认顺序。临时指标排序仍由页面处理，尚未加入账户顺序的已发布股票排在后面。多设备同时编辑时，较旧的保存会被拒绝，页面可读取最新顺序后继续。未来部署时依次应用个人排序迁移、部署 dashboard-api、发布 Pages。

历史记录中，新增陕西煤业（601225）沿用现有股票入库流程，无需数据库迁移。将代码部署到 `main` 后，依次运行 `bootstrap`、`sync-fundamentals --force`、`sync-market --market CN --force`、`publish-dashboard`。**务必等同步任务结束后再发布**，否则新股票会先显示数据延迟或三年回报数据不足。核对最新完整版本的 `payload.assets` 含 27 项，其中指数 13 项、股票 14 项；单独检查陕西煤业的历史行情起止日期、财务事实、分红事件、股息率和三年回报状态。中国平安暂不套用工业企业现金流阈值，四维基本面评估保持“数据不足”，直至保险专属规则接入。

### 上线检查清单

一次包含数据库或 Edge 变更的上线，按下面顺序完成：

1. 将包含新计算版本的代码合入 `main`；派生信号版本不一致时，发布器会把对应资产标为“信号版本待重算”，不会继续发布旧结论；
2. 在仓库根目录执行 `supabase db push`，使事实表、数据修复、枚举迁移和 `compute_portfolio_allocation()` 配置计算函数进入正式项目；
3. 部署发生变更的函数（通常为 `supabase functions deploy dashboard-api` 与 `supabase functions deploy portfolio-config`），并等待 Pages 部署静态资源；
4. 对修改过行情、估值或计算规则的版本，依次强制运行受影响市场的 `sync-valuation`、`sync-market`，确认所有资产的 `calculation_version` 已更新后才运行 `publish-dashboard`；
5. 首次或修复基本面后，手动运行 `sync-fundamentals`（需要补抓时选择 `--force`），随后运行 `publish-dashboard`；
6. 验证 `fundamental_assessments`、`financial_facts` 与最新 `dashboard_versions.payload` 均覆盖启用的 14 只股票，并在浏览器确认 `/overview` 的 `allocation` 与 `/asset/{symbol}` 的基本面字段正常返回。中国平安的保险行业专属评估口径尚未接入，原始事实可展示，四维摘要应明确为“数据不足”。

配置比例、偏离状态、目标配置金额和理论调整额由数据库 RPC 实时计算；若迁移尚未部署，Edge API 不应以浏览器计算或旧版本快照代替该结果。

## 本地查看看板

请从仓库根目录启动仅监听本机的预览服务。它会复制与 GitHub Pages 部署相同的 4 个静态文件，并以 `index.html` 为入口；修改文件后需重启服务：

```bash
python3 scripts/serve_dashboard.py
```

然后访问：

```text
http://127.0.0.1:8766/
```

脚本不会生成数据，也不会写入数据库。看板登录后通过 Edge API 加载已发布版本；缺少认证或 API 不可用时，页面会明确标记并回退内嵌 Mock，Mock 不代表生产跟踪清单。Edge API 仅接受 `DASHBOARD_ALLOWED_ORIGINS` 白名单中的来源；若未允许 `http://127.0.0.1:8766`，本地页只能验收静态页面与 Mock，不能据此断定生产数据链路正常。不要为验收而绕过白名单；真实 API 验收应在获准来源或隔离测试项目进行。预览页面沿用仓库中的 Supabase 配置，登录和“编辑配置”可能访问**生产环境**；测试写入功能前须确认使用了隔离的测试项目。不要在共享网络上提供该页面。

浏览器验收时，先核对页面及 3 个 JS 文件均成功加载、控制台没有页面自身的异常，再验证登录、资产列表、详情弹窗、图表、筛选和缺数据状态；生产结果还须在 GitHub Pages 页面复核。若自动化浏览器本身拒绝本地地址，应遵守该限制，改用获准的浏览器环境或手工验收，不能以换 URL 绕过拒绝。

本地页面和 GitHub Pages 使用同一套登录界面。项目 Ref、API 地址和公开的
`Publishable key`（`sb_publishable_...`）已经写入 `codex/dashboard_config.js`，
登录页只需填写已创建用户的邮箱、密码。用户 access token 和 refresh token 仅保存在
当前标签页的 `sessionStorage`。不要把 secret key 或 `service_role` key 填入页面或
提交到仓库。

看板只通过受控 Edge API 读取数据；资产配置编辑会通过 已鉴权 API 原子写入 Supabase，并在重新加载时读取最新版本。详情弹窗打开时才按需请求历史行情、结构化财务指标、分红事件、行业指标及来源元数据。API 不可用或认证缺失时，页面会明确标记并回退到 Mock。

## 运行测试

```bash
python -m unittest discover -s tests
```

### 本地浏览器验收（固定 Mock）

本机已安装 Google Chrome 时，从仓库根目录执行：

```bash
npm ci
npm run test:browser
```

测试默认使用本机 Chrome，无需另下浏览器。如果本机没有 Chrome，可改用 Playwright 自带的 Chromium：先运行 `npm run browser:setup`，再运行 `PLAYWRIGHT_USE_BUNDLED_CHROMIUM=1 npm run test:browser`。

`test:browser` 会自动在 `127.0.0.1:8767` 启动 `scripts/serve_dashboard.py`，运行完成后关闭服务。测试使用独立浏览器会话，并在加载页面时注入仅指向本机的测试配置；登录、已发布版本、资产详情和配置保存均由固定响应模拟。测试拦截并拒绝所有非本机请求，**不会读取或写入生产 Supabase**。这套结果只证明本地页面交互和错误处理，不能证明生产登录、CORS、数据库或部署正常。

测试覆盖页面与 3 个 JS 文件加载、模拟登录与退出、资产列表和筛选、指数与股票详情、图表悬停标签、缺数及 API 错误、弹窗滚动、模拟配置保存失败和刷新回读；还检查缺失的风格分数不会显示成 0、行业模板不会被某只股票的评估污染，以及 API 文本不会当作 HTML 执行。浏览器测试报告在 `playwright-report/`；失败截图与 trace 在 `test-results/`。这两个目录和 `node_modules/` 已加入 Git 忽略。trace 只含固定测试令牌，但仍建议仅在本机查看。

如果出现 `Executable doesn't exist`，重新运行 `npm run browser:setup`。如果显示 `EADDRINUSE`，先停止占用 8767 端口的进程。如果提示无法绑定回环端口，说明当前执行环境禁止启动本地服务；请在允许本机服务的终端运行上述命令，不要改用其他 URL 绕过浏览器限制。测试失败时先看终端中的用例名，再用 `npx playwright show-report` 打开报告。需要手工预览真实页面时仍使用上文的 8766 端口，并留意该页面沿用生产配置。

## GitHub Actions

`.github/workflows/trend_observer_v2.yml` 按数据类型的预定时间执行增量同步，20:30境内同步结束后发布晚间版，07:30跨市场及基本面同步后发布早间版；周一至周六08:00—09:30检查当日早间批次并推送飞书，延迟的早间任务结束后触发补发检查。

`.github/workflows/deploy_dashboard.yml` 仅打包并发布静态页面与脚本；行情和分红事实由 V2 数据管道维护。

## 架构说明

详见 `ARCHITECTURE.md`。

### 2026-11-19 股息率、详情交互与发布检查

股息率分子纳入截至行情日已批准未实施方案，批准日期由已核验方案公告及批准证据关联维护。季度每股分红、股利支付率及三年含息回报沿用各自计算入口。详情 API 支持 `section=history|fundamentals|all`，前端分别加载行情与基本面，并用 `version` 参数固定季度快照；区域返回时保留当前页签，季度标签挂载在所属弹窗内。

部署顺序如下。

1. 应用 `20261119133748_dashboard_publication_checks.sql`。迁移新增上市日期及来源引用、批准日期、发布批次与检查记录、输入修订号及服务端发布锁，并调整发送去重约束。
2. 部署对应 Python 代码，按需运行 `sync-security-metadata` 补齐上市日期。该命令按交易所批量读取官方上市名录，保存来源引用，只对缺失日期补录，`--force` 可重新检查；逐股失败会报告并保留现有年份范围。该项与财务核验工具分开执行。
3. 部署 `dashboard-api`，运行 `publish-dashboard` 生成新快照，然后发布静态 Pages。生产以同一版本核对分红构成、季度明细、标签、发布时间及运行状态。
4. 手动同步队列按命令及市场区分，避免不同市场请求相互取消。手动演练晚间和早间任务，核对 `dashboard_batches`、`dashboard_publication_checks` 的任务终态、输入修订号和关联版本。早间派发只接受当日早间成功检查，不能由一个历史完整快照替代。

发布计算期间发生任何输入写入时，本次发布会失败并释放锁，后续检查重新计算；20分钟租约到期后旧工作进程无法完成发布。相同内容复用版本且保持原生成时间，最近成功检查时间独立记录。最新已发布版本由发布状态指针确定，内容回到历史版本时仍可正确读取。

晨报与延迟提示按北京时间业务日期和消息类型原子占用。明确失败可沿原键重试；网络超时、断连或响应无法确认时保留 `sending`，需结合飞书回执核查后处理，避免重复发送。收到成功回执后写发送记录若失败，同样保留原占用。Webhook 未提供端到端幂等能力，不能承诺断连情况下的自动恰好一次投递。

### 生产回归验收

`Trend Observer CI` 在拉取请求及主分支执行 Python、浏览器与 Edge 处理函数测试。手动运行并勾选 `verify_production` 可检查已部署的 Pages 文件与提交一致性、真实 Auth 和 Edge、慢行情下切换基本面、季度标签及明细、五年行情切换。此验收使用现有唯一用户的临时登录会话，通过管理员生成登录令牌并验证；测试结束只注销该临时会话。不会发送登录邮件，浏览器仅放行只读请求，运行日志不输出登录令牌，不上传认证响应或浏览器追踪。


### 季度财报与分红核实

本分支实现股票六项季度财务指标及现金分红核实，不自动部署或改写生产数据。页面入口为顶部“季度核实”；有待处理项才显示数量提醒。工作台分需处理、自动通过、人工记录、年度查全，报告期独立成列，绝对时间统一显示北京时间及完整年份。

- 候选、参考和采用值分别保存；自动核实只由 Python 比对规则决定，采用十进制计算。两源同值或有明确展示精度支持的舍入差，且证券、报告期、单位、币种、口径与修订元数据相符时，直接成为 verified。元数据未知或失败均不会默认为通过。
- 分红参考逐列读取单位：税前派息支持元/股、元/10股，总额支持元、万元、百万元、亿元，两者各自要求返回CNY币种；送股和转增各自支持股/股、股/10股、%。分别用Decimal换算到人民币元/股、人民币元、股/股后比较，不沿用其他列的单位或币种，零值也不例外。单位缺失、不支持或币种不明时为口径待确认；空值及非有限参考数值为校验失败；换算后不同为差异。参考结果的field_metadata逐项保留原值、原单位、原币种、标准值、标准单位及错误原因。规则版本quarterly-crosscheck-v3进入缓存键，旧版缺少这些依据的结果须重新取数；不批量重置历史verified。
- 自动核验要求候选review_data.revision_basis与参考各自明确为original_report或latest_available且一致；候选未知、空值、非法值或两源口径不同均留在口径待确认。补齐口径表单可依据所选来源填写修订口径，生成新候选并保存依据与原输入；未知可保留，不从参考回填。人工有证据的确认仍可单独执行。
- 人工“采用参考”对分红仅替换每股金额；数据库要求同一稳定方案、报告年度、阶段、除息日、批准依据，且标准化总额及送转比例可靠并相等，否则整笔拒绝，先纠正口径。新增迁移20261124010000_review_reference_identity.sql修正已部署RPC，后续发布需应用该迁移，并更新Python执行器及页面；本次仅本地修改，未执行迁移。
- 人工确认、修正与口径补齐通过数据库事务保留旧版本。口径修正保存原输入及单位，换算为标准单位的新候选；批量仅支持已查证的候选值，任一版本冲突整批回滚。财务金额标准单位为元（最多14位小数），百分比和每股金额最多6位小数。
- 来源同步与来源自己的观察快照比较；不以人工采用值作为来源基线。初次无法重建来源历史时仅建立基线，保留既有 verified 状态。后续来源有效变化创建新候选；已知更正未发布期间，API遮蔽受影响旧值及派生结论，晨报等待新版本。
- 单笔分红通过不能代替全年查全。年度任务有独立版本；未披露等待，不计入需处理数量。全年零分红必须明确勾选不分配依据；来源或方案变化后重新查全。正式证据可以从巨潮、上交所、深交所链接登记，保存 SHA-256 与来源，不保存报告全文。

#### 部署依赖（基础功能已发布，本地修正尚未发布）

1. 先核对目标项目迁移记录。基础迁移`20261123054746_quarterly_review.sql`已部署；后续统一发布时，按顺序应用本地新增`20261124010000_review_reference_identity.sql`及`20261124130650_review_worker_presence.sql`。后者增加单行心跳表、撤销状态与任务事务；不批量重置历史事实。
2. 部署 `quarterly-review`、`dashboard-api`、`portfolio-config`，均由函数内部校验 Auth；CORS沿用 `DASHBOARD_ALLOWED_ORIGINS`。
3. 在 Edge 服务端设置 `REVIEW_GITHUB_REPOSITORY=SakuraO-O/quantification`、`REVIEW_GITHUB_REF=main` 与仅对该仓库有 Actions 写入能力的 `REVIEW_GITHUB_TOKEN`。令牌仅用于触发已有工作流。缺少配置会明确记为发布失败，允许重试。不要将令牌写入页面、日志或代码。
4. 发布 Python 与 Pages 静态资源，运行一次 `publish-dashboard` 生成带核实修订号及依赖信息的快照，再验收同一版本页面。工作流新增 `review-publish`，绑定 `review_job`、`review_attempt`；该任务不发送飞书消息。
5. 在已具备 Wind 本地授权与 Node CLI 的机器上运行执行器。沿用本机凭据环境中的 `SUPABASE_URL`、`SUPABASE_SECRET_KEY`；下列路径须替换为实际可用 CLI，不能把本地 Wind 凭据上传 GitHub。

```bash
python -B -m codex.trend_observer.verification --wind-cli /absolute/path/to/wind/bin/cli.js --watch
```

默认每10秒检查主动发起的任务、每批最多20项，串行调用；领取租约10分钟。独立线程每30秒报到（使用独立HTTP会话），90秒未报到即离线；退出/失败停止报到。来源同步仅创建待核实候选，不再隐式排队。离线请求返回skipped且不建任务；尚未领取的旧任务在状态读取、人工操作或领取时由数据库自动撤销并清除租约，恢复在线不重建。已领取任务按租约接受有效回执，超时转失败，需主动重试；页面读取失败显示状态未知，不作为撤销依据。取数失败后记录失败并停止执行器，检查授权、网络或回执后重启，避免把同一故障扩散到其他股票。原始回执只缓存本机15分钟；同报告期共享缓存，显式重试换新缓存代次。返回列未明确币种或修订口径时进入人工核对，不因请求里写过这些条件就认定成立。需补充真实 Wind 回执验收后才可报告线上自动化已验证；本轮没有安装开机服务。

发布排队启动期限10分钟，运行租约30分钟；本地执行器离线不阻断云端发布。发布失败保留待更新变更；新修订不会因旧请求完成而被提前清除。页面每15秒更新核实状态，普通行情与既有投资分析布局沿用原系统。

验证入口：`python -B -m unittest discover -s tests`、`npm run test:database`（PGlite实际执行迁移与事务）、`npm run test:browser`，以及 `deno test --no-lock --node-modules-dir=none --allow-env supabase/functions/dashboard-api/index_test.ts supabase/functions/quarterly-review/index_test.ts`。这些隔离验证不代表已上线或真实 Wind 已取数成功。

本地离线接管修正对应页面入口“自动核对全部待核实”和详情“自动核对本条”，展示最近报到时间及刷新连接状态。已移除独立原型的“季度详情预览”固定股票入口，正式页面未提供该入口。此轮未提交、未推送、未部署；实际Wind及生产心跳链路待统一发布后验证。

### 资产配置本地调整（2026-11-29，待发布）

依据飞书需求文档资产配置章节（本轮读取版本891）及确认原型：仅保留一个“资产配置”标题，右侧分别展示目标、资产记录中的最大数据日期；卡片从比例图开始，底部左侧查看明细、右侧编辑两类配置。明细默认固定类别顺序，五项数值列可升降序排列；金额保留两位小数，保存成功以三秒浮窗提示。

`compute_portfolio_allocation()`返回`status`、六类`rows`、`target_data_date`及`actual_data_date`；每行新增`target_amount`。计算保留原始精度，前端仅格式化、排序和渲染服务端状态。两类配置独立保存；当前值沿用最近保存版本，顶部日期按各类维护记录的最大数据日期展示。无数据或仅保存一类时，保留有效一侧，其他数值为“—”，不推断零值或均衡。

`portfolio-config`调用`save_portfolio_allocation_and_compute`，六类写入和计算在同一事务中完成；服务器和数据库均校验必填、类别、范围、精度及合计。计算失败回滚整批写入，页面保留弹窗和输入；未收到网络响应时提示刷新核对，不声称服务器一定未保存。登录即可操作，无新增业务权限。

后续发布顺序：应用`20261129055924_portfolio_configuration_display.sql`，部署`portfolio-config`及本分支已修改的`dashboard-api`，再发布页面。资产配置本身实时读取，无需为该模块重新发布行情快照；迁移兼容保留旧摘要字段供旧消费者使用，当前页面不展示组合摘要。本轮不执行提交、云端迁移或部署。

### 指数列表字段规则基线（2026-11-29，已发布）

依据飞书指数观察列表字段说明版本1151：中期转弱要求价格低于MA120且MA120二十日斜率严格小于0.5%；长期转弱要求价格低于MA200且MA200四十日斜率严格小于-0.5%；均先排除各自下跌、上升状态，其余有效组合归修复。短中长期各按本字段输入独立预热，缺失、非有限输入不归入震荡或修复；指数投资建议仍需至少260个交易日及完整均线和斜率。股票章节复用同一趋势定义。

估值状态按字段表采用≤15%、≤35%、≤70%、≤90%上界；投资建议35%、60%的边界独立保留，不通过估值标签反推建议。缺数趋势和估值在列表、详情展示“-”，投资建议仍显示相应文字。指数“今年”以去年最后一个交易日收盘价为基准；找不到上一自然年基准时留空。最新股票章节也已采用此基准，本轮本地实现统一处理两类资产。

trend-v2.3.0为本轮开始前已发布的计算基线；本轮股票区间涨幅等改动升级至trend-v2.4.0，仍需后续统一重算、重新发布快照和页面，本地修改不代表已上线。

仍待明确：文档3.4中的PE窗口及相等样本统计规则继续保留原实现；投资建议未覆盖“长期上升、中期修复、PE百分位低于35%”的有效组合，目前沿用原有“仅持有”兜底，不额外增加买入建议。


### 数据明细维护（2026-12-07本地开发）

登录后从顶部「数据明细」进入财报、分红、行情、来源与更新。原「季度核实」独立工作台UI由此替换；Wind核实后端、离线接管和云端发布服务保留。新接口均位于`quarterly-review`且沿用登录鉴权；SQL仅授权服务端角色。

- 读取：`GET /data/bundle`完整分页汇总事实/来源/年度及Python结果，`GET /data/market`按股票/起止日期/来源分页，`GET /data/source`读取单对象任务历史。财报历史沿用`/financial/detail/{id}`及`/financial/records`。
- 维护：`POST /financial/save`、`/dividend/save`及`/dividend/annual`在数据库原子校验实际版本、任务状态、单位和可用依据。数值编辑保留历史；全年零分红须有预先保存的明确全年证据。单季ROE没有完整未年化、加权与修订依据时显示缺口。
- 执行：`POST /data/retry`、`/data/check`及`/data/recalculate`创建真实数据库任务；`data_details.yml`使用现有`REVIEW_GITHUB_TOKEN/REVIEW_GITHUB_REPOSITORY/REVIEW_GITHUB_REF`派发配置和`SUPABASE_URL/SUPABASE_SECRET_KEY`执行。每5分钟只处理真实到期任务，无任务跳过安装；本地相同入口为`python -m codex.trend_observer.cli data-drain [--data-job UUID]`。来源任务不发送通知、不执行Wind核实或云端发布；连接检查不写事实和成功时间。

本期8个新增迁移按`20261206010000`至`20261207050000`顺序执行；确认迁移可用后更新Python任务与Edge，最后发布页面。已有`trend-v2.4.0`历史迁移/全量重抓不属于本期步骤。新快照使用`:data-details-v1`发布计算标识及独立字段依赖，须由更新后的Python生成；缺来源元数据如实显示。生产验收须在迁移、接口、任务及页面部署后运行`scripts/verify_dashboard_production.mjs`并核对同一版本。


## 查询性能协议 v2（需先部署迁移，当前代码不代表已发布）

`dashboard_query_projections`、`data_revision_models`、`data_query_packets`按生成顺序部署后，更新Python写侧和Edge；读取接口仍鉴权，金融计算仍由Python负责。`DASHBOARD_READ_MODE=v1`与`DATA_DETAILS_READ_MODE=v1`分别提供旧接口回退；默认v2。旧Worker写入会清除v2投影就绪标记，不能以旧代次冒充当前结果。

新Worker默认使用`data_detail_inputs_v2/data_store_result_v2`，`DATA_DETAILS_WRITE_MODE=v1`仅供过渡回退。迁移旧结果可逐证券执行`python -m codex.trend_observer.cli data-project --symbol sh600900`；仅在原结果仍匹配当前输入时初始化，不抓取来源、不排队、不发布。失败保持待重算，沿既有计算流程处理。开启页面缓存前，检查目标证券的`data_revisions`中ready、输入修订、结果代次和计算规则。未知或不匹配不可标为当前。

`dashboard_config.js`的`dataCacheEnabled`在读写协议、14只股票初始化及失效验证通过后设为true；设为false可回退。缓存上限8页/16MB，导航快照独立限制2份；退出清理。命中先显示上次确认数据并复核版本；visible_ms与confirmed_ms分别记录在浏览器`__trendDataPerformance`，不得把缓存显示时间当服务器最新数据确认时间。

Edge响应包含X-Request-ID、Server-Timing和X-Query-Count；db计时及计数表示数据库HTTP请求，不是数据库函数内部每条语句的计数，序列化另记。区域A/B可在授权的小样本读取中使用官方forceFunctionRegion参数；未经实测保持默认区域，不搬库。

本地检查：`npm run test:database`、`node --test tests/query_cache.test.mjs`、`npm run test:browser`以及现有Python/Edge CI。`node scripts/measure_dashboard_queries.mjs 30`只在本地PGlite合成数据中比较输入校验SQL，输出中位数/P95；不连接生产，所得倍率不是浏览器端到端提速。原生PostgreSQL并发检查由CI隔离服务运行，脚本拒绝连接非localhost或非专用测试数据库。

发布顺序为新增迁移→兼容Python→按对象初始化→Edge→Pages→经验证后开启缓存。回退先关缓存，再切读取协议；保留事实、依据、审计和CAS/租约校验，不逆迁移删除历史。读取优化无需补抓数据或重发金融快照。

### 数据明细增量对齐（2026-12-12）

- 财报与分红使用 `year_from/year_to`，空端不限制，包含两端；旧 `year` 兼容同年范围，冲突参数拒绝。默认年度按北京时间5月1日切换。
- 财报前三种视图支持六指标 `sort_by/sort_dir` 全局数值排序，缺值置后；季度取保存的 Python 结果，排序后分页和详情导航保持相同顺序。
- `data-details-v2` 年度维护模型允许候选和预案参与，在独立 `maintenance` 字段输出全年每股、现金总额、完整年报利润、支付率及逐项质量原因；原字段保留原核实口径供旧客户端读取。正式股票看板、季度图和含息回报的核实准入仍由原计算负责。
- 年度范围、批准、金额核实、人工查全、计算代次和发布关联分别表达。范围依据保存于真实正式来源的 `evidence_scope`：`full_year=true` 且 `quarterly/interim/year_end/special/changes` 均明确覆盖；明确全年零分红沿用 `cash_dividend_conclusion=zero`。仅年报存在、人工查全或全部现有方案批准均不补造独立范围证据；元数据不全时范围为未知。
- 读取协议仍为v2，算法版本单独检查；旧年度payload不能标为新算法可用。按已入库事实执行现有 `calculate` 任务重建，保留 revision/CAS、原子代次、鉴权、有界缓存和v1回退。
- 分红确认同时保存两金额依据及核实时间。历史缺失时间保留缺失；无变化确认保留原版本，更换已经采用的核实依据或金额变化保留旧版并建立新版本。
- 行情延迟时保留发布版本内最新有效价格和实际交易日；预期交易日、延迟原因另存。旧计算规则不恢复过期趋势结论。
- 发布依赖：增量迁移 → 兼容 Python/任务执行代码 → 年度维护模型按当前事实重建 → quarterly-review Edge → 页面。最新有价日期改变正式输出时再发布完整金融快照。历史迁移不重复执行，不为本次验收补抓来源或发送通知。
- 回退保留事实、依据、审计和新迁移。先回退页面/读取模式；新算法只用于维护页，旧正式金融消费者不变。旧年度模型重新投影时仍保留其原算法版本，不修改版本标签冒充重算。


## 2026-12-13 列表与每日估值增量

股票每日估值取东方财富 `RPT_VALUEANALYSIS_DET` 的 `PE_TTM`、`PB_MRQ`，存入 `valuation_daily`。首次按最近已结束的有效行情日回补1个日历年；后续重叠最近两个有价交易日，并从最早单项缺口继续补齐。负值、零值与缺数分别处理，不混用其他来源。看板发布值按实际行情日匹配，旧日估值只作注明日期的依据。列表表头为PE/PB，口径、来源与日期在提示和详情中展示。

日频指数使用10个日历年窗口、至少1年且240个有效样本，连续缺数超过10个交易日后重新起算，同值按半权重排名。交易所日历由 `exchange-calendars` 提供；无法覆盖的日期明确降为日历未知。纳斯达克100、标普500沿用原有月频计算。金融计算版本升级为 `trend-v2.5.0`，旧信号需要从事实重算。

发布依赖：先执行 `20261213070644_stock_daily_valuations.sql`，再更新Python与dashboard-api、首次股票估值同步、信号重算及数据明细模型重建，最后生成新快照并发布页面。行情组件使用 `market-valuation-v1`，保留原 `data-details-v2` 年度/财报算法、v2读取、CAS和Auth。迁移会独立使旧行情组件失效，不能给旧模型补版本标签代替重算。回退使用上一个兼容提交并关闭新字段入口，保留估值事实与来源记录。


本轮一次性升级入口：在迁移就绪后手动执行数据管道的 `upgrade-valuations`。它只补股票近一年PE/PB、从已有行情与估值事实重算信号及股票明细模型，不抓取价格或财报，也不发通知；成功后再单独执行 `publish-dashboard`。任一股票未补齐时保留已入库部分并停止升级，修复后可幂等重跑。
