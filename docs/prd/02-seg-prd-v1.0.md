# 02｜SEG（Software Evolution Guard）产品需求文档（V1.0）

| 文档属性 | 内容 |
|---|---|
| 文档编号 | `SEG-02` |
| 权威层级 | **L1 产品权威基线（V1.0 定稿 · 吸收 `/grill-me` 六项产品决策）** |
| 产品名称 | Software Evolution Guard（SEG，协议前缀 `seg_*` / `@seg/*`） |
| 产品定位 | **零 MCP 通用 Agent 反熵插件**：基于 **Shift-Left + 轻量级形式化验证 `VerifyTree` + 宿主 LLM 语义兜底**，默认 **100% 旁路不阻塞业务 PR**，自顶向下折叠顶层架构根因并输出解决方案思路的软件演化治理引擎 |
| 产品形态 | **纯 CLI JSON 内核（`seg`）+ 超薄 Skills（`<= 400 B`）+ Git Hooks / Code Review 调用壳**（任意 Agent 零门槛调用，常驻上下文 `~300 B`） |
| 商业化边界 | **开源/基础插件层只诊断归因并提供解决方案与收敛思路（绝不自动改代码）**；标准化沉淀熵增现象指纹与 `playbook_id` 槽位，后续将具体熵增现象的多维处理工具沉淀为**商业产品** |
| 配套文档 | [00 总览](../README.md) · [01 实证评估](../research/01-empirical-evidence-and-assessment-v1.0.md) · [03 技术架构](../design/03-seg-technical-architecture-v1.0.md) · [04 机器契约](../design/04-seg-contracts-and-schemas-v1.0.md) · [05 Workflow 协同](../design/05-workflow-delivery-alignment-v1.0.md) · [06 实施计划](../plans/06-seg-implementation-plan-v1.0.md) · [07 评测与准入](../plans/07-benchmark-and-promotion-v1.0.md) |

> **单一事实源声明**：本文定义产品初衷、职责边界、运行姿态与核心需求；所有机器协议、JSON Schema、形式化不变量配置与规则字典统一以 [04 机器契约规范](../design/04-seg-contracts-and-schemas-v1.0.md) 为唯一权威源。

---

## 1. 产品初衷与六项核心设计定调

针对三仓高并发 AI 研发实证（[01 实证评估](../research/01-empirical-evidence-and-assessment-v1.0.md)），SEG V1.0 锚定以下 **6 项核心产品原则**：

1. **零 MCP 极简通用插件（任意 Agent 可调）**：不构建重型 MCP Server（实现 **`0 B` MCP 工具 Schema 常驻税**），交付**零外部模型依赖的 `seg` CLI + `<= 400 B` 超薄阶段触发 Skill + Git Hooks 壳**。无论是 Claude Code、Codex、Antigravity、Cursor、OpenClaw，还是后台 Code Review Agent（如 HeyDeer），均通过标准终端 CLI `--format json` 调用。
2. **100% 绝对旁路姿态（永远 `Exit 0`，绝不阻塞业务 PR）**：熵增治理默认走旁路（Sidecar），**任何情况下不拦截业务分支提交与业务 PR 合入**，实现零推广阻力。
3. **目标不偏离前提下的自顶向下因果检测**：以**“PR 实现目标不偏离”**为前提锚点，遵循**“越顶层的架构熵增必然引发下层执行熵增现象”**的因果律，从项目宏观架构与队列拓扑逐层向下查看，并将底层散碎表象（如 15 处同模板函数克隆、7 处常量散落、多 PR 同文件撞车）**自底向上折叠归因到 1–3 条顶层架构根因**。
4. **Shift-Left + 轻量级形式化验证 `VerifyTree` + 宿主 LLM 兜底**：
   - **0-LLM 静态层**：内置纯 TS 轻量关系图与集合单调性求解器（类 Datalog 可达性/唯一权威/必经路径/对称守恒，`< 50 ms` 吐出最小反例路径），在 `VerifyTree` DAG 上剪枝跳过干净子树；
   - **宿主 LLM 兜底层**：仅将静态不可判定的 `<= 10 KB` 最小证明义务包（`ambiguous_obligations`）交由**调用方宿主 Agent / Code Review Agent** 做“目标不偏离校验、合法业务变体甄别与顶层根因折叠”，再经本地 `CitationVerifier` 物理反查防幻觉。
5. **交互闭环：事前路标引导 + Code Review 调用反馈 PR 评论 + 阈值收敛单**：
   - **开工前（Shift-Left）**：200ms 非阻塞注入“架构单源归属与在途底座路标”，防 Agent 走歪；
   - **PR 审查时**：由 **Code Review Agent / 流水线调用 `seg` CLI**，将折叠后的「顶层熵增根因 + 最小反例证据 + 解决方案思路」融入 PR 评论区反馈；同一顶层根因跨 PR 累计达阈值时，自动聚合成**「顶层架构收敛方案单」**推给 Tech Lead。
