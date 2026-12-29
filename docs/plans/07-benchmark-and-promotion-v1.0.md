# 07｜独立评测、三仓基准与分层准入规范（V1.0）

| 文档属性 | 规范定义 |
|---|---|
| 文档编号 | `SEG-07` |
| 权威层级 | **L3 独立验证与高信噪比准入协议（V1.0 定稿）** |
| 关联基线 | [00 总览](../README.md) · [01 实证评估](../research/01-empirical-evidence-and-assessment-v1.0.md) · [02 SEG PRD](../prd/02-seg-prd-v1.0.md) · [04 机器契约](../design/04-seg-contracts-and-schemas-v1.0.md) · [05 Workflow 协同](../design/05-workflow-delivery-alignment-v1.0.md) · [06 实施计划](./06-seg-implementation-plan-v1.0.md) |
| 核心原则 | **双主线独立评测** · **样本仓外物理隔离** · **按证据类型分层准入（从静默 `shadow` 晋升至 Code Review 评论推送 `advisory_review` / 阈值收敛单 `convergence_digest`）** · **历史回放 `actual_rework_avoided = 0`** |

---

## 1. 独立性与防过拟合四条铁律

1. **物理仓外隔离**：留出盲测集（Hold-out Set）与 Ground Truth 标签存放于引擎代码库之外；`scripts/seg-arch-guard.mjs` 禁止引擎生产源码硬编码任何样本 PR 编号（如 `12359`、`12462`、`56`）。
2. **标注与研发分离**：SEG 规则/求解器开发者不得担任留出集标注员或仲裁人。
3. **先冻结标签与阈值，后运行评估**：正式评测前锁死 `label_panel_hash`；单人标注或顺序违规强制标为 `non_final_calibration_only`，不得用于晋升可见推送。
4. **回放与实时分账**：历史回放中 `actual_rework_avoided` 恒记为 `0`；真实收敛收益仅在实时试点中按“旁路路标/Code Review 根因蓝图/阈值收敛单 → 实际复用底座或立项消除重复”的完整证据链计量，且不与 Workflow 返工重复计账。

可执行 manifest 对正式外部评测要求顶层 `threshold_set_hash`，其值必须等于本规范固定阈值集的稳定 JSON SHA-256；可选 `thresholds` 若出现也必须逐项一致。`annotator_count` 为顶层正整数，仅 1 人时状态强制为 `non_final_calibration_only`；至少 2 人且三项独立性 attestation 齐全才可成为 `attested`。规则晋升输入在 `attestations` 内使用同一 `annotator_count` 约束。顺序违规直接作为 `evaluation_order_mismatch` 输入错误拒绝，不能生成可晋升报告。每条 preserve 预测必须显式提供 `status=preserved|erased|missed`；若同时提供 `erased`/`missed` 布尔字段，其类型和真值必须与 `status` 一致，缺失、非法或冲突均按 `invalid_preserve_status` 拒绝。

---

## 2. 双主线独立实验设计

### 2.1 实验一：SEG 旁路反熵与根因折叠质量评测（Feature 接受率不参与 SEG 准出）

1. **静态 `VerifyTree` 剪枝与折叠信噪比**：评估 `L0 → L2` 干净节点剪枝率、多条同源底层症状向 `L0/L1` 顶层架构根因（`root_causes[]`）的折叠准确率（防止 15 条碎警告刷屏），以及 `remediation_blueprint` 经维护者盲评的可执行性。
2. **队列协调与架构收敛效应**：对比静默 `shadow` 与开启 `seg preflight` + Code Review `seg review-lens` 窗口内，同类能力重复建设率、新增架构旁路/非权威决策点密度、扫描分母完备率及收敛工时净收益（扣除规则维护与误报处理时间）。

### 2.2 实验二：Workflow 独立交付评测（在 `loopx-workflow` 仓执行）

对比 W-对照与 W-改进在独立 Feature 任务族上的**首轮可接受率**、认领到首次接受中位/P95 耗时、14 天同因返修率与接手修改成本，永久保留验收人首次原判。

---

## 3. 三仓实证校准样本池（回归集 vs 独立留出集 30% / 70% 隔离）

> 下表已公开案例仅用于开发回归集；正式晋升评测另采未披露独立任务族作留出集。

