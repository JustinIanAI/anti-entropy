# 03｜SEG 技术架构与详细设计文档（V1.0）

| 文档属性 | 规格说明 |
|---|---|
| 文档编号 | `SEG-03` |
| 权威层级 | **L2 系统架构与详细设计权威文档（V1.0 定稿 · Neuro-Symbolic 旁路插件架构）** |
| 关联文档 | [00 总览](../README.md) · [02 SEG PRD](../prd/02-seg-prd-v1.0.md) · [04 机器契约规范](./04-seg-contracts-and-schemas-v1.0.md) · [05 Workflow 协同](./05-workflow-delivery-alignment-v1.0.md) · [06 实施计划](../plans/06-seg-implementation-plan-v1.0.md) |
| 首选技术栈 | **TypeScript 5.x（Node.js >= 22.22 LTS，ESM + Strict）** + **纯 TS 内置轻量关系图/单调性形式化求解器（`< 50 ms`，0 重型二进制依赖）** + **`web-tree-sitter`（Level-A）** + **可选 `node:sqlite` WAL 缓存** |
| 插件交付体量 | **零 MCP Server** · **零内置 LLM API 依赖** · M0 核心生产代码预警 `<= 2,500 LOC` · 宿主常驻 Skill 描述 `~300 B` |

---

## 1. 九条架构公理（Architectural Axioms）

1. **公理 A1 · 零 MCP 纯 CLI 通用插件内核**：不构建常驻 MCP Server，不内置外部大模型 SDK/API Key。`packages/core` 为 100% 纯函数零 I/O 内核；任意 Coding Agent、Code Review Agent（如 HeyDeer）与 Git Hooks 统一通过 `seg` CLI 的确定性 JSON 接口调用。
2. **公理 A2 · 业务绝对旁路与内部输入诚实自卫（Bypass Exit 0 + Internal Fail-Closed）**：
   - **对外绝对旁路**：面向业务仓库 Git Hooks、业务 PR 与 Code Review 调用时，CLI 默认恒返回 **`Exit 0`**，绝不阻塞业务 PR 推进；
   - **对内绝不伪造通过**：当无法解析可信 `config_base_oid`、`.seg/` 不可读、遇到未知 `schema_version`、PR base/head 对象与 API 绑定不一致、或检测到父目录 symlink 逃逸时（吸收 `#235/#239/#244/#245` 教训），内部状态机严格 Fail-Closed 输出 `analysis_status: "input_error"` 并清空通过结论，绝不静默伪装成 `CLEAN`（引擎自测模式 `--strict-self-check` 下映射为非零退出码供 CI 自检）。远端 PR 不再要求本地 `HEAD` 等于 PR head，也不因工作树脏而拒绝；显式传入的错误 `expectedHeadOid` 仍必须失败关闭。
3. **公理 A3 · 三元组不可变快照与 Base-Trusted 策略**：每次评估显式绑定 **`config_base_oid`（可信目标主干策略源）**、**`diff_base_oid`（`merge-base` 实际分叉起点）** 与 **`target_snapshot`（远端 PR `head_oid`、`staged` `git write-tree` 哈希或 `worktree` 临时索引内容树哈希）**；Diff 强制使用 `git diff --numstat -z -M` 无损保留重命名旧新路径。
4. **公理 A4 · Shift-Left + 轻量级形式化验证优先**：在自顶向下 `EntropyVerifyTree` 中，优先通过内置**纯 TS 关系图逻辑（类 Datalog 可达性闭包）与差分演化单调性求解器**在 `< 50 ms` 内做数学证伪并生成**最小反例路径（Minimal Counterexample Path）**；仅将形式化不可判定的语义灰区打包为 `<= 10 KB` 最小证明义务（`ambiguous_obligations`）交还宿主 Agent。
5. **公理 A5 · 顶层根因因果折叠与只读方案蓝图**：底层执行症状（克隆、魔数复制、文件碰撞）必须沿 `VerifyTree` 向上归因折叠至顶层架构/单源缺失根因（`root_causes[]`），并输出只读 `remediation_blueprint` 与商业化 `commercial_playbook_slot`，**引擎绝不直接修改业务源码**。
6. **公理 A6 · Post-LLM 符号物理反查（`CitationVerifier`）**：宿主 Agent 或 Code Review Agent 完成语义验证/兜底后，可调用 `seg verify-citations` 对其引用的全部文件路径、符号、行号与 PR 编号在不可变 Git Tree 中做 100% 物理存在性反查，剔除一切幻觉锚点。
7. **公理 A7 · 扫描分母完备性不变量**：先从包清单、`bin/`、`scripts/`、TS 与 Python 源码树独立枚举可执行入口全集 $U_{\text{entry}}$，形式化断言 $U_{\text{entry}} \subseteq S_{\text{scanned}}$，任何差集显式写入 `not_measured[]`，根除 `#62→#131` 漏扫盲区。
8. **公理 A8 · 本地缓存可丢弃重建、宿主事实不双写**：`<git-common-dir>/seg/seg.db` 仅为可选本地缓存，工作树 `0` 新增污染文件；跨机状态与 PR 评论锚点回读宿主，不建第二套审查轮次计数器。
9. **公理 A9 · 自举反熵守卫**：SEG 自身受 `seg-arch-guard.mjs` 与 `seg-self-ratchet.mjs` 守护，严禁硬编码评测样本 PR 编号。

