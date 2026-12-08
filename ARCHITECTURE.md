# 趋势观察台架构

本文档描述正式数据管道。Supabase 事实表、数据库计算函数与已发布看板版本共同构成正式事实源。

## V2 目标架构

```mermaid
%%{init: {"flowchart": {"curve": "stepAfter"}}}%%
flowchart LR
  A["GitHub Actions 定时唤醒"] --> B["市场日历与数据水位预检"]
  B -->|"无更新"| C["记录跳过"]
  B -->|"新增、修订或缺口"| D["数据源适配器"]
  D --> E["Supabase 事实表与水位"]
  E --> F["趋势、估值、风格与季度经营计算"]
  F --> G["dashboard_versions"]
  E --> K["compute_portfolio_allocation() RPC"]
  K --> H["Edge API"]
  G --> H
  G --> I["周一至周六飞书晨报"]
  H --> J["趋势看板"]
```

### V2 目录与职责

```text
supabase/
├── migrations/                                      # RLS、事实表、运行状态与数据库计算函数
├── functions/dashboard-api/index.ts                  # 需 Auth 的只读 Edge API
└── functions/portfolio-config/index.ts               # 登录后配置写入与实时回传
codex/trend_observer/
├── assets.py             # 13 个指数、14 只股票与来源代码映射
├── supabase_store.py     # Supabase REST 仓储、水位、版本与通知记录
├── ingestion.py          # 两交易日重叠的增量行情/估值同步与退避
├── allocation.py         # 单测契约镜像；生产实时配置仅由数据库 RPC 统一计算
├── style_compass.py      # 三组 20/60/120 日收益差、PE 约束与建议原因
├── fundamentals.py       # 高股息四维研究结论（只处理已确认事实）
├── quarterly.py          # 十年季度经营、分红及股利支付率的唯一计算口径
├── quarterly_evidence.py # 核对正式公告文件并导入已审核的财报及分红事实
├── corporate.py          # 财报、分红与行业披露的版本化适配器契约
├── dashboard_versions.py # 不可变看板数据版本
└── dispatch.py           # 周一至周六 08:00 后的版本去重推送
```

### 运行命令

```bash
python -B -m codex.trend_observer.cli bootstrap
python -B -m codex.trend_observer.cli sync-market --market CN
python -B -m codex.trend_observer.cli sync-valuation
python -B -m codex.trend_observer.cli sync-fundamentals --force
python -B -m codex.trend_observer.cli publish-dashboard
python -B -m codex.trend_observer.cli dispatch-feishu
```

`sync-market` 在没有水位时执行历史初始化；之后只请求从数据库最新日期向前重叠两个交易日的窗口。连续三次失败后水位进入退避状态。资金风格建议由 Python 在发布时计算并写入 `dashboard_versions`，包括占优侧投资建议与 PE 百分位不高于 50% 的约束及原因。六类配置的比例、偏离四档、目标配置金额与理论调整额由 `compute_portfolio_allocation()` RPC 实时统一计算，Edge API 与前端只转发和渲染。`dispatch-feishu` 不调用任何行情来源，只读取完整且尚未发送过的 `dashboard_versions`。

股票股息率也由 Python 发布器独占计算：`sync-fundamentals` 保存来源报告期明确的分红事件，发布时选择截至行情日已披露且已入库的最新完整年报年度，汇总已核验的已实施及已批准未实施税前每股现金分红。按送转股股份数量变化折算至行情日每股基数，再除以当日收盘价；年度查全与真实零分别有证据约束。`last_year_dividend`沿用兼容字段名，含义为年报参考年度合计。最新季报／半年报／年报期另由`latest_financial_report_period`记录，不从年度评估推断。金额、年度、两部分分红、来源异常及缺数原因一起写入版本；Edge、前端和飞书只消费版本。历史 `asset_daily_signals.dividend_yield` 不作为看板股息率依据。

本轮本地代码新增`20261129110000_dividend_share_basis.sql`记录每股计价基准，使用`trend-v2.4.0`重算股票区间涨幅；前端只渲染与排序。来源仅返回未复权数据或截止日基准与实际收盘不一致时，不生成股票趋势。详情历史使用发布版本的日期和计算版本，后续复权改变旧截止日价格时拒绝混合展示，提示刷新。上线仍需迁移、后端部署、历史重算和新快照，不能只发布页面；本轮未执行这些生产动作。

