# 后继程序编译与追加注册

[来源、数值、恢复和回滚契约](../../../../docs/file-finite-generations.md)。

- 原始反例：`before-semantic.json`、`before-registration-counterexample.json`。
- 最终回归：`after-source-v3.json`、`after-built-node22-v3.json`，各 14 项。旧的 initial、v2 结果保留。
- 数值原始输入和后继谱系：`fixtures-source-v3`、`fixtures-built-node22-v3`。
- 恢复：`historical-recovery-node*.json`、`generation-recovery-node*.json`。
- 关联验证：`related-summary.json`。
- 原生采集：`native-generations-v1` 及相邻预算、协议、启动记录。此采集失败，未重新启动。
- 原生日程修正：`native-preflight-node*.json`；启动失败独立核对：`native-start-failure-audit.json`。
- 最终检查与未完成事项：`validation-summary.json`、`progress.json`。

源码回归使用 `node --import tsx scripts/verify-file-finite-generations.mjs --fixtures <new-root> --report <new-report>`；构建产物在 Node 22 使用同命令加 `--dist`。新输出路径不得覆盖旧证据。

日程预检使用 `node --import tsx scripts/run-file-generation-native.mjs --preflight <new-report>`。它不执行业务，也不授权重试失败的采集。

独立参考由 `scripts/lib/finite-generation-reference.mjs` 从选中原始字节重算。回归通过不等于原生全费用验收完成；本批不声明策略收益优势或自动晋升。
