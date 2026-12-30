# 06｜SEG（M0–M3）与 Workflow（W0–W3）双主线实施计划（V1.0）

| 文档属性 | 计划规格 |
|---|---|
| 文档编号 | `SEG-06` |
| 权威层级 | **L3 工程实施与分阶段验证计划（V1.0 定稿 · 零 MCP 纯 CLI 旁路插件版）** |
| 关联基线 | [00 总览](../README.md) · [01 实证评估](../research/01-empirical-evidence-and-assessment-v1.0.md) · [02 SEG PRD](../prd/02-seg-prd-v1.0.md) · [03 技术架构](../design/03-seg-technical-architecture-v1.0.md) · [04 机器契约](../design/04-seg-contracts-and-schemas-v1.0.md) · [05 Workflow 协同](../design/05-workflow-delivery-alignment-v1.0.md) · [07 评测规范](./07-benchmark-and-promotion-v1.0.md) |
| 实施铁律 | **零 MCP 纯 CLI 插件 M0 首日成形** · **100% 旁路 `Exit 0` 不阻塞业务 PR** · **Shift-Left 形式化 `VerifyTree` 静态剪枝 + 宿主/Code Review LLM 兜底** · **只给收敛方案蓝图不改代码，预留商业化 `playbook_id` 槽位** |

---

## 1. 实施总则与既有基建收敛策略

1. **零 MCP 极简插件从 M0 同步交付**：不开发 MCP Server；M0 直接交付零外部模型依赖的 `seg` CLI + 3 个 `<= 400 B` 超薄 Skill（`seg-preflight`、`seg-dev-guard`、`seg-review-lens`，常驻描述仅 `293 B`）+ 非阻塞 Git Hooks 壳，任意 Agent 开箱即调。
2. **对外绝对旁路（`Exit 0`），对内严格自检（`--strict-self-check`）**：面向业务分支与业务 PR 恒返 `Exit 0`；引擎自身 CI 通过 `seg self-test --strict-self-check` 强制校验 `#235/#239/#244/#245` 5 类破坏性输入必置 `analysis_status: "input_error"`，绝不伪造 `clean`。
3. **LoopX-free 独立运行，仅保留显式 legacy receipt 适配**：默认不依赖 LoopX 包、私有 `verify-tree` 环境或 external-pack；只有 `packages/infra/src/native/receipt-v0.ts` 可读取既有 `.loopx/anti_entropy_receipt.json` 收据。生产 manifest、core/app/surfaces 源码由架构守卫检查，历史研究文档不受此限制。
4. **实测人日动态校准工期**：废除死板的“10 天全包”承诺与 `400 LOC` 切片下限；以首个真实队列时间切片（SEG）与首个真实 Feature 输入链（Workflow）的实测耗时校准后续人日，单独分列等待外部权限和留出样本采集的日历时间。

---

## 2. 主线一：SEG 旁路插件实施路线（M0–M3）

### 2.1 SEG 独立验收集（Q1–Q6，无 Workflow / 无 API Key 独立可跑）

| 用例 | 覆盖需求 | 试验构造 | 可复核验收期望 |
|---|---|---|---|
| **Q1** | G1 / 输入自卫 | 同一 `HEAD` 两份不同暂存区；`core/{a=>b}` 重命名；同 PR 改 `.seg/` 与业务码；删 `.seg/`、未知 `schema_version`、父目录 symlink 逃逸、显式 OID 绑定错误、PR base/head 补取后与 API 不一致及 fetch 失败；另构造本地新 `HEAD` 与 dirty worktree 审远端 PR | 内容树 ID 互异；旧新路径均受检；策略仅取 `config_base_oid`；破坏例 100% 输出 `analysis_status: "input_error"`（自测非零，业务调用仍 `Exit 0`）；合法远端 PR 不要求本地 HEAD/清洁度，原仓 refs、`FETCH_HEAD`、对象与工作树不变 |
| **Q2** | G2 / G3 | Shift-Left 无代码意图预检 + 按 `as_of` 分时回放 `loopx` `#12359` 出现前、受阻期（`>256KiB` 配额不对称）、28h 后第二波（`#12465–#12475`）与底座就绪期 | `< 200 ms` 给出非阻塞在途底座路标；7 处 `_is_reparse_point` / `0x400` 克隆被自底向上**折叠为 1 条 L0 顶层根因** + 只读 `remediation_blueprint` |
| **Q3** | G2 / G3 | 构造同文件真并发正交修复（`#12462` 类）、关联折叠基线（`#12343` 类）、混合 PR、Worktree 与远端 PR 同 head 重复、以及分页截断队列 | 正交独立修复 100% 写入 `preserve[]` 零误伤；同 head 只计一次；截断显式标 `coverage: partial` |
| **Q4** | G4 | 纯 TS 轻量形式化求解器测试：分层逆向依赖、`#245` `sh('gh',...)` 旁路、`#83/#124/#136` 单路径绕过、`#62→#131` 漏扫 `bin/` 分母、`#12359` 读写常量不对称、`#236/#246` 文档/CLI 死链、运行态/Token 入库 | `< 50 ms` 吐出精确形式化最小反例路径（`formal_counterexample`）；干净子树在 `VerifyTree` 中被剪枝跳过；工作树 `0` 污染 |
| **Q5** | G5 | 构造 `agent-lark-ui #56` 级扩围输出高优偏离预警 + 灰区 `ambiguous_obligations`（`<= 10 KB`）；构造 `#11639` 类跨栈净删 12 旧模块触发底座收敛豁免；测试 Code Review 调用 `seg review-lens` + `seg verify-citations` 完整交互闭环 | `#11639` 零误报；`ambiguous_obligations <= 10 KB`；幻觉锚点 100% 被 `verify-citations` 拦截；`commercial_playbook_slot` 固定为只读 `blueprint_only_no_code_mutation` |
| **Q6** | G6 | 离线断网、单算子异常、清空本地缓存、`seg plugin install` 多宿主安装、单规则 1 分钟降级回 `shadow` | 异常隔离不崩全局；缓存可无损重建；常驻描述 `<= 500 B`（实测 `293 B`）；全程不修改任何业务源码文件 |