本地待发布的核实流程改为用户主动发起：来源同步仅生成待核实候选；数据库按执行器心跳决定是否接收任务，离线自动撤销未领取任务并隔离旧回执。心跳独立于串行Wind查询，每30秒报到、90秒超时；页面只显示服务端结论，读取失败为状态未知。已领取任务按租约及版本约束处理，发布任务保持独立。

季度经营与股利支付率同样由 Python 发布器计算。自动同步的财报、分红记录先作为候选事实；两源可比且一致的自动核验，或依据报告公告人工核验后，数值才能进入季度图表和确定的分红合计。同一分红方案跨阶段只保留一个当前版本，原候选记录与正式方案关联后退出当前计算。季度结果随 `dashboard_versions` 保存，Edge 校验登录后仅在对应资产详情返回季度结果；前端只做展示和图表切换。

## 页面与发布

GitHub Pages 只部署 `dashboard_example.html` 及配置、登录、季度展示、运行时四个 JavaScript 文件。看板登录后由 Edge API 读取最新完整的 `dashboard_versions`；打开详情时再按需读取数据库中的历史行情、财务事实、分红事件和该版本的季度结果。缺少认证或 API 不可用时，页面明确显示 Mock 状态，Mock 不代表生产数据。

`deploy_dashboard.yml` 发布静态页面；`trend_observer_v2.yml` 同步事实、发布版本并派发飞书。两条流程各有职责，静态页面发布不会补抓行情或重算历史事实。

## 外部依赖

| 数据源 | API | 用途 |
|--------|-----|------|
| 腾讯 | `web.ifzq.gtimg.cn` | 指数/股票前复权 K 线（历史分段并校验重叠）；股票未复权日线备用源 |
| 东方财富 | `push2his.eastmoney.com` | 股票 K 线（优先） |
| 中证指数 | `csindex.com.cn` | 指数 K 线 + PE |
| 国证指数 | `hq.cnindex.com.cn` | 国证自由现金流指数 |

飞书通知依赖环境变量 `FEISHU_WEBHOOK_URL`（必填）和 `FEISHU_SECRET`（可选签名）。

## 数据规则说明的展示契约（本地待发布）

`dashboard-api/publication.ts`只负责把运行状态和当前发布版本整理为`publication`展示契约：总状态及颜色、各市场最大有效日期和独立标识、所有异常明细。日历来自现有RPC，行情有效性沿用Python发布结果；Edge不重新计算投资信号。`/overview`与`/data-status`返回同一契约，前端只渲染并管理展开状态。状态RPC失败时仍可读取指定版本；未指定版本时，按最近成功检查恢复版本，避免内容复用导致误选较新生成的旧版本。此改动无新增表或迁移，尚未发布。

## 发布检查与详情区域读取

Python 发布器先通过 `begin_dashboard_publication` 获得有期限的数据库租约及输入修订号，再读取事实并计算。所有发布输入的业务变化通过触发器递增修订号；事实表仅核实过程元数据变化不触发重算。`finish_dashboard_publication` 在同一数据库事务中核对租约、输入修订号和完整性，写入或复用不可变内容版本，并更新当前版本指针与检查记录；输入变化或全局错误时失败，后续检查重算。局部来源失败按既有资产降级规则展示。

`dashboard_batches` 登记早间、晚间或手动批次及上游任务终态；`dashboard_publication_checks` 留存尝试、成功检查时间及输入修订号。07:30早间批次、20:30晚间批次在各自依赖完成后发布。早报独立按当日早间成功检查就绪，按业务日期和消息类型去重。运行状态通过只允许服务端调用的 `dashboard_runtime_status` RPC 提供，由已鉴权 Edge API 转发。

资产详情保留兼容的整包入口，并支持分区域请求。前端以资产、快照版本、区域和行情区间缓存；基本面不等待行情查询，区域更新保留页签及当前选择，过期请求不得重开弹窗。季度图表和金额明细仅格式化 Python 发布值，尚未披露与已披露缺数由后端状态区分。上市日期通过一次性元数据同步入库，带来源文档引用；日期不明时保留年份并说明原因。


## 季度核实链路

