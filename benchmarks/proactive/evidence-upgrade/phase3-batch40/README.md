# Batch40：诊断与业务授权分离

新增 opt-in `file-finite-policy.v5`，保留 v1–v4 语义。没有策略晋升，也没有新的原生收益实验。

- `before.json` / `before-fixtures`：修改前两项真实入口失败。实际业务动作仍由被拒绝的模型决定；诊断价值缺少独立解释。
- `after-source-v2.json` / `fixtures-source-v2`：规范源码验证，13 项，包括未知结果、取消、查询／业务结果记账失败和学习回滚。
- `after-built-node22.json` / `fixtures-built`：Node 22 构建的同一组 13 项验证。
- `independent-score*.json`：12 个完整案例的独立语义评分；未知结果案例不进入收益比较。
- `recovery-node22.json` / `recovery-node24.json`：每种运行时 99 个状态、4,114 条任务记录逐值相等，原文件不变、无新熵；导出名称 1,263。
- `batch38-score-current.json`：新版审计器重算旧 48 次原生运行，与原评分逐值相同。
- `related-summary.json` / `validation-summary.json`：相关回归和完整证据索引。

`fixtures-source` / `after-source.json` 是首次 11 项通过的未发布 v5 中间产物；之后补充费用口径与两项检查。保留用于追踪，不作为最终恢复格式基准。

完整学习与冻结学习均达成 5/18，费率收益差为 0；后验改善没有被偷偷兑换为业务激活。两次额外诊断在一个固定配对案例中只产生 −0.8 的费用差。局部十对任务反例相对 v4 的 +10.5 来自修正一次业务选择，不证明长期或全成本优势。

下一步是有训练截止点的候选修复、独立后续验收及真实部署归因。回滚见 `docs/evidence-learning-upgrade.md`；旧运行时不能通过删除字段来接管 v5 状态。
