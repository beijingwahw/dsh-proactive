# 第 77 批 · 合成基准反馈与宿主长期记忆

沿 Cordis 的真实入口重复启动插件时，35 项集成检查全部通过，但 Node 发出了退出监听器数量警告。调用栈指向内置基准注册时创建的同步对端记忆。继续沿同一入口检查后，发现内存与全流程基准会把模拟的成功反馈写进宿主长期记忆。在容量为 500 条的先进先出日志中，合成记录还会占用真实业务记录的位置。[注册路径](../src/index.ts) · [基准实现](../src/benchmark/benchmark-engine.ts)

## 同一反例的实测结果

在独立临时宿主里预置一条业务反馈，并发运行一个内存场景、两个全流程场景和一个双节点同步场景；再让一次模型调用晚于基准超时返回。断言检查原始内存、实际写入对象、重新打开的持久库和进程监听器。

| 观测 | 修复前 | 修复后 |
|---|---:|---:|
| 仅注册一次基准新增的退出监听器数 | 1 | 0 |
| 正常基准运行写入宿主的合成反馈 | 6 | 0 |
| 超时后模型返回又写入宿主的合成反馈 | 1 | 0 |
| 两次注册且运行结束后残留的退出监听器 | 2 | 0 |

修复后六条预期的合成写入实际发生在三个独立的临时记忆库，每条均能在对应库读取。宿主已有 500 条真实记录时再次运行同一基准，重开后 500 条内容与顺序全部保留。模型超时后迟到的回调无法打开已经结束的运行存储；进度回调抛错也会释放本次存储。新基准使用从空状态开始的私有数据，其内存读写延迟不可直接与历史上使用宿主已有数据的结果拼接。[可执行反例](../scripts/check-benchmark-evidence-isolation.mjs)

## 历史反馈与失败边界

原始迁移与审计接口保留历史记录。面向业务的最近反馈及成功率统计排除旧版内置基准的确切标记组合，覆盖来源、描述格式、动作、结果及结果原因，保留带业务计划 ID 的记录。测试创建了三条旧格式样本和一条名称相同、结果原因不同的真实反馈。重开后原始视图仍有四条，业务视图只返回真实记录。同类历史记录曾从满日志中挤出的真实数据，需要从另外保存的原始证据恢复。本次没有改写用户的历史存储。[长期记忆实现](../src/memory/long-term-memory.ts)

故障注入还发现，旧实现若在关闭时落盘失败，会残留一个退出监听器，后端关闭调用为零。现在即使落盘失败，监听器也会释放，后端只关闭一次，写入错误仍返回调用方；若关闭也失败，会同时保留两份错误。内存中的原始事实仍可读，磁盘上是否写成须单独对账。

## 复验与回滚

带主加密密钥的宿主使用加密 JSON 时，隔离基准也使用该编解码器，重新打开可读回模拟记录，磁盘上找不到反馈明文。使用 SQLite 的宿主也已单独实测。第 77 批补丁已包含这一修正，已在副本逆向应用并实际重建。修复后的 ESM 以 `4c6e577f` 开头，回滚得到的 ESM 以 `f0337dda` 开头，完整摘要及容量断言见[验证记录](../benchmarks/proactive/evidence-upgrade/phase3-batch77/verification.json)。

```powershell
node node_modules/tsdown/dist/run.mjs src/index.ts --format esm --dts
node scripts/verify-benchmark-wiring.mjs
node --trace-warnings scripts/verify-prospective-plugin.mjs
node --import tsx scripts/verify-query-memory-vertical.mjs
node --import tsx scripts/verify-migration-atomicity.mjs
```

基准十组检查、Cordis 前瞻插件 35 项、记忆查询 30 个用例、迁移原子性 51 项断言均通过。另核对了 TypeScript、公共 ABI、两个历史文件域评分器以及模型适配器。回滚在独立副本逆向应用，复原三份既有文件并移除两份新增代码；重新构建后的 ESM 与第 76 批迁移协议登记的构建逐字节一致。回滚会恢复旧基准的写入路径，适用于隔离复算历史试验。[回滚补丁](../benchmarks/proactive/evidence-upgrade/phase3-batch77/rollback.patch)

```powershell
git apply -R --check --ignore-space-change benchmarks/proactive/evidence-upgrade/phase3-batch77/rollback.patch
```
