# 00｜SEG & LoopX 双主线反熵治理文档总览（V1.0 统一基线）

本目录存放 **SEG（Software Evolution Guard，通用 Agent 旁路反熵插件）** 与 **LoopX Workflow 协同边界** 的统一编号 **V1.0** 权威文档体系（已完整吸收三仓实证与 `/grill-me` 六项产品架构决策）。

### 核心设计总纲（六句话看懂 V1.0）
1. **零 MCP 通用插件（任意 Agent 可调）**：不建常驻 MCP Server（`0 B` 工具 Schema 税），交付**零内置 LLM 的 `seg` CLI + 3 个 `<= 400 B` 超薄 Skill（常驻描述仅 `293 B`）+ 非阻塞 Git Hooks 壳**，Coding Agent 与 Code Review Agent 统一通过 CLI JSON 调用。
2. **100% 绝对旁路（永远 `Exit 0`）**：默认走旁路治理，绝不阻塞任何业务 PR 推进，最大化降低插件推广阻力；内部遇缺基线/未知版本/symlink 逃逸时严格置 `input_error`（绝不伪造 `clean`）。
3. **Shift-Left + 轻量级形式化验证 `VerifyTree` + 宿主 LLM 兜底**：纯 TS 内置关系图与差分单调性求解器（类 Datalog 可达性/必经网关/唯一权威/分母完备/契约对称，`< 50 ms` 吐出最小反例路径）在 `L0→L2` `VerifyTree` 上静态剪枝；仅将 `<= 10 KB` 灰区证明义务交给宿主/Code Review LLM 校验“是否偏离 PR 目标”与“是否合法变体”，再经 `CitationVerifier` 物理反查防幻觉。
4. **自顶向下检测、自底向上折叠顶层根因**：遵循“越顶层的架构熵增必然引发下层执行现象”，将散碎的底层克隆/魔数/撞车折叠归因到 `1~3` 条顶层架构根因（`root_causes[]`）。
5. **Code Review 调用合流反馈 + 阈值收敛单**：开工前 200ms 给非阻塞路标；PR 审查时由 **Code Review（如 HeyDeer）调用 `seg review-lens`** 将顶层根因与收敛思路融入 PR 评论区；跨 PR 累计达阈值生成「顶层架构收敛方案单」。
6. **只给方案思路、预留商业化护城河**：基础插件绝不直接改业务代码，仅输出只读 `remediation_blueprint` 并预留 `commercial_playbook_slot`，后续推广后将高频熵增现象的多维自动化处理工具沉淀为**商业产品**。

---

## 1. 统一编号文档矩阵（`SEG-01` – `SEG-07` · V1.0）

