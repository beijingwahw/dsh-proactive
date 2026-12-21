# batch61：分支成本预测与原始凭据

范围和回滚见 [设计说明](../../../../docs/file-finite-process-cost.md)。新增版本显式启用，旧版本语义保留。成本为声明的合成估计，文件操作为真实执行；未测量或宣称本轮原生性能改善。

- [before.json](before.json)：八项前置反例失败，暴露缺少分支预测能力。
- [source-v1.json](source-v1.json) 至 [source-v5.json](source-v5.json)：保留审计适配未接通、测试复制函数、运行目录／操作身份和打乱反馈配置等修正过程。
- [source-v6.json](source-v6.json)：最终 11 项源码检查，包括五种学习控制、实际发布运行和过期恢复。
- [built-node22-v2.json](built-node22-v2.json)、[built-node24-v2.json](built-node24-v2.json)：两种 Node 运行时的最终 11 项构建产物检查。
- [related-summary.json](related-summary.json)：17 个相关脚本的 206 项检查。
- [validation-summary.json](validation-summary.json)：最终恢复计数、变更范围与界限。

本轮没有把流程返回成功当作目标达成。新运行执行后按真实文件与原始预测重算；代价预测与实付 tariff 分别记录。伪造的收费和预测合计即使相互一致，也被独立重算拒绝。

总研究目标继续进行；有效缓存、多条独立时间流、实际模型参与及匹配全预算下的净收益比较尚待完成。