6. **只给方案思路、不直接改码（预留商业化护城河）**：基础插件**不对具体熵增现象执行代码改写或内置修复脚本**，仅输出精准的结构化解决方案与收敛思路（`remediation_blueprint`）；同时按现象指纹预留 `commercial_playbook_slot`，后续推广后将高频熵增现象的多维自动化处理工具沉淀为**商业产品**。

---

## 2. 三层正交分工（与 Workflow、HeyDeer 无缝互补）

基于 `loopx-workflow` HeyDeer N=112 量化审计（逻辑正确性 48.2% + 契约/安全/Fail-Closed 29.5% = **77.7%**，结构熵仅 **0.9%**，文档漂移 **19.6%**）：

| 层次 | 承担载体 | 核心职责 | 协同接口 |
|---|---|---|---|
| **层 1 · 业务意图与交付终验** | **Workflow**（如 `loopx-workflow`） | 愿望正反例澄清、Feature/AC 逐项投影、人工 Gate 审批 | 为 SEG 提供可选的 PR 原始目标锚点（见 [05 协同规范](../design/05-workflow-delivery-alignment-v1.0.md)） |
| **层 2 · 单 PR 语义审查与评论出口** | **Code Review Agent（如 HeyDeer）+ 人工** | 77.7% 业务逻辑、边界竞态与安全/授权缺陷审查；**在 Review 流程中调用 `seg` CLI 并将反熵结果合并输出至 PR 评论区** | 调用 `seg review-lens --pr <n> --format json` |
| **层 3 · 形式化结构、队列与文档反熵插件** | **SEG（本产品）** | 填补 99.1% 结构空白 + 承接 19.6% 机械文档漂移：形式化架构不变量、跨 PR 克隆与在途底座识别、扩围预警、顶层根因折叠与收敛方案蓝图 | 100% 旁路 `Exit 0`，不改业务码、不关 PR、不抢审查计数权 |

---

## 3. SEG 独立核心产品需求（G1–G6）

SEG 可在**未接入 LoopX / Workflow、零大模型 API Key、离线断网**的任意 Git 仓库独立运行：

| 编号 | 优先级与能力 | 可独立核验的完成条件 | 对应验收集 |
|---|---|---|---|
| **G1** | **P0 三元组不可变快照与输入自卫** | 分离策略基线（`config_base_oid`）、差异起点（`diff_base_oid`）与目标快照（远端 PR `head_oid`、`staged` 或 `worktree` 内容树）；无损处理 `-z -M` 重命名；同 PR 改 `.seg/` 当次不自生效；本地默认 `HEAD`、PR 默认 `pull.base_oid`，无法解析所需基线、未知 `schema_version`、PR 对象/API 绑定不一致或 symlink 逃逸时内部严格 Fail-Closed 标记 `analysis_status: "input_error"`（绝不伪造 `CLEAN` 结论），同时 CLI 外层对业务流水线保持旁路 `Exit 0` 不阻断业务 PR | `Q1` |
| **G2** | **P0 Shift-Left 形式化预检与队列地图** | 写代码前（无 diff 时）将拟议意图代入关系图求解唯一权威、必经适配器路径与在途底座冲突（`< 200 ms` 吐出非阻塞路标）；统一索引远端 Open PR 与本机活跃 Worktree（同 head 去重，绑定 `as_of` 时间截断与 `coverage`） | `Q2`、`Q3` |
| **G3** | **P0 自顶向下 `VerifyTree` 与顶层根因折叠** | 按 `L0 架构与队列拓扑 → L1 模块边界与契约对称 → L2 AST 克隆/符号/死链叶子` 静态 DAG 剪枝执行；将同一架构成因下的多条底层症状折叠为 `root_causes[]`，输出最小反例路径；灰区切片输出 `ambiguous_obligations[]`（`<= 10 KB`）供调用方 Agent 兜底并经 `CitationVerifier` 反查 | `Q2`、`Q3`、`Q4` |
| **G4** | **P0 形式化图不变量、覆盖分母与文档零死链** | 纯 TS 关系图求解器验证分层无环、禁止旁路（防 `#245` `sh('gh',...)` 与 `#83/#124/#136` 单路径绕过）、差分违规单调不增、扫描分母完备（防 `#62→#131` 漏扫 `bin/`）、跨端枚举与契约对称（防 `#12359` 自读写不对称）；机械反查文档/README/CLI 死链（承接 HeyDeer 19.6% 漂移）与运行态/凭据污染预警 | `Q4` |
| **G5** | **P0 目标偏离/扩围预警与只读解决方案蓝图** | 五维分桶计量 + 公共底座抽取豁免（保护 `#11639`）；对 `agent-lark-ui #56` 类严重扩围/超预算产出高优顶层预警；每条顶层根因必须附带**只读 `remediation_blueprint`（目标归属、分步收敛思路、`preserve[]` 独立修复保护清单、形式化验收断言）**与商业化 `commercial_playbook_slot` | `Q5` |
| **G6** | **P0 极简插件封装与单规则信噪比治理** | 零 MCP；`seg init` 生成最小可信配置，CLI + 3 个 `<= 400 B` 超薄 Skill（宿主常驻描述 `~300 B`）+ Git Hooks / Code Review / CI JSON、Markdown、stderr 产物接口开箱即用；静态暖增量 P95 `<= 500 ms`（其中形式化图求解 `<= 50 ms`）；工作树 `0` 污染；单规则误报推翻率 `> 15%` 自动降级回静默 `shadow` | `Q6` |