本地 `check` 的 `config_base_oid` 默认是 `HEAD`，远端 PR 默认是 `pull.base_oid`。当 PR base/head/merge-base 不足时，Git 对象可补取到临时 bare 仓；该 `objectCwd` 只负责对象、tree、diff 与检测器内容，rule override、GitHub ETag cache、队列和 `<git-common-dir>/seg/seg.db` 仍锚定原工作仓。临时对象仓在 `finally` 中清理，不写原仓 `FETCH_HEAD`、refs 或对象库。

---

## 2. 系统总体架构（Neuro-Symbolic 分层插件架构）

```mermaid
flowchart TB
  subgraph Agents["任意外部调用方 (0 MCP 常驻税)"]
    CA["Coding Agent\n(Claude / Codex / Antigravity / Cursor)"]
    RA["Code Review Agent / Pipeline\n(如 HeyDeer PR 评论融合调用)"]
    GH["非阻塞 Git Hooks / 周期汇总任务\n(恒 Exit 0)"]
  end

  subgraph Surfaces["Layer 4 · 极简插件外壳 (packages/surfaces/*, 单模块 <= 300 LOC)"]
    SK["3 个 <=400B 超薄 Skills\n(seg-preflight / seg-dev-guard / seg-review-lens)"]
    CLI["seg CLI (--format json | markdown-comment)\n(默认旁路 Exit 0)"]
  end

  subgraph App["Layer 3 · 应用编排服务 (packages/app/*)"]
    PRE["PreflightService\n(写代码前 200ms 形式化前置证伪 + 路标注入)"]
    TREE["VerifyTreeRunner\n(L0 -> L1 -> L2 自顶向下 DAG 剪枝执行)"]
    FOLD["RootCauseFolder & BlueprintBuilder\n(自底向上因果折叠 + 只读收敛思路生成)"]
    POST["CitationVerifyService\n(对宿主 LLM 兜底结论做本地物理反查)"]
  end

  subgraph Core["Layer 2 · 纯零 I/O 形式化与结构内核 (packages/core/*)"]
    DLG["Lightweight Relational & Monotonicity Solver\n(类 Datalog 图可达性 / 唯一权威 / 集合守恒 / 最小反例生成)"]
    VT["EntropyVerifyTree DAG & Pruning Engine\n(CLEAN / VERIFIED_FACT / AMBIGUOUS_SLICE)"]
    CLU["Non-Transitive Queue Graph & Preserve Extractor\n(AST 3-gram MinHash LSH + 正交独立修复保护)"]
    BKT["5-Bucket Diff, Goal-Scope Drift & Exemption Evaluator"]
  end

  subgraph Infra["Layer 1 · 基础设施适配层 (packages/infra/*)"]
    GIT["Immutable Three-Tuple Git Engine\n(config_base / diff_base / target_snapshot, diff -z -M, containment)"]
    AST["Tree-sitter Level-A & Optional Level-B Oracles\n(TS/JS, Python, Markdown/YAML Prose AST)"]
    QUE["Read-Only Queue & Native Receipt Probes\n(GitHub ETag / Local Worktrees / loopx_anti_entropy_receipt_v0)"]
    DB["Optional Rebuildable Cache (<git-common-dir>/seg/seg.db)"]
  end

  CA & RA & GH --> SK & CLI
  CLI --> PRE & TREE & FOLD & POST
  PRE & TREE & FOLD & POST --> DLG & VT & CLU & BKT
  App --> GIT & AST & QUE & DB
```

---

## 3. 核心机制一：Shift-Left + 轻量级形式化验证求解器设计

