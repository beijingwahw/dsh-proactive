# 动作效果与持续学习研究验证

本轮比较近期原始论文并增加七项独立机制诊断。[研究结论及下一步](../../../../docs/proactive-action-learning-review-2026-12-06.md)。

- `sources.json`：七项主要来源的版本、证据类型、阅读范围及采用边界；两项仅摘要筛选单列。
- `mechanism-v2-node22.json`、`mechanism-v2-node24.json`：最终七项诊断，完整数值逐值相同。较早的 `mechanism-node*.json` 保留最初五项结果。
- `baseline.json`：本轮开始时的 224 个生产相关文件，以及 batch50 测试脚本与现有结果的哈希。
- `validation-summary.json`：数值验证、既有文件未改动验证和交付文件清单。
- `progress.json`：保留 batch50 未完成事项、下一步计划及撤回方式。

诊断是已知有限世界上的精确枚举，包含负收益、支持域不足、未知概率、虚构结果和时间失效情形。没有模型调用或业务操作，也没有建立生产学习优势。评分依据固定任务和原始结果，不接受代理自报分数。

重跑时提供新的输出路径，脚本不会覆盖已有记录：

```powershell
node scripts/run-action-identification-review.mjs <new-output.json>
```

batch50 的 12 项源码回归是先前工作，本轮未将其冒充新跑的构建或全仓测试。其后继程序、预算与历史恢复验收仍需完成。撤回本轮研究不应删除旧执行事实或覆盖 batch50 改动。
