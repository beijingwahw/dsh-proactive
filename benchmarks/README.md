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

## 历史实验归档

[历史实验下载页](https://github.com/beijingwahw/dsh-proactive/releases/tag/evidence-archive-73cc13c)以 [`73cc13c`](https://github.com/beijingwahw/dsh-proactive/tree/73cc13c4bcd69e57b3963e8ceef90b77e6167b32) 为底本，补充 36,791 个文件，分为 30 个 ZIP，合计约 6.61 GB。归档保留原始字节。普通开发无需下载这些包。

1. 从[批次索引](https://github.com/beijingwahw/dsh-proactive/releases/download/evidence-archive-73cc13c/evidence-batches.tsv)查找第三阶段批号。第二列是该批的补充包，第三列列出该批 `binding.json` 和 `freeze.json` 直接引用的其他补充包。第四列统计这些清单直接引用的本地忽略文件中有多少未归档。索引只列直接引用。回放脚本、上游清单和旧版环境可能引入更多依赖。
2. 下载所需的包和 [SHA256SUMS.txt](https://github.com/beijingwahw/dsh-proactive/releases/download/evidence-archive-73cc13c/SHA256SUMS.txt)，先核对文件名和 SHA-256。校验表自身的 SHA-256 为 `8e0410402d8bfb7a6196153ccaf49685a90020045d39564778005a4b644409a5`。也可用[包清单](https://github.com/beijingwahw/dsh-proactive/releases/download/evidence-archive-73cc13c/evidence-packages.json)读取字节数、批次及依赖。
3. 在短路径下为底本建立独立副本。ZIP 已保留仓库相对路径，解压到副本根目录，遇到同名文件先停止并比较。用[逐文件清单](https://github.com/beijingwahw/dsh-proactive/releases/download/evidence-archive-73cc13c/evidence-files.tsv)核对原始路径、字节数和 SHA-256。保留内层压缩格式，按各批的原始说明读取。归档内的历史代码只供复查。

| 目标 | 建议先取的 ZIP |
| --- | --- |
| 第 95 批原始与跟进运行 | `evidence-069-095.zip` 和 `evidence-replay.zip`。后者包含第 93 批的 `recording.zip` |
| 第 97 至 104 批结算、恢复与修正前记录 | `evidence-097-105.zip`、`evidence-ledgers.zip` 和 `evidence-prior-code.zip`。账本只含历史实验记录，部分原始输入包含公开 npm 包作者及维护者元数据 |
| 第 162 批跨批对照 | `evidence-142-147.zip`、`evidence-159-160.zip` 和 `evidence-161-162.zip`，覆盖本批清单直接引用的 117 个补充文件 |
| 第 173 至 177 批查证时机、购买与归因 | `evidence-173-177.zip`，包含第 175 批 432 份原生及对照记录和第 176 批的 `coalitions.jsonl.gz` |
| 早期回放与源码变化 | `evidence-001-063.zip`、`evidence-earlier-sources.zip` 和 `evidence-replay-extra.zip`。早期材料为选集，旧版构建和辅助脚本保留原来的 `.verifier-tmp/` 路径 |

## 复现范围

批号范围只表示包的分组，具体内容以逐文件清单为准。归档覆盖 127 份已跟踪的 `binding.json` 和 `freeze.json` 中可直接匹配到的 23,673 个本地忽略文件。历史材料另含部分失败与未达标记录。重复快照、临时工作目录、普通运行日志和带有本机用户路径的文件未整体收录。字节校验只说明材料与归档相符。没有重新运行实验、重新评分或据此晋升策略。缺失上游证据时应报告缺件，不能用新生成的文件替换旧批次并沿用其结果。

在 Windows 上建议使用较短的克隆路径，并为 Git 启用长路径支持。冻结材料按原始字节存储。新增批次请使用独立目录，保留失败记录，归档前检查敏感信息及可再分发范围。
