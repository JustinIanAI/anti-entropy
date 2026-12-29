# SEG M0–M3 全量实施计划

## 1. 摘要

基于 `docs/` 的 V1.0 设计，从当前仅有文档的绿地仓库实现零 MCP、零内置 LLM 的 `seg` CLI 与插件体系。实施顺序严格遵循 [06 实施计划](../../docs/plans/06-seg-implementation-plan-v1.0.md) 的 Slice 0.1–3.2，并以 [02 PRD](../../docs/prd/02-seg-prd-v1.0.md)、[03 架构](../../docs/design/03-seg-technical-architecture-v1.0.md)、[04 机器契约](../../docs/design/04-seg-contracts-and-schemas-v1.0.md) 和 [07 评测规范](../../docs/plans/07-benchmark-and-promotion-v1.0.md) 为验收依据。

本计划覆盖 SEG M0–M3；`loopx-workflow` 仓的 W0–W3 不在本仓实施，只保证 `workflow_delivery_view_v1` 契约及 SEG/Workflow 联调适配所需的只读输入边界。

执行时采用 TDD：每个任务先在 `tests/` 编写失败测试并确认红灯，再实现最小代码、跑通测试并重构。每个任务完成后核验预期结果，按顺序将根目录 `tasks.md` 中对应任务改为 `✅`；未通过不得勾选。

## 2. 当前状态

- 仓库没有 `spec/`、根 `plan.md`、`tasks.md`、Git 元数据、源码、依赖或测试。
- `docs/` 已包含完整 V1.0 产品、架构、契约、协同、实施和评测文档。
- 目标技术栈已由 03 确定：TypeScript 5.x、Node.js `>=22.22`、ESM + Strict、纯 TS 形式化求解器、`web-tree-sitter`、可选 `node:sqlite`。
- 上一级目录已有 `/Users/freecisco_yan/Documents/trae_projects/loopx`、`loopx-workflow`、`agent-lark-ui/agent-lark-ui` 和 `loopx-verify-trees`，可提供固定提交的真实代码 diff、测试构造器、收据语义和 VerifyTree 设计参考；它们不是可直接替代 SEG 的现成实现。
- 本地缺少 `#12359`、`#12462`、agent-lark-ui `#56` 的完整 PR 元数据/时间线，也缺少现成的 `workflow_delivery_view_v1`、`review-lens`、`verify-citations` 或 SEG preflight 实现。真实仓 Shadow、维护者盲评和独立留出集仍不能由本地单元测试替代。
- `gh` 已登录 `JustinIanAI`，token 具备 `repo`、`workflow`、`read:org` 权限；GitHub MCP 可用时优先使用 MCP，否则使用本地 `gh`。尚未创建远端仓库。
- 04 的 Schema 目前只存在于 Markdown 代码块，尚未成为可执行校验资产。

## 3. 已确认决策与假设

1. **目录**：遵循架构分层，不创建无对应产品功能的 `frontend/`、`backend/`。生产代码放入 `packages/core`、`packages/app`、`packages/infra`、`packages/surfaces`；所有测试统一放在根 `tests/`。
2. **治理文件**：本次只新增本实施计划；执行阶段创建根 `tasks.md`，不新建与 docs 重复的 `spec/` 或根 `plan.md`。docs 是规范源，本计划是任务分解。
3. **工程选型**：使用 npm workspaces、Vitest、AJV 2020-12、`yaml`、`web-tree-sitter` 与 `tree-sitter-wasms`；Markdown 使用 `unified`/`remark-parse`，YAML 由 `yaml` 解析。CLI 参数使用 Node 内置 `util.parseArgs`，不引入 Web 框架、MCP SDK 或 LLM SDK。
4. **发布形态**：TypeScript 严格类型检查，`tsc` 构建到各包 `dist/`；Schema JSON 作为包资源随构建复制。开发与测试直接运行 TS，验收同时验证构建后的 `seg` 可执行入口。
5. **Git 与 GitHub 边界**：所有 Git 调用使用参数数组和 `execFile`，禁止 shell 拼接。除 `write-tree`、临时索引和 `<git-common-dir>/seg/` 下缓存/运行状态外，不写被分析业务仓的工作树。用户已授权在需要时创建 GitHub 项目并推送：T01 本地基线首次通过后初始化本仓 Git，优先通过 GitHub MCP 提交/创建仓库，不可用时使用 `gh`；默认创建 **私有** 仓库 `JustinIanAI/anti-entropy` 并推送当前主干，不公开仓库、不修改可见性、不 force-push。若同名远端已存在且非空，先核查内容；遇到冲突停止并询问，禁止覆盖。后续按 M0/M1/M2/M3 里程碑提交和推送，不自动创建业务 PR。
6. **参考仓边界**：本地参考仓一律只读，固定 commit OID 后再派生测试；不依赖其当前分支、脏工作树或未提交文件，也不为本计划直接修改 `loopx`、`loopx-workflow`、`agent-lark-ui`。确需跨仓 W0–W3 改动时另立任务和授权。
7. **样本与许可边界**：测试样本按 `synthetic`、`handwritten-negative`、`git-derived`、`recorded-cli`、`live-pr-required` 标注来源和固定 revision；公开 CI 只运行自包含合成样本及获准公开的最小回归样本。真实仓回放通过显式环境变量启用，原始私有 patch、review 文本、运行态收据和本地绝对路径不提交。生产源码禁止硬编码样本 PR 编号；独立留出集、标签、仲裁记录和私有评测内容放在本仓之外。
8. **契约澄清**：04 存在不足以实现 Q1/Q5/引用闭环的缺口，先以契约测试驱动做最小补充，并同步更新 04；不改变产品原则、字段既有含义或 V1 报告主体结构。