为避免引入 30MB WASM SMT 求解器拖慢 CLI 冷启动，SEG 在 `packages/core/src/formal/` 内置 **`~400 LOC` 纯 TypeScript 内存关系代数与不动点（Fixed-Point Datalog）求解器**（在 M2+ 预留 `SmtOraclePort` 可选扩展接口），在 `< 50 ms` 内对代码与队列图 $G = (V, E)$ 求证五类形式化性质并直接提取**最短反例路径**：

### 3.1 五类可数学证伪的演化不变量

1. **分层无环与单向依赖不变量（Layering & Acyclicity Invariant）**：
   - 关系推导：$\text{imports}^+(u, v) \leftarrow \text{imports}(u, v) \lor (\text{imports}(u, w) \land \text{imports}^+(w, v))$。
   - 断言：$\neg \exists (u, v):\ \text{layer}(u) = L_a \land \text{layer}(v) = L_b \land L_b \notin \text{AllowedDeps}(L_a)$；一旦违反，BFS 回溯直接吐出最短跨层依赖链 `u -> w -> v`。
2. **必经权威网关不变量（Non-Bypass Dominator Invariant，根治 `#245` 与 `#83/#124/#136`）**：
   - 断言：从任意业务/应用入口 $e \in \text{Entry}$ 到达受控外部原语或状态汇点 $s \in \text{ProtectedSink}$（如 `gh` CLI 调用、租约状态写入），在去除权威适配器节点集 $A_{\text{auth}}$ 后的子图 $G \setminus A_{\text{auth}}$ 中**不可达**：
     $$\text{reaches}_{G \setminus A_{\text{auth}}}(e, s) = \text{false}$$
   - 一旦为 `true`，直接输出绕过权威适配器的精确旁路调用链（如 `review.js -> shared/sh('gh',...)`）。
3. **唯一权威与在途底座前置不变量（Single-Authority Shift-Left Invariant）**：
   - 动手写代码前（`seg preflight`），将拟议新增能力/目标路径代入 $G_{\text{base}} \cup Q_{\text{in-flight}}$，检验 $|\text{CanonicalOwner}(c) \cup \text{InFlightFoundation}(c)| \le 1$；若已存在主干实现或在途底座（如 `#12359`），立即返回反例锚点与非阻塞复用路标。
4. **差分演化单调不退化律（Differential Monotonicity，$G_{\text{diff\_base}} \xrightarrow{\Delta} G_{\text{target}}$）**：
   - 存量系统允许带历史债务运行，但要求每次增量满足违规集合单调不扩张：
     $$E_{\text{viol}}(G_{\text{target}}) \setminus E_{\text{viol}}(G_{\text{diff\_base}}) = \emptyset$$
   - 扫描分母完备律：$U_{\text{entrypoints}}(G_{\text{target}}) \setminus S_{\text{covered}}(G_{\text{target}}) = \emptyset$（抓出 `#62→#131` 漏扫 `bin/`）。
5. **跨端契约集合对称与配额相容律（Contract Symmetry Invariant）**：
   - 对声明配对的跨语言枚举/常量集校验 $L_{\text{producer}} = L_{\text{consumer}}$（检出死比较值 `"skip"` 与孪生失步）；对声明配对的读写常量上限校验 $\text{Const}(\text{write\_max}) \le \text{Const}(\text{read\_max})$（形式化捕获 `#12359` `>256KiB` 自读写上限冲突）。

---

## 4. 核心机制二：自顶向下 `EntropyVerifyTree` 与因果根因折叠

```mermaid
flowchart TD
  L0["L0 顶层节点：PR 目标锚定 + 宏观架构拓扑 + 扫描分母 + 队列在途地图\n(<50ms 形式化图求解)"]
  L0 -->|"CLEAN 子域"| P0["直接剪枝跳过 (0 开销)"]
  L0 -->|"命中受影响域 / 候选簇"| L1["L1 中层节点：模块职责单源性 + 跨端契约对称 + 五维扩围度 + 文档/CLI 引用完整性"]
  L1 -->|"CLEAN 模块"| P1["剪枝跳过微观扫描"]
  L1 -->|"存在结构异常或跨 PR 重叠"| L2["L2 底层节点：函数级规范化 AST 3-gram MinHash + 精确符号碰撞 + 正交独立块剥离"]
  L2 --> FOLD["自底向上因果折叠器 (Root-Cause Folder)\n将同源底层症状折叠为 1~3 条顶层 RootCause + 只读 Remediation Blueprint"]
  L2 -->|"存在形式化不可判定灰区"| AMB["输出 <=10KB Ambiguous Proof Obligations"]
  AMB -.->|"由调用方宿主 Agent / Code Review Agent 按需消费"| LLM["宿主 LLM 语义兜底\n(核对是否偏离 PR 目标 / 甄别合法变体)"]
  LLM -.->|"seg verify-citations"| VER["Symbolic Post-Check 物理反查"]
```

