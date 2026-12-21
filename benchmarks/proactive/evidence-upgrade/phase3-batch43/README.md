# batch43：论文方案与信息价值反例

研究结论和原始来源见 [完整复核](../../../../docs/proactive-scheme-review-2026-12-06.md)。本目录是六组固定合成机制反例，不能作为生产策略收益认证。原生 CPU／等待／执行费用未计入研究数值，因此全成本优势为 null。

- `node22/`、`node24/`：固定输入、独立评分和十四种语义篡改检查。两个运行环境的全部输入及评分值相同。
- `validation-summary.json`：逐值交叉验证、215 个生产文件清单与字节保留、历史负结果保持及产物摘要。
- `progress.json`：当前生产边界与后续实施顺序。总体目标尚未完成。

```powershell
node scripts/verify-information-value-review.mjs <new-output-directory>
```

审计器独立于输入生成器，不导入任何生产学习器。它穷举 256 个无关信号策略、六种随机配额次序并重算条件概率；对 WSB 标量特例直接求和似然权重，核对另一实现的递推值。拒绝已有目录及覆盖结果。研究脚本不注册进生产 verify-all，未运行全仓库测试。

代码回滚无需迁移生产状态；停用研究脚本即可。两份被更新文档的原件保留于 `.verifier-tmp/evidence-upgrade-batch52/`。不要删除已有执行事实、旧预测或不利结果。