### 3.1 必须先落实的契约澄清

1. **输入错误快照**：`snapshot` 中 `config_base_oid`、`diff_base_oid`、`target_content_oid` 允许为 `null`，分别表示尚未可信解析；其余必填字段保留。禁止用假 OID 或全零 OID 冒充绑定成功。`missing[]` 与 `data_completeness.not_measured[]` 说明缺失项，`verify_tree_summary.total_nodes` 至少为 1（输入守卫节点），五类 diff bucket 为零值，`entrypoint_coverage_ratio` 为 0，`guidance.recommended_route` 为 `fix_input_source`。
2. **引用校验协议**：新增 `seg_llm_adjudication_v1` 输入 Schema 与 `seg_citation_check_v1` 输出 Schema。输入至少包含 `schema_version`、`snapshot_id` 和 `citations[]`；每条 citation 包含 `citation_id`，并可携带 `path`、`revision`、`symbol`、`start_line`、`end_line`、`pr_number`。输出逐项给出 `valid`、实际解析锚点或 `reason`，并含总体 `all_valid`。`verify-citations` 同时接受 `--snapshot`；若输入内 snapshot 与参数不一致，按输入错误处理。
3. **大小与数量限制**：`ambiguous_obligations` 的单个切片仍 `<=10240` 字节，整个数组的 UTF-8 JSON 总包也必须 `<=10240` 字节；由应用层确定性打包，超量项的 ID 写入 `not_measured[]`。`max_top_root_causes_per_pr_comment` 约束 PR 评论/advisory 投影最多 3 条，完整诊断报告不得因评论截断而丢弃检测证据。
4. **紧急降级协议**：增加 `seg rule demote --rule <rule-id> --reason <text> --format json`，仅将规则降级状态写入 `<git-common-dir>/seg/rule-overrides.json`，下一次调用生效，不改业务工作树或可信 `.seg/`。M3 在此基础上增加反馈文件评估和自动撤退，不建立第二套 PR 评论或审查计数。
5. **VerifyTree 语义隔离**：分别定义 `NodeState`（CLEAN/VERIFIED_FACT/AMBIGUOUS_SLICE）、`AnalysisStatus`（clean/entropy_detected/ambiguous_needs_host_llm/input_error）和 `DetectorOutcome`（fact/candidate/insufficient/error），不得复用 Workflow 的 AC 新鲜度/结果六态。参考仓的 L0/L1 测试执行层和 L2/L3 私有密级也不得映射为 SEG 的架构层级。

### 3.2 本地参考资产与采用方式

| 本地资产 | 可借鉴内容 | 在计划中的落点与限制 |
|---|---|---|
| `../loopx-workflow/lib/domain/verify-tree.js`（MIT） | `normalizeRef`、`refsOverlap`、轻量 glob、checker/input/output 隔离、输入摘要与变更到节点反向选择 | T04/T08；只移植通用机制。实质复制代码时保留 MIT 版权与许可声明；“无 diff 交集”只能选择候选分析面，不能跳过全局入口分母、跨层不变量和治理检查 |
| `../loopx-workflow/tests/unit/acceptance-tree.test.js`、`tests/unit/thin-shell/s0/fixture.js`、`tests/unit/helpers/m0-sandbox.js` | 路径前缀、重复 ID、摘要漂移、缺失输入、回执失效、Git 沙箱和 head 漂移测试构造 | T04/T08/T16；改写为 Vitest 与 SEG 状态模型，不照搬六态断言 |
| `../loopx/loopx/control_plane/verify_tree/types.ts`、`domain_pack_validation.ts`（Apache-2.0） | 唯一 ID、引用闭合、无环、共享依赖、固定外部输入和 DAG 完整性校验 | T08；只抽取小型内部 DAG 模型，不引入 Journey、Benchmark、Goal/AC 或 Pack 挂载体系；复制代码时遵守 Apache-2.0 归属/NOTICE 要求 |
| `../loopx-verify-trees`（私有、根目录未见 LICENSE） | manifest 摘要、symlink 逃逸、完整性 attestation、固定 revision、仓外 sealed holdout 的方法 | T08/T20；只独立实现通用思想，不复制源码、私有 suite 名称、fixture payload、held-out prompt 或本地路径，不增加运行时依赖 |
| `../loopx/loopx/capabilities/anti_entropy/contract.py`、`oracles.py`、`feedback.py` 与 `tests/capabilities/test_anti_entropy*.py` | `loopx_anti_entropy_receipt_v0` 字段、diff-only 不能证明符号退休、删除优先、跨文件引用、TS/Python 边界和误报案例 | T13/T18；作为只读适配器行为规格，不把 `change_quality_receipt_v2` 误认成 anti-entropy v0 |
| `../loopx-workflow/lib/workflows/review.js`、`lib/review-governance.js` | PR `headRefOid` 与本地 head 绑定、证据信任、marker/收据读取和 fail-closed | T04/T13/T16；不复制审查轮次/核销状态，SEG 不维护第二套 3+2 计数 |
| `../agent-lark-ui/agent-lark-ui/scripts/check-arch.mjs` 及其测试 | 架构依赖、文档链接、泄漏和 CI 守卫的困难负例 | T07/T09/T12；只参考规则与测试边界，不引入 Lark 业务依赖 |