### 4.1 节点三态剪枝与因果折叠算法
1. **`CLEAN` 剪枝**：若 L0 确认本次 Diff 仅触及单模块内部私有实现、无跨层边变化、无队列文件/主题/LSH 桶交集且未触及行为散文，直接短路跳过跨模块与慢路径分析，`< 150 ms` 完成。
2. **自底向上因果折叠（Root-Cause Folding）**：
   - 当 L2 检出 $k$ 处同构 AST 克隆（如 7 处 `_is_reparse_point`）或重复魔数（7 处 `0x400`），折叠器沿依赖图与队列图向上查找它们的**最近公共架构支配层（Lowest Common Architectural Dominator）**或匹配的在途底座（如 `#12359`）：
   - 将 $k$ 条底层 Finding 折叠归并为 **1 条 `RootCauseNode`**（例如：“基础设施层缺失单一权威 `safe_state_io` 原语，或在途底座 `#12359` 受阻导致下游 7 处业务模块重复实现”），彻底消除 15 条碎片告警刷屏。
   - 同时对簇内混合变更执行 Hunk 正交分解，将 `#12462` / `#12343` 等正交独立修改写入 `preserve[]` 保护清单，禁止连带否定。
3. **`AMBIGUOUS_SLICE` 最小证明义务生成**：
   - 当出现：① 跨语言目录疑似双栈重复（如 `#11602` vs `#11639`），需判断是增熵平行栈还是减熵迁移；② 改动跨度大（如 `#56`），需核对是否偏离 PR 标题/契约声明的原始目标；③ 疑似合理跨平台隔离变体时——静态树不强行定性，而是打包 `<= 10 KB` 的**最小证明义务包**（含 PR 目标摘要、静态反例锚点、待回答的二元判定问题）写入 `ambiguous_obligations[]`。

---

## 5. 核心机制三：Code Review 调用与旁路交互链路设计

针对 `/grill-me` 确定的核心交互场景——**由 Code Review（如 HeyDeer 或 PR 审查工作流）在审查业务 PR 时调用 SEG 反熵增能力，并在 PR 评论区统一反馈**：

```mermaid
sequenceDiagram
  participant Dev as 业务 PR (照常推进，不阻塞)
  participant CR as Code Review Agent (如 HeyDeer)
  participant SEG as seg CLI 插件 (0 MCP, 本地/CI)
  participant GH as PR 评论区 / 架构演化账本

  Dev->>CR: 开启或更新业务 PR (remote_pr_head)
  CR->>SEG: 1. seg review-lens --pr <N> --goal "<PR目标>" --format json
  Note over SEG: 跑 L0->L2 形式化 VerifyTree + 队列比对 (<1s, Exit 0)
  SEG-->>CR: 2. 返回已实锤 RootCauses + Blueprint + <=10KB AmbiguousObligations
  Note over CR: 3. 结合当前 PR 上下文顺带完成灰区语义兜底\n(判断目标是否偏离 / 过滤合法变体)
  CR->>SEG: 4. (可选) seg verify-citations --input <llm_verdict.json>
  SEG-->>CR: 5. 物理反查锚点 100% 真实存在
  CR->>GH: 6. 在 PR 评论区输出「语义正确性审查 + 结构反熵根因与解决思路卡片」(不卡合入)
  SEG->>GH: 7. 若同一顶层根因跨 PR 累计达阈值 -> 汇总更新「顶层架构收敛方案单」
```

**交互优势**：
1. **零额外大模型成本与密钥管理**：直接借力正在审 PR 的 Code Review Agent 完成最后一步语义灰区兜底；
2. **零扩围诱导**：PR 评论区展示的反熵卡片明确标注 **“旁路架构演进建议（不阻塞本业务 PR 合入；推荐后续立项或复用底座收敛思路）”**，防止写业务的 Agent 为消警告把小业务 PR 改成 `#56` 式大扩围；
3. **单一评论出口**：开发者在一个 Code Review 反馈里同时看清“当前代码有没有 Bug（HeyDeer 77.7%）”与“系统架构有没有长歪及怎么收敛（SEG 顶层根因蓝图）”。