### 2.2 SEG 分阶段切片路线（M0–M3）

```mermaid
flowchart LR
  M0["M0 · 零 MCP CLI 插件壳 + 三元组快照\n+ 轻量形式化 VerifyTree + 根因折叠蓝图"] ==> M1["M1 · 实时队列聚类 + 在途底座路标\n+ Code Review 评论融合交互闭环"]
  M1 ==> M2["M2 · Level-B 精确引用 + 跨端词表对称\n+ 阈值聚合架构收敛方案单"]
  M2 ==> M3["M3 · 分层准入稳态运营 + 商业化\nPlaybook 接口标准化沉淀"]
```

| 阶段 | 核心交付切片 | 准出质量门 |
|---|---|---|
| **M0 · 极简 CLI 插件底座与形式化 `VerifyTree`** | **Slice 0.1**：自举守卫、5 类输入自卫回归、三元组不可变快照读取器、Base-Trusted 配置与 Draft 2020-12 Schema 校验器；<br>**Slice 0.2**：纯 TS 轻量形式化图/单调性求解器（分层无环、必经网关、扫描分母、契约常量对称，`< 50 ms`）+ `L0→L2` `EntropyVerifyTree` 剪枝执行器 + 文档死链/污染扫描；<br>**Slice 0.3**：Tree-sitter AST MinHash 克隆指纹、自底向上顶层根因折叠器、只读 `remediation_blueprint` 生成器、`seg` CLI + 3 个 `<= 400 B` Skills（`seg plugin install`） | `Q1`、`Q4`、`Q6` 全过；`Q2`/`Q3`/`Q5` 离线夹具可复跑；暖增量 P95 `<= 500 ms`（形式化求解 `<= 50 ms`）；剥离 `telemetry` 后逐字节恒等；业务路径 100% `Exit 0` |
| **M1 · 跨 PR 队列与 Code Review 交互闭环** | **Slice 1.1**：GitHub Open PR ETag 只读同步 + 本机多 Worktree 同 head 去重 + 原生 `loopx_anti_entropy_receipt_v0` 探测消费；<br>**Slice 1.2**：非传递队列图、独立修复 `preserve[]` 剥离、`seg preflight` 200ms 事前路标；<br>**Slice 1.3**：**`seg review-lens` + `seg verify-citations` 与 Code Review Agent 联调闭环**（融入你提供的 PR 评论区交互案例，输出折叠顶层根因与收敛思路卡片） | `Q2`、`Q3`、`Q5` 在 `loopx` 与 `agent-lark-ui` Shadow 跑通；50 PR 缓存聚类 P95 `<= 3 s`；独立修复保护率 `100%`；PR 评论区反馈信噪比经维护者验收通过 |
| **M2 · 精度深化与阈值收敛单** | **Slice 2.1**：按实测缺口接入池化 TS/Python Level-B 精确引用与跨语言枚举对称审计（可选预留 `SmtOraclePort`）；<br>**Slice 2.2**：`seg digest build` 跨 PR 阈值聚合自动生成「顶层架构收敛方案单」；宿主 Agent 盲法消融（验证 `293 B` 插件常驻零降分） | 现代 TS 解构 `0` 误判；相对 M1 在留出集有可复核净增益；无增益重模块直接停用 |
| **M3 · 分层准入与商业化槽位沉淀** | **Slice 3.1**：按 [07 评测规范](./07-benchmark-and-promotion-v1.0.md) 将高信噪比规则晋升至 `advisory_review` / `convergence_digest` 并演练 1 分钟降级；<br>**Slice 3.2**：盘点三仓高频 `phenomenon_signature`，标准化沉淀 `commercial_playbook_slot` 目录规范（为后续商业版自动化处理工具铺路） | 连续 2 个观察窗口推翻率 `< 10%`；零业务 PR 阻塞事故；形成首批高频熵增现象蓝图库 |

---

## 3. 主线二：Workflow 交付质量实施路线（W0–W3，在 `loopx-workflow` 仓独立推进）

与 SEG M0–M3 并行独立推进、互不阻塞（详规见 [05 Workflow 协同规范](../design/05-workflow-delivery-alignment-v1.0.md)）：
- **W0**：模糊需求正反例对齐 + `status`/`close` 共用按 AC 只读投影（`workflow_delivery_view_v1`），复跑 `T1`/`T2`/`A1`–`A3`；
- **W1**：修复任务强制附真实故障复现、隔离 CLI 真实路径与失败读回、原生 UUID Goal 校验（`A4`/`A5`/`T3`–`T7`）；
- **W2**：集成终验重放、接手演练、拒收归因与 `04-contract.md` 按切片投影防 493 KB 膨胀；
- **W3**：评估首轮可接受率与返工变化，淘汰旧重复文本裁决逻辑。