可用的固定真实 Git 证据包括：`loopx` 的 `#11639` 合并提交 `e64dbd3366`；`loopx-workflow` 的 `#235` 提交 `7709ccb`、`#245` 的 `10bc9ff`、`#239` 的 `88aaff8`、`#244` 的 `a86ff10`；`agent-lark-ui` 的 `#62` 提交 `79c0a42`、`#131` 提交 `4118eec`。使用时记录完整 OID 和父提交，通过 `git diff` 现地派生最小样本；提交标题相同不等于完整 PR 快照，不能据此虚构 review 时间线。

## 4. 目标结构

```text
package.json
package-lock.json
tsconfig.base.json
vitest.config.ts
.gitignore
.seg/
  architecture.yaml
  capabilities.yaml
  budgets.yaml
schemas/
  seg-protocols-v1.schema.json
  seg-architecture-v1.schema.json
  seg-capabilities-v1.schema.json
  seg-budgets-v1.schema.json
packages/
  core/
    src/contracts/        # 类型、Schema 资源访问与确定性报告构造
    src/formal/           # 关系闭包、图可达、集合/单调性、最小反例
    src/verify/           # VerifyTree DAG、剪枝、三态节点
    src/clustering/       # AST n-gram、MinHash/LSH、队列非传递图
    src/diff/             # 五桶、范围预算、收敛豁免
  app/src/                # preflight/check/review/citation/queue/digest/lifecycle
  infra/src/              # git、config、AST、Markdown/YAML、GitHub、worktree、cache
  surfaces/src/cli/       # 命令解析、JSON/Markdown 输出、退出码
  surfaces/src/plugin/    # skills 与 hooks 安装
skills/                   # 三个权威 SKILL.md 模板
scripts/
  seg-arch-guard.mjs
  seg-self-ratchet.mjs
tests/
  contracts/
  unit/
  integration/
    real-repos/            # 显式启用的本地固定 revision 回放，不依赖脏工作树
  e2e/
  performance/
  fixtures/
    reference-manifest.json # 来源类型、仓库、完整 OID、派生方式与许可/可见性
tasks.md
```

`core` 不得读取文件、环境变量、网络或时钟；所有 I/O 由 `app` 编排并经 `infra` 端口完成。单模块超过 300 行、M0 核心生产代码超过 2,500 行预警线时必须拆分，不得通过压缩命名规避。

## 5. 规则到 Slice 的映射

| Slice | 规则 |
|---|---|
| 0.1 | `gov.fail-closed-baseline-missing`、`gov.policy-or-baseline-mutation`、`pollute.runtime-or-secret-tracked` |
| 0.2 | `gov.coverage-denominator-gap`、`arch.forbidden-layer-import`、`arch.pure-layer-io-import`、`arch.adapter-bypass-surface`、`vocab.contract-symmetry-broken`、`prose.dead-code-or-spec-reference`、`prose.active-adr-ceiling-warning`、`ratchet.module-ceiling-exceeded`、`ratchet.shortcut-expired-or-malformed`、`retire.retired-path-reintroduced`、`arch.surface-thickness-warning` |
| 0.3 | `budget.pr-scope-circuit-breaker`、`cluster.boilerplate-clone-wave`、`gov.never-cut-assertion-removed`、`verify.stateless-mock-or-empty-test`、`prose.cold-start-budget-exceeded` |
| 1.1–1.3 | `cluster.exact-symbol-collision`、`cluster.duplicate-topic-in-flight`、`polyfill.retirement-ready` |
| 2.1 | `vocab.cross-runtime-twin-drift`、`retire.symbol-residual-reference` |
| 3.1–3.2 | 全部规则的生命周期、反馈撤退与 playbook 标准化，不新增检测规则 |

## 6. 实施任务

### 阶段 A：契约与工程基线

#### T01 — 初始化 TypeScript monorepo 与测试闭环

