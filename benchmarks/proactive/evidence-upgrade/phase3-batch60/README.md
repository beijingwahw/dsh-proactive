# Batch60：批量结果确认与恢复

本轮交付可运行的批量确认接口，沿既有执行与投递账本减少重复持久化，不增加新的学习账本或权限。

- [接口、故障契约、实测与回滚](../../../../docs/file-outcome-batch-delivery.md)
- [修改前反例](before-v2.json)：单条提交基线通过，其余十项因批量能力尚不存在而失败；不称为十个旧生产缺陷。
- [旧构建清理错误反例](cleanup-before.json)：单条确认的原子替换后故障被临时文件清理错误掩盖。
- [源码故障检查](source-v2.json)、[构建 Node 22](built-node22.json)、[构建 Node 24](built-node24.json)
- [原生独立评分 Node 22](native-independent-node22-final.json)、[Node 24](native-independent-node24-final.json)
- [评分器篡改检查 Node 22](score-faults-node22.json)、[Node 24](score-faults-node24.json)
- [验证清单](validation-summary.json)

`before.json` 还含两项测试夹具配置错误（未导出的类、未预留结果查询预算）；修正后的 `before-v2.json` 保留在实现之前。`source-v1.json` 记录清理错误，之后修复才得到 `source-v2.json`。早期报告保留，不覆盖为成功。

以下命令需新的输出路径：

```powershell
node --import tsx scripts/verify-file-outcome-batch.mjs --report .verifier-tmp/new-outcome-batch-source.json
node scripts/verify-file-outcome-batch.mjs --dist --report .verifier-tmp/new-outcome-batch-built.json
node scripts/score-file-outcome-batch-probe.mjs benchmarks/proactive/evidence-upgrade/phase3-batch60/native-delivery-v1 .verifier-tmp/new-outcome-batch-score.json
node scripts/run-file-outcome-batch-score-faults.mjs benchmarks/proactive/evidence-upgrade/phase3-batch60/native-delivery-v1 .verifier-tmp/new-outcome-batch-faults.json
```

原生采集使用 `probe-file-outcome-batch.mjs --prepare <新目录>` 后等待准备成功，再用 `--launch <同目录>`，每个已注册尝试只能启动一次；失败或报告缺失不自动重跑。原目录已完成，不再次启动。计量脚本冻结原、新构建和工作进程；评分可独立重复运行。

本轮只证明限定条件下的状态保持与投递费用变化。没有复现论文、没有证明总体学习优势；整体研究目标继续保持未完成。