`FundamentalSynchronizer` → `review_observe` 保存来源观察；当前采用事实及旧版本留在既有事实表。`review_data` 保存比较结果与方式；`review_events` 追加保存观察、修改、核实、尝试及发布回执。浏览器通过登录校验的 `quarterly-review` Edge 调用有限操作事务，不能上报自动 verified。

本地 `verification.py` 领取 verification 任务，串行调用既有 Wind Node CLI，按证券、季度、口径、单位、币种、修订与精度比较，回执绑定事实哈希、任务、尝试和租约。失败/异常保持 candidate；源自身新版本使已核实事实失效，重新进入流程。`review_jobs` 只保留每对象的当前尝试，历史尝试及结果由不可变追加事件保存。

`dividend_year_reviews` 独立跟踪全年完整性。季度事实与年度查全分别计数；未来及未披露年度只等待。单笔方案变动使年度依据失效。全年度零不能由“查询不到”推断。

`review_revision` 仅跟踪会影响发布的变更。Python快照声明各单季、年度、同比及分红节点的事实依赖；Edge只按实时失效事件遮蔽旧值，不复制金融计算。发布时重新调用既有 Python 研究摘要规则且只消费当前 verified 事实。通知在发现版本之后有失效事件时等待重算。旧快照没有依赖契约时，对该股票季度区整体隐藏，直到新快照发布。

“更新看板”由 Edge 触发既有 GitHub 工作流，云端领取 publish 请求后复用 `DashboardPublisher` 和原发布围栏。与本地 Wind 执行器无耦合；未知配置、未启动及执行失败均可追溯并重试。数据库迁移、Edge、Python、Pages及首个新快照均为上线依赖；本分支隔离测试不替代生产验收。

## 资产配置读写（2026-11-29，本地待发布）

延续数据库独占计算：`compute_portfolio_allocation()`返回原始精度的比例、偏离、四档状态、目标配置金额、理论调整额及独立数据日期。空配置和单侧配置返回显式状态及空值，页面不会补用Mock输入。日期为各类维护记录的最大数据日期；当前取值仍按既有保存版本优先。旧摘要字段保留兼容，页面不再使用。

`portfolio-config`只鉴权、校验请求并调用`save_portfolio_allocation_and_compute`；该RPC串行化两类编辑，六行写入和结果计算同事务，计算失败回滚。前端保存期间阻止重复操作，已知失败保留输入与当前展示；网络返回结果未知时明确要求核对。新增SQL语义测试及Edge测试随CI运行，正式发布依赖迁移、写入接口与静态页面。

## 指数列表规则版本（2026-11-29，本地待发布）

`analysis.py`为趋势、估值及收益计算的唯一负责层。中期/长期按字段表执行不同的严格斜率阈值，修复仅为有效数据的兜底；各周期可用性独立，指数投资建议额外受260日门槛约束。前端只将缺数趋势及估值格式化为“-”，保留源状态供筛选和异常说明使用。

指数与股票的YTD通过同一入口的`use_previous_year_close`参数区分文档基准，避免指数改动覆盖股票仍保留的年初口径。`trend-v2.3.0`进入现有历史重算和发布版本围栏；需先重算、再发布快照与页面，不允许旧计算版本冒充新规则。


## 查询性能读取协议v2

写入事实/证据/核实/年度/行情时，数据库按证券和依赖维护事务修订，来源任务使用独立source修订。Python沿原规则计算，v2保存事务核对输入修订、完整指纹和任务租约，写入按期间/年度/日期的投影后原子切换generation。读取时比较修订而非重新扫描历史；未初始化和旧Worker写入不会被视为新投影已就绪。仅派生缓存保留有界代次，原事实、来源、历史审计保留。

Edge以聚合私有RPC读取最小DTO：总览和状态不把整份季度payload传到Edge；列表、模型有效性与修订在同一SQL快照读取；详情仍完整返回历史与适用依据。新报告期集合来自当前事实，不能因计算投影尚未生成而漏行。数值计算不迁移到API、SQL或浏览器。

前端缓存有会话与版本边界，命中先显示最近确认版本再检查修订，visible与confirmed计时分开。核实状态15秒、主动任务10秒检查只取轻量修订；已知失效立即遮蔽，旧响应丢弃，导航冻结顺序和滚动保留。Auth仍实时服务端校验，令牌刷新只做请求合并。配置、迁移初始化和回退顺序见README查询性能协议章节。