- 建立 npm workspaces、Strict TS、ESM、Vitest、构建和类型检查脚本、`.gitignore`。
- 先写 `tests/unit/bootstrap/workspace.test.ts`，验证四个包边界、测试发现、`seg --version` 和构建后入口；确认初始失败后实现。
- 增加架构依赖检查：`core` 不依赖 `app/infra/surfaces`，`app` 不依赖 `surfaces`，禁止反向 import。
- 建立 `tests/fixtures/reference-manifest.json`，登记本地参考仓的路径变量、完整 OID、许可证、样本来源分类和是否允许提交派生内容；真实仓测试通过 `SEG_RUN_REAL_REPO_TESTS=1` 与 `SEG_REFERENCE_REPOS_ROOT` 显式启用，普通 `npm test` 不依赖上一级目录。
- 本地质量门首次通过后初始化 Git、创建首个提交并检查待提交文件，排除 `.DS_Store`、运行收据和缓存；按第 3 节授权通过 GitHub MCP 或 `gh repo create JustinIanAI/anti-entropy --private --source=. --remote=origin --push` 创建私有远端并推送。若远端非空或名称冲突，停止并核查，不强推。
- 验证：`npm test`、`npm run typecheck`、`npm run build` 均通过；`git status` 干净，`git remote -v` 指向预期私有仓库，远端默认分支包含该基线。

#### T02 — 提取可执行 Schema 并完成契约澄清

- 从 04 提取四类既有协议到 `schemas/seg-protocols-v1.schema.json`，另建三份 `.seg` 配置 Schema。
- 为未知版本、未知字段、必填字段、空列表、错误枚举、证据锚点、报告样例和队列样例编写参数化契约测试。
- 先为第 3.1 节的澄清编写失败测试，再修改 Schema、类型和 04；增加文档代码块与可执行 JSON 的一致性检查，避免再次漂移。
- 用应用层语义测试补足 Schema 无法表达的约束：内部 DAG 唯一 ID/引用闭合/无环，`total = pruned_clean + verified_fact + ambiguous_slice`，finding、root cause、symptom 和 obligation 的交叉引用有效，三种状态枚举不得混用。
- 验证：04 中全部有效样例通过，负例均被拒绝；缺失 OID 的错误报告可通过 Schema，计数/引用不一致和未知状态不能被当作有效报告。

#### T03 — CLI 外壳、确定性序列化与规则注册表

- 实现命令分发、JSON 输出、统一异常捕获、`Exit 0` 旁路和 `--strict-self-check` 诊断退出码。
- 定义 24 条规则的 ID、版本、层级、类别、严重度、检测方法、初始 `shadow` 生命周期及默认配置。
- 测试同一输入剥离 `telemetry` 后逐字节一致、数组顺序稳定、检测器异常隔离且不生成伪造 clean。
- 实现 T21 也会复用的本地 rule override 存储和 `seg rule demote`；测试只写临时 Git common dir，不写工作树。
- 验证：非法输入不崩溃，业务命令默认退出 0，strict 模式能暴露内部失败。

### 阶段 B：M0 Slice 0.1 — 快照、配置与输入自卫

#### T04 — 不可变三元组快照与 Base-Trusted 配置

- 在 `infra/src/git` 实现 OID 校验、`merge-base`、远端 PR head、commit、staged `write-tree`、worktree 临时索引内容树和 `git diff --numstat -z -M`。
- 从 `config_base_oid` 读取 `.seg/architecture.yaml`、`capabilities.yaml`、`budgets.yaml`，按 Schema 校验并拒绝未知 `schema_version`；目标分支修改 `.seg/` 不当次生效。
- 实现 `snapshot_id`、captured_at、repository 和 target_kind 的稳定绑定。
- 用临时 Git 仓构造 Q1：同一 HEAD 两份暂存区、重命名、同 PR 改策略，以及缺基线、删 `.seg/`、未知版本、symlink 逃逸、本地脏 HEAD 审远端 PR 五类负例。
- 参考 `loopx-workflow/tests/unit/thin-shell/s0/review-findings.test.js` 的 head 漂移场景和 `tests/unit/helpers/m0-sandbox.js` 沙箱；将 `#235` 的固定提交作为显式真实仓回归，不读取其未提交工作树。
- 五类负例先失败，再实现为合法 `input_error` 报告；业务退出 0，strict 自测非零。
- 验证：内容树 ID 不同、旧新重命名路径均保留、策略仅来自 config base；固定真实提交与合成负例结果一致。

#### T05 — 五桶 Diff、污染与策略变更检测

- 实现 production/behavioral prose/test/spec/mechanical caller migration 五桶分类及文件、增删、净增统计。
- 检测 `.seg/**` 变更、运行态目录、凭据、绝对路径、自指 `bound_head` 收据、跟踪 symlink 越权。
- 先覆盖 `core/{a=>b}` 旧新路径、重命名分类、合法测试/文档迁移和误报困难负例。
- 验证：报告统计与 `numstat -z -M` 一致，污染证据绑定具体 blob/path，不修改工作树。

### 阶段 C：M0 Slice 0.2 — 形式化 VerifyTree 与确定性规则

#### T06 — 纯 TS 关系图与单调性求解器

- 实现有向图、传递闭包、最短反例路径、去除授权节点后的可达性、集合包含/相等/差集、差分违规不增和数值上下界比较。
- 用表驱动测试覆盖跨层链、网关绕过、入口漏扫、枚举失配、`write_max > read_max`、新增违规与存量违规；测试最短路径和无反例场景。
- 所有求解器输入均为普通数据结构，禁止 I/O；记录单次求解耗时。
- 验证：Q4 对应形式化用例返回精确 `formal_counterexample`，干净图无误报。

