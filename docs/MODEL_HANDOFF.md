# A股行情研究台模型接手说明

这份材料用于将现有项目交给另一个模型继续维护。完整功能、口径、API和验收要求见[项目需求说明书](PROJECT_REQUIREMENTS.md)。接手目标是按用户下一次具体任务修改现有工程，并保留已形成的数据和交互规则。

## 直接交给下一个模型的提示词

复制以下内容，并将最后的“本次任务”替换为实际工作要求：

```text
你接手一个现有A股行情研究项目，工作目录为：
D:\source\stock\analyse-30\kline30

先阅读：
1. AGENTS.md
2. docs/PROJECT_REQUIREMENTS.md
3. README.md中与本次任务有关的章节
4. 本次任务涉及的实现和tests中的对应测试

这是Python本地HTTP服务加原生HTML/CSS/JavaScript项目，无前端构建。
backend/server.py默认只绑定127.0.0.1:18788。
backend/market_data.py读取通达信，Tushare仅按既有规则提供因子、公告和可选筹码。
Node用于共享指标计算和开发测试，回测主要在JavaScript/Worker本地执行。

开工前执行git status --short。工作区如果存在未提交修改和未跟踪文件，
保留这些开发状态，不要reset、clean、覆盖或回退；只有用户明确要求时才提交。

请在现有工程上修改，不自行重建项目、迁移框架、增加公网服务或接实盘交易。
通达信文件只读；Token仅从后端环境读取，不打印、不写前端或日志。
所有交易时间按北京时间。不得补造K线、价格、成交量、因子或停牌零收益。
个股K线缺少复权因子时明确改为不复权并提示，不能把原价标成复权价。统计和对比仍标不可计算，不混入原价。

每项修改先明确：关联需求编号、用户触发、修改后行为、数据口径、兼容影响。
收益公式按使用场景区分，不能把日内时段、日收益、整段统计、对象过滤、
统一起点对比或策略窗口收益混用。
异步请求只接受当前上下文，任务创建迟到后也要处理取消。
缓存与查询/导出校验源文件、因子、参数和版本；缺失值不是0。
涨跌段统一使用后端cycleContext，形成中段不产生交易信号，
确认之后最早下一基础K线开盘成交；风控和权益按基础K线计算。
回测收盘判断、下一实际开盘执行，末尾不强制平仓。
反向仅互换买卖条件，仍是做多。验证数据不能参与训练选参。

测试优先使用固定时间、临时数据和模拟网络，不主动进行大规模Tushare同步。
按影响范围运行Python/Node回归；布局需真实浏览器检查，jsdom不能证明布局正确。
API或数据语义变化同时更新README和需求说明书。

最终说明：完成行为、关键修改文件、实际验证命令与结果、尚未解决的问题。
不得将历史测试记录说成此次通过，也不要只给计划就结束实际开发任务。

本次任务：
【在这里填写具体功能、故障现象或变更要求；附复现步骤和预期结果】
```

## 最快定位入口

| 问题领域 | 优先文件 |
| --- | --- |
| 服务启动、路由、本机限制、静态脚本 | `backend/server.py`, `start.ps1`, `tests/test_server_startup.py` |
| 行情聚合、前收、长历史、复权 | `backend/market_data.py`, `backend/factor_policy.py`, `backend/factor_cache.py`, `backend/factor_sync.py` |
| 涨跌段与确认时序 | `backend/cycle_periods.py`, `tests/test_cycle_periods.py`, `tests/trading_cycles.test.cjs` |
| 图表、九副图、参数与快捷键 | `frontend/app.js`, `frontend/chart-indicators.js`, `frontend/indicator-parameters.js`, `frontend/styles.css` |
| 全市场/区间统计 | `backend/market_stats.py`, `backend/period_stats.py`, `frontend/market-stats.js`, `frontend/period-stats.js` |
| 指标/行业统计和图表统计标记 | `backend/indicator_stats.py`, `backend/industry_breadth.py`, `frontend/indicator-stats-core.js`, `frontend/chart-statistics-markers.js` |
| 对象对比、未来列、固定日期过滤 | `backend/stock_comparison.py`, `backend/comparison_filter.py`, `frontend/stock-comparison.js`, `frontend/comparison-filter.js` |
| 参考指数、分段、最佳参数 | `backend/board_indices.py`, `backend/segment_search.py`, `frontend/chart-markers.js`, `frontend/segment-search.js` |
| 公告和人工纠正 | `backend/stock_events.py`, `frontend/stock-event-markers.js`，人工数据在`.data/` |
| 策略、风控、窗口收益、候选 | `frontend/trading-engine.js`, `frontend/trading-system.js`, `frontend/trading-worker.js`, `frontend/trading-chart-review.js` |
| 请求取消、研究方案、导出 | `frontend/request-client.js`, `frontend/research-tools.js`, `backend/csv_exports.py`, `frontend/exports.js` |

## 启动和验证

从项目根目录运行，先检查当前Python/Node版本和已启动服务，避免重复占用端口：

```powershell
python --version
node --version
git status --short
python -m pip install -r requirements.txt
python backend/server.py
```

已有环境变量可直接使用。`TDX_HOME`指定通达信目录，`TUSHARE_TOKEN`或`TS_TOKEN`只在后端配置。只读不复权行情不需要Token；缺Node会影响指标统计。不要将真实Token复制到接手材料中。

```powershell
npm ci --ignore-scripts --no-audit --no-fund
python -m unittest discover -s tests -v
npm test
```

纯文档任务不用启动行情或联网。代码任务按需要运行针对性测试与全量回归。真实数据和外部权限的验收单独注明条件；不能把环境缺数据解释为算法已经正确。

## 交付检查

1. 用户本次任务已落实为可检查的行为变化。
2. 原有未提交修改完整保留，改动范围可区分。
3. 对应需求和AC验收场景已验证，缺失与边界情况有依据。
4. 迟到响应、快照失效、跨年及复权锚点按影响范围检查。
5. 新静态脚本已注册服务路由；需要时重启并验证本机健康接口。
6. 文档和数据语义同步，最终答复给出实际验证结果及必要限制。

若用户没有指定新的开发任务，应先等待具体工作要求；本文不授权对项目做全面重构或自动开发待确认扩展。
