# 开发与复现材料

本目录随源码保留当前开发需要的样本、历史协议、关键对照和独立评分输入。历史记录包括失败、未达标及无法识别的结果。仓库中留有某次实验的摘要，不代表该实验在当前版本上重新运行过。

## 从这里开始

| 用途 | 保留的材料 |
| --- | --- |
| 持续学习接口 | [AgentCL 任务、适配器和基线](agentcl/README.md) |
| 两份文件的提前查证 | [第 76 批](proactive/evidence-upgrade/phase3-batch76/)的日历输入、来源目录、抽签表和协议，以及第 72 至 78 批的历史对照。参阅[跨批决策](../docs/shadow-veto.md) |
| 发布审查与结果归因 | [审查样本](proactive/evidence-upgrade/release-review-learning-v1/)、第 95 批输入和第 96 批宿主、结算和恢复用例 |
| 证据覆盖范围 | [第 162 批](proactive/evidence-upgrade/phase3-batch162/)保留覆盖审计所需的 agree 和 shadow 轨迹，涉及四个面板 |
| 预算、等待和主动查证 | [第 179 批](proactive/evidence-upgrade/phase3-batch179/)、[第 180 批](proactive/evidence-upgrade/phase3-batch180/)和[第 181 批](proactive/evidence-upgrade/phase3-batch181/)的输入、规则及运行记录。第 181 批的跨批依赖列在 [freeze.json](proactive/evidence-upgrade/phase3-batch181/freeze.json) 中 |
| 历史回归与审计 | 原始 ABI、分组协议、早期评分脚本读取的完整样本、已登记的压缩输入、[历史审计索引](proactive/objective-completion-audit.json)及其依赖 |

## 复现范围

历史大批量运行的逐步轨迹、重复构建快照、临时工作目录和普通运行日志按需保留在原始采集环境中。部分研究只保留方法、输入、摘要及来源清单。需要整个历史目录或递归检查所有上游版本的独立审计，仍须取得对应的原始归档。遇到缺件应报告缺少证据，不能用新生成的文件替换旧批次并沿用其结果。

在 Windows 上建议使用较短的克隆路径，并为 Git 启用长路径支持。冻结材料按原始字节存储。新增批次请使用独立目录，保留失败记录，归档前检查敏感信息及可再分发范围。