#### T07 — 架构图提取与五类形式化不变量适配

- 从 TS/JS/Python import、调用和声明事实构建图；接入 layers、non-bypass gateways、coverage entrypoints、contract symmetries。
- 独立枚举可执行入口全集 `U_entry` 与已扫描集合 `S_scanned`，差集进入 finding 和 `not_measured[]`。
- 覆盖 `sh('gh',...)`、单路径绕过、`bin/` 漏扫、合法授权适配器、合法跨层依赖和配额相等边界。
- 参考 `agent-lark-ui/agent-lark-ui/scripts/check-arch.mjs` 的既有架构边界，以及 `loopx-workflow` `#245`、agent-lark-ui `#62/#131` 的固定提交；`#83/#124/#136`、`#12359` 本地缺少完整快照，使用按文档构造的合成最小反例，并在 manifest 标为 `synthetic`，不得冒称原始 PR 回放。
- 验证：Q4 的网关绕过、入口漏扫、跨层依赖和读写配额不对称夹具全部命中，合法变体不误报。

#### T08 — VerifyTree DAG、剪枝、数据完备性与缓存

- **T08a DAG 完整性**：先实现唯一节点 ID、引用闭合、无环、共享依赖和孤儿节点校验，借鉴 `loopx` VerifyTree 类型与 `loopx-workflow` 的重复 ID/路径相交测试；非法 DAG 不得执行。
- **T08b 三态执行与计数**：实现 L0→L1→L2 调度和 `CLEAN`/`VERIFIED_FACT`/`AMBIGUOUS_SLICE`。CLEAN 必须有完备证据；检测器异常、证据缺失和灰区不得判为 clean。汇总四计数、缺失检测器、Level-A/B 状态、入口覆盖率和 telemetry，并验证计数守恒。
- **T08c 候选选择与缓存**：用 diff/glob/路径前缀相交选择受影响子树和测试，但全局入口分母、跨层不变量、策略和污染检查始终执行。实现可选 `node:sqlite` WAL 缓存，数据库仅位于 `<git-common-dir>/seg/seg.db`；缓存键包含三元组、配置/规则/检测器版本、checker 参数和输入摘要，输出引用不参与输入摘要。
- 测试 diamond DAG、共享节点、检测器抛错、部分证据、输入漂移、缓存损坏/清空和相同输入确定性；单检测器异常不拖垮全局，工作树零新增文件。
- 验证：Q6 离线/清缓存/异常隔离通过；记录冷暖和暖增量耗时，陈旧输入绝不会复用旧 clean 结论。

#### T09 — L1 文档、规模、棘轮与退场规则

- 实现 Markdown/README 相对链接、路径、CLI 命令、`REQ-*`/`ADR-*` 引用反查，区分活跃文档与归档 ADR。
- 实现薄入口行数、模块代码行/函数数棘轮、`seg-shortcut` 元数据与退场里程碑、retired path 复活检测。
- 先加入文档死链、合法代码引用、归档 ADR、授权 split、过期/畸形 shortcut、retired path 复活及对应困难负例。
- 验证：每条 finding 有不可变 revision 锚点；`#58` 修复差量、合规 ADR 瘦身不得误报。

### 阶段 D：M0 Slice 0.3 — AST、根因蓝图与插件壳

#### T10 — Level-A AST、克隆与测试质量检测

- 定义 `AstOraclePort`，用 `web-tree-sitter` 解析 TS/JS/Python；规范化函数骨架并生成 3-gram、MinHash 和 LSH 候选。
- 实现 `never_cut` 安全/权限断言净删、空断言、全 skip、无状态假 Mock 检测；无法可靠解析时输出 `insufficient`，不得猜成 clean。
- 先覆盖 7 处同构克隆、不同变量名、合法平台变体、合法安全新增、测试扩充和空测试负例。
- 验证：克隆候选含 AST 相似度与 blob 锚点，解析失败进入 `detector_errors`/`not_measured`。

#### T11 — 五维范围、收敛豁免、根因折叠与 10 KB 灰区包

- 实现 fast lane、scope drift、公共底座收敛豁免；按调用方迁移数、净 boilerplate 减少和旧模块物理删除识别 `#11639` 类收敛。`#11639` 使用本地合并提交 `e64dbd3366` 及其父提交派生真实 diff；agent-lark-ui `#56` 因缺少原始 head/时间线，使用按 01/07 指标构造的合成扩围样本并标记来源。
- **先做根因折叠**：沿 VerifyTree/依赖图/队列图查找最近公共架构支配层或在途底座，生成稳定 root-cause ID、`symptom_finding_ids` 和 `folded_into_root_cause_id`，再生成 canonical target、ordered steps、preserve、formal exit assertion 和固定 `blueprint_only_no_code_mutation` 槽位。
- **再做 preserve 正交分解**：按 hunk/符号/依赖证据剥离独立修复，禁止因同文件或同簇把无关修改并入根因。
- **最后做灰区打包**：实现目标偏离与跨栈双实现义务，按确定性优先级排序；使用 `Buffer.byteLength(..., "utf8")` 同时校验单条和整个数组，覆盖恰好 10240、10241、多字节字符及多条累计超限，超量 ID 进入 `not_measured[]`。
- 测试混合 PR 中正交修复进入 preserve、严重扩围高优预警、收敛大重构零误报、每条根因必有蓝图和 playbook slot；评论投影最多 3 条但完整报告不丢 finding。
- 验证：Q5 的收敛豁免、扩围、preserve、折叠和灰区包离线夹具通过，报告满足 Schema 与交叉引用完整性。