| 样本队列 | 回归基准样本（经一手核验） | 重点检验机制 | 必须 100% 保护的困难负样本（误伤/误抹独立修复 = `0`） |
|---|---|---|---|
| **Cohort A：`loopx` 克隆洪峰与分时底座簇** | 15 笔同模板克隆（`#12345`–`#12361`, `#12461`，`+5,446/-734`，7 份 `_is_reparse_point`/`0x400`）；底座 `#12359`（P2 `>256KiB` 自读写配额不对称）；28h 后 5 笔（`#12465`–`#12475`） | 分时 `as_of` 队列、AST LSH 克隆折叠至 L0 顶层单源缺失根因、形式化契约配额对称不变量 | **`#12462`**（真并发原子替换 + 类型化重试）、**`#12343`**（关联折叠基线）、`#12359` 本身（识别为受阻底座而非冗余点修） |
| **Cohort B：`loopx` 跨栈双实现、旁路与 LOC 悖论** | `#11602`（平行 `lark-foundation/`）、`#11557`（影子逻辑）、`#11438`（104 分钟回滚）、`steward-*.ts`（12,585 行旁路）、`js_reference.py`（17/17 误判） | 跨表面监控、底座收敛豁免、`ambiguous_obligations <= 10 KB` 交宿主 LLM 消歧 | **`#11639`**（净增 `+3,813` > `#11602` 的 `+3,650`，物理删 12 旧模块完成收敛）、`#10889`、`#11725`、`#11582` |
| **Cohort C：`agent-lark-ui` 扩围偏离、漏扫与高频撞车** | **`#56`**（31 commits / `+11,513` 行 / 28 轮 / `\$206.67`）；`≥18` 笔横切重复（`#76/#123/#135/#141`）；seam 重拆（`#85/#86/#140`、`#88/#125/#141`）；48h 87 PR 冲突；`#62→#131` 漏扫 `bin/`；状态机单路径绕过（`#83/#124/#136`） | 形式化扫描分母完备律、必经网关可达性不变量、PR 目标偏离/扩围预警、阈值聚合收敛单 | 合法多端适配变体（`Allowed Variant`）、高安全边界新增校验 |
| **Cohort D：`loopx-workflow` 输入自卫、文档漂移与勘误集** | **`#245`**（5 类缺基线 fail-open + `sh('gh',...)` 旁路）；`#235`（远端 PR head vs 本地 HEAD）；`#239`（未知 `schema_version`）；`#244`（symlink 逃逸）；`#236/#246`（HeyDeer 19.6% 文档漂移）；`#58` 修复前手工锁 | 5 类输入自卫置 `input_error`、必经适配器不变量、E10 机械文档死链反查 | **`#58` 修复差量本身**（严禁误标正例）、`ADR-0035` 合规瘦身、`ADR-0036` UUID 对齐、`#164`（仅设计回归） |

---

## 4. 按证据类型分层晋升可见推送（防评论疲劳与误报噪音）

虽然 SEG **100% 旁路 `Exit 0` 不阻塞业务 PR**，但为了严防低质量告警污染 Code Review 评论区导致团队麻木，任何规则从静默 `shadow` 晋升至可见推送（`advisory_review` / `convergence_digest`）必须通过对应证据通道：

| 证据通道 | 适用规则类型 | 晋升可见推送（Code Review 评论区 / 阈值收敛单）准入要求 |
|---|---|---|
| **通道 1：形式化图与集合不变量** | `arch.forbidden-layer-import`、`arch.pure-layer-io-import`、`arch.adapter-bypass-surface`、`gov.coverage-denominator-gap`、`vocab.contract-symmetry-broken`、`gov.policy-or-baseline-mutation`、`pollute.runtime-or-secret-tracked` | ① 形式化谓词在限定图空间无歧义且 100% 输出最短反例路径；② 通过全部 5 类输入自卫与合法变体回归；③ 真实仓 `shadow` 验证阴性/困难负例误报 = **`0`** |
| **通道 2：经验确定性扫描规则** | `prose.dead-code-or-spec-reference`、`vocab.cross-runtime-twin-drift`、`budget.pr-scope-circuit-breaker`、`ratchet.*`、`retire.*` | 按预登记目标误差估算独立留出样本置信上界（如零误报下 `n=59` 对应单侧 95% FPR 上界 `< 5%`）；单规则 Finding 精确率 `>= 92%`、PR 精确率 `>= 90%`、FPR `< 5%` |
| **通道 3：克隆聚类、根因折叠与宿主语义兜底** | `cluster.boilerplate-clone-wave`、顶层 `root_causes` 折叠建议与 `remediation_blueprint` | 留出集关系与根因折叠准确率 **`>= 85%`** 进入小范围 Code Review 评论试点，**`>= 90%`** 才允许全仓推广；`CitationVerifier` 锚点物理真实率 **`100%`**；正交独立修复（`preserve[]`）漏保/误抹数 = **`0`** |

---

## 5. 性能 SLA 与线上信噪比自动撤退

- **性能与零常驻税 SLA**：形式化图求解 P95 **`<= 50 ms`**；本地 `VerifyTree` 暖增量 P95 **`<= 500 ms`**（冷 `<= 3.0 s`）；`seg preflight` 事前路标 P95 **`<= 200 ms`**；50 PR 缓存快照聚类 P95 **`<= 3.0 s`**；SEG CLI 自身模型 Token 恒为 **`0`**；宿主常驻 Skill 描述 **`<= 500 B`**（实测 `293 B`）。
- **信噪比自动撤退**：每条可见规则在 Code Review / 收敛单中追踪维护者采纳与驳回率；任一观察窗口误报推翻率 **`> 15%`** 自动退回静默 `shadow` 重新校准，确保 PR 评论区永远只出现高价值、治本级的顶层架构洞察。