---

## 4. 软件演化熵增分类（E1–E12）与自顶向下因果层级映射

SEG 将 12 类熵增显式映射到 **三层因果树**，确保底层症状始终向上归因：

| 因果层级 | 熵增类别 | 形式化/静态检测机制 | 向上归因与保护约束 |
|---|---|---|---|
| **顶层 · 架构与治理根因层（L0）** | **E8** 架构侵蚀与旁路<br>**E9** 守卫盲区与基线退化<br>**E2** 公共底座缺失或在途分叉 | Datalog 图可达性/必经节点不变量、扫描分母集合完备律、队列在途底座拓扑 | 作为 `root_causes` 主锚点；底座受阻（如 `#12359`）时提示先修底座，不阻断无关业务 PR |
| **中层 · 模块、契约与范围层（L1）** | **E4** 词表与读写契约不对称<br>**E5** 任务失效与缺闭环漂移<br>**E6** 模块回胖与多轨兼容僵尸<br>**E7** 偏离目标的无界扩围（`#56`）<br>**E10** 行为散文膨胀与文档死链 | 生产者/消费者枚举集合相等断言、模块差分单调棘轮、五维分桶扩围度、Markdown-代码引用完整性反查 | 向上关联至所属模块边界或单一事实源缺失；保护 `Foundation Convergence Exemption`（`#11639`） |
| **底层 · 代码、符号与工作树症状层（L2）** | **E1** 跨目录代码样板克隆<br>**E3** 符号与文件并发撞车<br>**E11** 空壳断言与无状态假 Mock<br>**E12** 运行态、自指收据与凭据入库 | Tree-sitter 规范化 AST 3-gram MinHash LSH、精确 Symbol Diff、AST 断言扫描、跟踪树污染与 symlink 校验 | 多处同构克隆/魔数自动折叠至 L0/L1 单源缺失根因；正交独立修复（`#12462`）强制写入 `preserve[]` 保护 |

---

## 5. 旁路运行模式、规则晋升与商业化演进接口

### 5.1 旁路运行三态（全程 `Exit 0` 不卡业务 PR）

| 运行状态 | 行为定义 | CLI 对业务流水线退出码 | 适用阶段 |
|---|---|---|---|
| **`shadow`（静默校准）** | 后台运行 `VerifyTree` 采集耗时、覆盖分母与命中分布，不在 PR 评论区展示 | 恒为 `0` | 新接入仓库首周、新规则观察期 |
| **`advisory_review`（Code Review 评论融合）** | 供 Code Review Agent / PR 流水线调用，仅输出经折叠的高置信**顶层根因 + 解决方案蓝图**至 PR 评论区（默认 `<= 3` 条顶层根因，拒绝刷屏） | 恒为 `0` | 经 [07 评测规范](../plans/07-benchmark-and-promotion-v1.0.md) 验证达标的成熟规则 |
| **`convergence_digest`（阈值聚合收敛单）** | 同一顶层根因跨多笔业务 PR 累计触发达阈值（如 `>= 2` 笔同模板克隆）时，生成独立「架构收敛方案单」推送 Tech Lead | 恒为 `0` | 跨 PR 队列与存量架构收敛治理 |

> 注：调试或引擎自测时可通过显式参数 `--strict-self-check` 返回内部诊断状态码，但面向业务仓库 Git Hooks 与业务 CI 默认恒为旁路 `Exit 0`。`--trial` 只显式展开本次 shadow 预览，不改变规则生命周期或产生晋升收据；CI 示例只上传 JSON、Markdown 与 stderr，不自动回写 PR 评论。

### 5.2 只读解决方案蓝图与商业化扩展契约

每条输出的顶层根因（`RootCauseNode`）固定携带：
1. **形式化反例与因果链**：顶层违反的不变量 → 最小反例路径（`formal_counterexample`） → 被折叠的底层症状清单（`symptom_finding_ids`）；
2. **只读解决方案蓝图（`remediation_blueprint`）**：推荐权威归属路径、分步收敛思路、必须保护的独立逻辑（`preserve`）、收敛完成的形式化验证断言；
3. **商业产品挂载槽（`commercial_playbook_slot`）**：标准化输出 `phenomenon_signature` 与 `playbook_id`（开源核心层仅填标识符与思路摘要，不内置自动化改码脚本；未来商业版套件可凭此槽位无缝挂载多维自动化重构与清债工具）。