#### T12 — CLI 全命令、三个 Skills、Hooks 与 M0 准出

- 接通 `preflight` 的无 diff 基础模式、`check`、`review-lens` 的本地 PR 数据模式、`queue inspect`、`digest build` 的空队列明确 unavailable 占位，以及 `plugin install`、`self-test`。
- 从 04 生成/校验三个 Skill，单文件 `<=400 B`、description 合计 `293 B` 基线且总常驻描述 `<=500 B`。
- 实现幂等非阻塞 Git Hook 受管块，保留已有 hook；测试在临时 HOME、临时 Git 仓安装和执行。
- `seg self-test --strict-self-check` 运行五类破坏性输入及关键安全反例；引擎 CI 脚本执行架构守卫和 LOC 棘轮。增加退出码矩阵：clean/entropy/ambiguous/input_error/Schema 失败/检测器异常在业务入口均为 0 且 JSON 可解析，strict self-check 与真实 CLI 用法错误按约定非零。
- 参考 `loopx-workflow/.github/workflows/ci.yml` 和 `agent-lark-ui/agent-lark-ui/.github/workflows/ci.yml` 建立本仓 GitHub Actions：固定 Node 版本、`npm ci`、typecheck、test、build、self-test；真实仓回归不依赖 CI 中的兄弟目录。
- 运行 Q1、Q4、Q6 全量及 Q2/Q3/Q5 离线夹具；测量形式化 P95 `<=50 ms`、暖增量 P95 `<=500 ms`、冷启动 `<=3 s`。
- 验证：M0 全部命令和构建后入口可用、业务路径 100% Exit 0、工作树零污染、剥离 telemetry 后字节级确定。Q6 的降级部分由 T03 已完成，一分钟演练在本任务复核；M0 通过后按授权提交并推送里程碑。

### 阶段 E：M1 Slice 1.1 — 队列采集与去重

#### T13 — GitHub ETag、Worktree 与原生收据适配器

- 使用全局 `fetch` 只读请求 Open PR，支持 `GITHUB_TOKEN`/`GH_TOKEN`、分页、ETag/304、速率限制和显式 `as_of`；失败标记 stale/partial/unavailable，不伪造空队列。T17 采集真实 PR 元数据时可用已登录的 `gh api` 只读请求，但运行时不依赖 `gh`。
- 枚举本机 worktree、HEAD、索引和内容树；相同 target content/head 的远端 PR 与本地 worktree 只计一次，同时保留来源 refs。
- 参考 `loopx/loopx/capabilities/anti_entropy/contract.py` 的 v0 字段和测试，只读探测 `loopx_anti_entropy_receipt_v0`。先覆盖文件不存在、功能 off、Schema 不兼容、diff 不匹配、读取截断、仅部分 findings、有效 consumed 七种状态，再映射为 consumed/partial/unavailable/off；禁止写收据或维护审查计数。
- 用 mock fetch、临时多 worktree 和分页/限流/过期 fixture 先写测试；真实 `.loopx` 运行产物含机器路径，不直接作为公开 fixture 提交。
- 验证：Q3 同 head 去重、分页截断 `coverage: partial`、断网降级和收据只读消费通过。

#### T14 — 非传递队列图、符号碰撞与主题重叠

- 实现 clone candidate、depends_on、symbol collision、topic overlap、co-touch 边；边只表示直接证据，不把传递闭包误当直接冲突。
- 识别同文件真并发正交修复、关联折叠基线、混合 PR 和 duplicate topic；输出 preserve 与确定性 sequence。
- 先覆盖 `#12462`、`#12343` 类离线场景及无冲突/未知状态；本地没有二者的完整 PR 快照，先按文档中的“原子替换 + 类型化重试”和关联折叠语义构造合成 fixture，`#12343` 的本地提交只能作为旁证，不能冒充原始 PR。
- 验证：正交独立修复保护率 100%，未知不报“无冲突”，队列报告符合 Schema。

### 阶段 F：M1 Slice 1.2 — Shift-Left 路标

#### T15 — PreflightService 与在途底座复用

- 将 intent、候选 paths、能力目录和队列图合并到基础图，检查 canonical owner、在途 foundation、重复 topic、必经网关和 polyfill 退场条件。
- 输出非阻塞复用/等待/叠加路标及证据；离线或队列不可用时明确 data completeness，不阻塞编码。
- 按 `as_of` 回放 `#12359` 出现前、受阻期、第二波和底座就绪期四类 fixture；本地缺少原始 PR 映射时使用明确标注的合成时间序列，T17 经 GitHub 只读 API 补采后再增加 `live-pr-required` 回放。
- 验证：`preflight` P95 `<=200 ms`，Q2 在途底座场景返回正确时态路标，无在途队列时可独立运行。