| 编号 | 权威层级 | 文档路径 | 定位与核心内容 |
| :---: | :---: | :--- | :--- |
| **`01`** | **L3 实证基线** | [research/01-empirical-evidence-and-assessment-v1.0.md](./research/01-empirical-evidence-and-assessment-v1.0.md) | **三仓实证评估与边界溯源**：`loopx` 15+5 笔克隆/`#12359` P2/`#12462`、`agent-lark-ui` `#56`（`\$206.67`）/48h 87 PR/`#62→#131`、`loopx-workflow` HeyDeer N=112 量化审计与 `#245` 5 类绕过 |
| **`02`** | **L1 产品权威基线** | [prd/02-seg-prd-v1.0.md](./prd/02-seg-prd-v1.0.md) | **SEG 产品需求文档**：六项核心产品定调、三层正交分工、独立需求 `G1`–`G6`、`E1`–`E12` 三层因果映射、100% 旁路三态运行与商业化槽位契约 |
| **`03`** | **L2 系统架构设计** | [design/03-seg-technical-architecture-v1.0.md](./design/03-seg-technical-architecture-v1.0.md) | **SEG 技术架构与详细设计**：9 条公理、Neuro-Symbolic 四层插件架构、纯 TS 轻量形式化关系图/单调性求解器、自顶向下 `EntropyVerifyTree` 剪枝与根因折叠、Code Review 调用时序 |
| **`04`** | **L2 机器契约规范** | [design/04-seg-contracts-and-schemas-v1.0.md](./design/04-seg-contracts-and-schemas-v1.0.md) | **核心配置、CLI 插件契约与 JSON Schema（单一事实源）**：`.seg/*.yaml`（含 `formal_invariants`）、Draft 2020-12 统一 Schema（含 `root_causes`/`remediation_blueprint`/`commercial_playbook_slot`/`ambiguous_obligations`）、CLI 与 3 个超薄 Skills（常驻 `293 B`）、24 条规则字典 |
| **`05`** | **L2 协同边界规范** | [design/05-workflow-delivery-alignment-v1.0.md](./design/05-workflow-delivery-alignment-v1.0.md) | **LoopX Workflow 交付对齐与三方协同边界**：唯一写入者矩阵、Workflow `R1`–`R8`、逐项 AC 投影、493 KB 规格防膨胀、`A1`–`A5` / `T1`–`T7` 与旁路联调保护 |
| **`06`** | **L3 实施计划** | [plans/06-seg-implementation-plan-v1.0.md](./plans/06-seg-implementation-plan-v1.0.md) | **双主线实施计划**：M0 直接交付零 MCP CLI 插件 + 轻量形式化 `VerifyTree` + 根因折叠蓝图；M1 打通队列与 Code Review PR 评论区交互闭环；`Q1`–`Q6` 独立验收集 |
| **`07`** | **L3 评测与准入** | [plans/07-benchmark-and-promotion-v1.0.md](./plans/07-benchmark-and-promotion-v1.0.md) | **独立评测、三仓基准与分层准入规范**：`VerifyTree` 剪枝与根因折叠信噪比评测、Cohort A–D 已勘误样本池、从 `shadow` 晋升可见评论推送的三通道准入与 `>15%` 自动撤退 |

---

## 2. 目录结构快照（V1.0 唯一事实源）

```text
docs/
├── README.md                                            # 00 总览导航
├── research/
│   └── 01-empirical-evidence-and-assessment-v1.0.md     # 01 三仓实证与评估
├── prd/
│   └── 02-seg-prd-v1.0.md                               # 02 SEG 产品需求 (L1)
├── design/
│   ├── 03-seg-technical-architecture-v1.0.md            # 03 SEG 技术架构 (L2)
│   ├── 04-seg-contracts-and-schemas-v1.0.md             # 04 SEG 机器契约 (L2)
│   └── 05-workflow-delivery-alignment-v1.0.md           # 05 Workflow 协同 (L2)
└── plans/
    ├── 06-seg-implementation-plan-v1.0.md               # 06 双主线实施计划 (L3)
    └── 07-benchmark-and-promotion-v1.0.md               # 07 评测与准入规范 (L3)
```

---

## 3. 最小接入与 PR 报告产物

`@seg/surfaces@0.1.0` 正式发布后，可在目标仓库执行：

```bash
npm install --save-dev @seg/surfaces@0.1.0
npx seg init
git add .seg && git commit -m "chore: initialize SEG"
npx seg check --target worktree --format json
```

`seg init` 生成最小 `architecture.yaml` 与 `review.yaml`。其中 `layers: []` 表示尚未声明架构层，分析会显式标记 `architecture_layers_not_declared`，不代表架构完整或检查通过。本地 `check` 未传 `--config-base` 时默认使用 `HEAD`；可信 `.seg/**` 仍只从该 Git tree 读取，未提交修改不会当次生效。

远端 PR 使用固定的 `pull.base_oid` / `pull.head_oid`，不要求本地 `HEAD` 等于 PR head，也不要求工作树干净。对象不足时会在系统临时 bare 仓中补取，原仓 refs、`FETCH_HEAD`、对象和工作树保持不变。

CI 可参考 [PR 报告产物 workflow](../examples/ci/github/pr-review.yml)：仅申请 `contents: read` 与 `pull-requests: read`，上传同次分析生成的 `report.json`、存在时的 `report.md` 以及 `stderr.log`，不自动回写 PR 评论，也不把业务分析状态变成合入门禁。需要让内部输入/自检错误返回非零时，显式使用 `--strict-self-check`。
