# 首轮正确性反例记录

本页固定能暴露本轮缺陷的最小语义反例。这里只记录输入、应保持的状态和修复位置。当前工作按要求没有运行测试、构建或业务采集，因此这些反例仍待受控验证。

## 远端取消回执与迟到完成回调

1. `OperationLedger.begin` 创建 `in-flight` 尝试。
2. 取消适配器返回 `not-executed` 且 `terminal=true`。
3. 取消回执落盘后，旧执行线程迟到返回 `outcome-unknown`，再迟到返回 `tool-completed`。

取消回执应留下 `noEffectConfirmed` 和 `not-executed` 尝试。未知回调不能抹掉该事实。若远端随后确实给出完成证据，状态可以升级为 `tool-completed`，系统不能把取消证明重新降级成未知。

实现位置是 [`operation-ledger.ts`](../src/runtime/operation-ledger.ts)。

## 拒绝批次与事件去重

1. 学习批次检查点已保存 `received` 事件身份。
2. 新事件使探针退化，批次回滚并裁剪日志。
3. 同一事件再次从持久化 outbox 投递。

回滚恢复模型、校准与成本画像。已经判退的事件身份仍须保留，否则同一条投递可以绕过拒批决定。重投同一事件不得更新模型，复用身份但内容冲突时必须拒绝。

实现位置是 [`plasticity/loop.ts`](../src/plasticity/loop.ts)。

## PBVI 的负奖励后继

设上一轮唯一后继 α 向量为 `[-2]`，当前观测的未归一化后验为 `[1]`，即时奖励为 `0`。真实后继项是 `-2`。若把 `max α·τ` 初始化为 `0`，会错误得到 `0`，抬高负收益并破坏有限视界下界。现在只有零轮 `Γ₀` 使用零值，已有 α 集必须保留其符号。

实现位置是 [`pomdp-planning.ts`](../src/core/pomdp-planning.ts)。同文件还把 `alphaVectorVI` 和 `beliefTreeEvaluate` 的视界校验收紧为安全整数，并拒绝非法 `maxIter`。

## 检查预算倒置

`maskReads > retainReads` 会产生负检查成本，令未获得任何证据的初始下界被错误抬高。`InspectionReview` 与 `InspectionStopping` 现在都拒绝该输入。

实现位置是 [`file-inspection-review.ts`](../src/runtime/file-inspection-review.ts) 与 [`file-inspection-stopping.ts`](../src/runtime/file-inspection-stopping.ts)。

## 仍未宣称的内容

这些修改没有证明远端动作恰好执行一次，也没有证明主动观测在真实任务上提高净收益。发布入口仍指向尚未重新生成的 `dist`，受控构建和独立评分完成前不应晋升策略。

## 结局证据不得互相冒充

同一原始决策可以出现 `not-executed`、`tool-completed`、`capability-failure`、
`infrastructure-failure`、`result-missing`、`outcome-unknown` 或
`human-confirmed`。这些类别必须沿收据原样保存。`outcome-unknown`、
`result-missing`、`not-executed`、`human-confirmed` 和未分类的
`tool-failed` 不会被送入能力后验或校准器，`verified-goal` 才能进入策略固化。
因此 defer、dismiss、ask-user、Promise resolve 或工具返回成功都不会自动成为
长期策略收益。

实现位置是 [`plasticity/loop.ts`](../src/plasticity/loop.ts) 与
[`plasticity/consolidation.ts`](../src/plasticity/consolidation.ts)。

## 学习回滚不抹掉事实

如果批次只因探针退化而拒绝，学习后缀会回到批前检查点，但同一窗口已经收到的
未知、缺失、未执行或人工确认事件仍会以新的链位置保留。这样恢复可以继续处理
未结算事实，而不会把“系统曾经不知道结果”改写成“从未发生过记录”。