### 阶段 G：M1 Slice 1.3 — Code Review 闭环

#### T16 — review-lens、引用物理反查与 PR 评论卡片

- `review-lens --pr <N>` 通过只读 GitHub 适配器解析不可变 head，再运行 VerifyTree 和队列比较；禁止用本地脏 HEAD 替代远端 PR head。head 绑定和 verdict 证据信任可参考 `loopx-workflow/lib/workflows/review.js`，但 SEG 不引入其审查轮次和核销状态。
- 实现 `verify-citations`：按 snapshot 的不可变 Git tree 校验 path、blob/revision、symbol、行号区间和 PR 编号；所有幻觉锚点必须拒绝。三个参考仓均无现成实现，因此按 T02 新协议开发，不能把 Workflow 的 VerifyTree 当作 citation verifier。
- 实现 `markdown-comment`：固定“旁路架构演进建议，不阻塞合入”声明，最多 3 条顶层根因，包含蓝图、preserve、形式化断言和必要的灰区问题；不直接发评论。
- 用真实 LLM verdict 形状的合成 fixture 测试有效/幻觉路径、越界行号、错误 revision、不一致 snapshot 和 PR 编号。
- 验证：Q5 幻觉锚点拦截率 100%，JSON/Markdown 契约稳定，SEG 不写 PR 评论或审查状态。

#### T17 — M1 本地固定 revision、真实 PR 补采与 Shadow 验收

- **本地回放**：通过 `SEG_REFERENCE_REPOS_ROOT=/Users/freecisco_yan/Documents/trae_projects` 显式启用真实仓测试，固定使用 manifest 中的完整 OID；至少覆盖 `#11639` 收敛 diff、`#235/#245/#239/#244` 输入自卫/head 绑定和 agent-lark-ui `#62/#131` 架构分母回归。禁止读取兄弟仓脏工作树作为验收输入。
- **GitHub 补采**：使用已登录的 `gh api` 只读获取 `loopx-project/loopx`（必要时核对 `JustinIanAI/loopx` fork）、`JustinIanAI/agent-lark-ui`、`JustinIanAI/loopx-workflow` 的 PR 元数据、head/base OID、文件列表、分页和可获得的 review 时间线，补齐 `#12359/#12462/#12343/#56` 及 `#83/#124/#136` 等缺失的 PR 证据。采集结果只存最小必要字段并记录获取时间；私有或不允许再分发的原始内容不进入公开仓库。
- **Shadow 联调**：先在本地固定快照运行，再在获得目标仓授权的 CI/环境中对 `loopx` 与 `agent-lark-ui` 做只读 Shadow；不向业务仓写报告、评论、缓存或 hook。与 `loopx-workflow` 的联调只验证 `workflow_delivery_view_v1` 契约、SEG 关闭/异常时的隔离和信息无损，不在本任务实现 W0。
- 验证 Q2/Q3/Q5：折叠与 preserve、时态队列、扩围/豁免、10 KB 灰区、引用闭环；测量 50 PR 缓存聚类 P95 `<=3 s`，核对分页覆盖和原生收据降级。
- 真实代码 diff、完整 PR 时间线、维护者信噪比是三种不同证据；缺少标注员/维护者验收时，对应子项保持阻塞，不得把本地 git-derived 或合成结果标成真实 Shadow/评论信噪比通过。

### 阶段 H：M2 Slice 2.1 — 精度深化

#### T18 — Level-B 精确引用与跨运行时词表对称

- 实现 `LevelBOraclePort` 和池化 TS/Python 精确符号引用；缺工具或不支持语言时输出 `off/partial/insufficient`，禁止猜测。
- 实现现代 TS 解构、重导出、别名、Python 引用、跨语言闭集枚举和无生产者死字面量检测。
- 为 `retire.symbol-residual-reference` 输出后置全树残留引用；无 Level-B 时明确 insufficient。
- 将 `loopx/tests/capabilities/test_anti_entropy.py` 及 native host/CLI validation 中的跨文件引用、删除优先、兼容缝和语法边界整理为 SEG 的语言无关测试表；只复制获准的最小 case 或独立重写，不把 Python pytest 引入运行时。
- 验证：现代 TS 解构历史误判为 0，困难负例不回归；可选 `SmtOraclePort` 仅在纯 TS 求解器被证明不足时添加，不引入重型默认二进制依赖。

### 阶段 I：M2 Slice 2.2 — 收敛摘要与消融

#### T19 — digest build 与跨 PR 顶层收敛方案单

- 按 since/as-of、稳定 phenomenon signature 和 root cause 聚合跨 PR 证据；达到 `min_occurrences_across_prs` 才生成收敛建议。
- 输出 Markdown 方案单：影响范围、跨 PR 证据、canonical target、分阶段步骤、preserve、形式化退出断言；不自动建单、改码或推送。
- 测试重复 PR 不重复计数、过期快照不进入当前聚合、阈值边界和无数据时的明确状态。

#### T20 — 盲法消融、性能复核与 M2 准出

- 在仓外冻结的留出集上比较 M1/M2 的检出精度、根因折叠、困难负例、耗时和 token 预算；可借鉴 `loopx-verify-trees` 的 manifest 固定、sealed judge 和盲法对照方法，但私有 suite、prompt 与 fixture 不得复制进本仓。
- 固定样本 manifest 摘要、引擎 revision、标签 `label_panel_hash` 和评测顺序；增加根因误并、正交修改误纳入、灰区包超限和引用幻觉困难负例。
- 无净增益的 Level-B 或重模块按 06 要求停用；保留测量数据和版本哈希。
- 验证：相对 M1 有可复核净增益，否则不晋升对应能力；M0/M1 回归全绿。

### 阶段 J：M3 Slice 3.1 — 分层准入与自动撤退

#### T21 — 规则反馈窗口、晋升和一分钟降级

- 定义 `seg_rule_feedback_v1` 文件输入：rule_id、PR/root cause 引用、`accepted|rejected|overturned`、observed_at；只消费宿主或评测系统导出的事实，不抓取/猜测审查状态。
- 实现按观察窗口计算推翻率，`>15%` 自动写 shadow override；`advisory_review`/`convergence_digest` 仅允许满足 07 对应证据通道的规则晋升。
- 测试阈值边界、空窗口、重复反馈去重、未知规则、过期反馈、坏输入 fail-closed 和一分钟内降级生效。
- 验证：可见规则均有准入证据，降级不影响其他规则，业务 Exit 0 和零评论计数写入。

### 阶段 K：M3 Slice 3.2 — Playbook 目录与最终验收

#### T22 — 高频现象指纹与只读 Playbook 目录

- 从脱敏后的高频 `phenomenon_signature` 建立标准目录，映射 `playbook_id`、适用规则、根因层级、蓝图摘要、preserve 要求和形式化验收断言。
- 不实现自动改码脚本、不调用商业服务；未知现象仍生成稳定 ID 和通用只读蓝图。
- 验证：每条 root cause 的槽位符合 Schema，同一现象跨 PR 指纹稳定，目录不包含样本仓私密数据。

#### T23 — Q1–Q6、Cohort A–D 与最终发布验收

- 运行全部单元、集成、E2E、性能、构建后 CLI 和插件安装测试；逐条核对 Q1–Q6，而不是只验证命令可启动。
- 按 07 冻结独立留出集标签与 `label_panel_hash`，确保标注/研发分离；历史回放的 `actual_rework_avoided` 记 0。
- 核对：形式化/暖增量/preflight/队列性能、Skill 字节数、零 token、零工作树污染、零业务阻塞事故、连续两个观察窗口推翻率 `<10%`。
- 验证：所有本地可自动证明项有命令输出；真实仓连续观察、人工盲评和外部留出证据单独签署。外部证据未齐时，只能标记“工程实现完成，运营准出未完成”。

## 7. `tasks.md` 跟踪格式

执行开始时按 T01–T23 建立顺序清单，每项包含：

```markdown
- [ ] T01 初始化 TypeScript monorepo 与测试闭环
  - 验证：npm test / npm run typecheck / npm run build
  - 状态：⏳
```

完成后改为：

```markdown
- [x] T01 初始化 TypeScript monorepo 与测试闭环
  - 验证：上述命令实际通过
  - 状态：✅
```

一次只推进一个任务；若验证失败，保留未勾选状态并修复。外部依赖任务显式记录阻塞原因，不能以本地 fixture 冒充完成。

## 8. 最终验证矩阵

| 验收 | 主要证据 |
|---|---|
| Q1 | 五类破坏性输入均为合法 `input_error`；三元组、重命名、Base-Trusted 和双暂存区测试 |
| Q2 | 四阶段 `as_of` 回放、200 ms 路标、7 处克隆折叠为一条根因及蓝图 |
| Q3 | 正交修复 preserve 100%、同 head 去重、分页 partial、50 PR 聚类性能 |
| Q4 | 五类形式化不变量最小反例、干净子树剪枝、50 ms 求解、零工作树污染 |
| Q5 | 扩围预警、`#11639` 豁免、10 KB 总包、引用幻觉 100% 拦截、固定只读执行模式 |
| Q6 | 断网/异常/清缓存/多宿主安装/一分钟降级、Skill 字节、Exit 0、缓存重建 |
| M2 | Level-B 解构误判归零、留出集净增益、无增益模块停用 |
| M3 | 晋升证据、`>15%` 自动撤退、两个观察窗口 `<10%`、首批 playbook 目录 |

## 9. 不在本计划范围内

- 不实现 W0–W3，不修改外部 `loopx-workflow`、`loopx` 或 `agent-lark-ui`，不改变其 Gate、AC、Goal、审查计数或原生收据；跨仓修改需另行确认。
- 不开发 Web UI、HTTP API、MCP Server、内置 LLM 调用、自动改码或自动 PR 评论。
- 不伪造真实仓 Shadow、维护者采纳率、独立留出集结果或商业收益。
- 不公开私有参考代码、私有评测 fixture、review 原文、本地路径或运行收据；不改变 GitHub 仓库可见性、不发布 npm 包。除 T01 建私有远端及里程碑推送外，不执行 force-push、删仓、改设置或其他破坏性 GitHub 操作。
