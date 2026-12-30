# 04｜SEG 核心配置、CLI 插件契约与 JSON Schema 规范（V1.0）

| 文档属性 | 规格说明 |
|---|---|
| 文档编号 | `SEG-04` |
| 权威层级 | **L2 机器契约与单一事实源（V1.0 定稿 · 零 MCP 纯 CLI 插件版）** |
| 关联文档 | [00 总览](../README.md) · [02 SEG PRD](../prd/02-seg-prd-v1.0.md) · [03 技术架构](./03-seg-technical-architecture-v1.0.md) · [05 Workflow 协同](./05-workflow-delivery-alignment-v1.0.md) · [06 实施计划](../plans/06-seg-implementation-plan-v1.0.md) |
| 版本与旁路策略 | 所有 JSON/YAML 顶层必带 `schema_version`；遇到未知 `schema_version` 内部状态机严格标记 `analysis_status: "input_error"`（绝不伪造 `CLEAN`），同时面向业务流水线 CLI 默认保持 **`Exit 0` 绝对旁路** |

---

## 1. `.seg/` 声明式形式化不变量与配置清单（Base-Trusted）

> **安全边界**：所有 `.seg/**` 文件在运行时强制从 `config_base_oid` 读取；若缺失可信基线或文件不可读，报告必须输出 `analysis_status: "input_error"` 并列出 `missing[]`（自测 `--strict-self-check` 下返回非零退出码）。严禁将动态缓存、收据或报告提交进 `.seg/`。

### 1.1 `.seg/architecture.yaml`（架构分层与形式化图不变量，`seg_architecture_v1`）

最小接入仅需 `project.id` 与 `layers`（`<= 30` 行），其余形式化断言可渐进开启：

```yaml
schema_version: "seg_architecture_v1"

project:
  id: "org/repository-name"
  behavioral_prose_globs:
    - "AGENTS.md"
    - "**/AGENTS.md"
    - "CLAUDE.md"
    - "skills/**/*.md"
    - ".github/workflows/**"
    - ".gitlab-ci.yml"
    - ".seg/**"
  # 形式化扫描分母完备律：ExecutableEntrypoints <= VerifiedSet（根除 #62->#131 漏扫 bin/）
  coverage_entrypoints:
    - "packages/**/src/**/*.{ts,js,py}"
    - "bin/**/*.{mjs,js,ts,py}"
    - "scripts/**/*.{mjs,js,ts,py}"

layers:
  - id: "core_domain"
    owner: "@arch-team"
    paths: ["packages/core/**", "src/domain/**"]
    may_depend_on: []
    never_cut: true
    forbid_io_imports: true

  - id: "infrastructure"
    owner: "@platform-team"
    paths: ["packages/infra/**", "src/adapters/**"]
    may_depend_on: ["core_domain"]
    never_cut: false

  - id: "application"
    owner: "@app-team"
    paths: ["packages/app/**", "src/workflows/**"]
    may_depend_on: ["core_domain", "infrastructure"]
    never_cut: false

  - id: "surfaces"
    owner: "@dx-team"
    paths: ["packages/surfaces/**", "bin/**"]
    may_depend_on: ["application", "core_domain"]
    file_code_lines_warning: 300

# 轻量级形式化图不变量（由内置纯 TS Datalog/单调性求解器 <50ms 求证并输出最小反例路径）
formal_invariants:
  # 1. 必经权威网关不变量：reaches_{G \ auth_gateway}(from_layers, protected_sink) == false
  non_bypass_gateways:
    - id: "INV-GH-ADAPTER"
      from_layers: ["application", "surfaces"]
      protected_sink_pattern: "sh\\(['\"]gh['\"]|child_process.*gh\\s"
      must_pass_through: ["packages/infra/src/github-queue.ts"]
  # 2. 跨端契约对称与配额相容律（防死枚举值与 #12359 >256KiB 自读写拒绝）
  contract_symmetries:
    - id: "INV-RECEIPT-QUOTA"
      kind: "numeric_le"
      left_const: "src/runtime/receipt_writer.py#MAX_WRITE_BYTES"
      right_const: "src/runtime/receipt_reader.py#MAX_READ_BYTES"
  # 3. 跨运行时闭集词表；locator 为 path#Symbol，producer/consumer 均可有多个
  twin_groups:
    - id: "order-status"
      producers: ["web/status.ts#STATUS"]
      consumers: ["server/status.py#Status"]
      allowed_variants: ["legacy_external_code"]

upstream_catalogs:
  - namespace: "upstream-core"
    snapshot_path: ".seg/upstreams/core-capabilities.json"
```

`layers: []` 是合法的最小初始声明，表示尚未配置架构层；分析必须产生 `architecture_layers_not_declared`，不得把它解释为“所有代码同层且架构健康”。每个已声明层的 `id` 与 `paths` 仍为必填。

### 1.2 `.seg/capabilities.yaml`（单一权威能力、在途底座与下游 Polyfill，`seg_capabilities_v1`）

```yaml
schema_version: "seg_capabilities_v1"

capabilities:
  - id: "safe_state_io"
    name: "Fail-Closed Local State File I/O"
    category: "technical_primitive"
    status: "active"                  # active | in_flight | retiring | retired
    canonical_owner: "@core-runtime"  # 唯一权威；旧 owner 字段仅为兼容输入保留
    canonical_paths: ["src/runtime/safe_state_io.py"]
    exported_symbols: ["read_safe_state", "write_safe_state_atomic"]
    allowed_variants:
      - path: "apps/desktop/src-tauri/src/fs_guard.rs"
        owner: "@desktop-team"
        reason: "Rust 原生宿主零 Python 运行时依赖边界"
        review_expires: "2027-06-30"

  - id: "polyfill_topic_conflict_check"
    kind: "polyfill"
    downstream_polyfill: true
    category: "cross_cutting"
    status: "active"
    owner: "@workflow-team"
    owned_paths: ["lib/polyfills/topic-conflict/**"]
    target_upstream:
      namespace: "upstream-core"
      capability_id: "pr-topic-dedup"
      min_status: "active"
    parity_test: "tests/polyfills/topic-conflict.parity.test.ts"
    retire_when:
      upstream_declared_and_ready: true
      parity_suite_passed: true

  - id: "foundation_topic_contract"
    status: "in_flight"
    canonical_owner: "@core-runtime"
    canonical_paths: ["src/runtime/topic_contract.py"]
    in_flight:                     # 可选；未知 health 必须输出 wait/unknown，不得解释为不存在
      change_id: "synthetic:foundation"
      health: "blocked"            # ready | blocked | unknown
      as_of: "2026-12-29T06:00:00Z"
      paths: ["src/runtime/topic_contract.py"]
      refs: ["synthetic:foundation:blocked"]
```

### 1.3 `.seg/budgets.yaml`（激励相容预算、目标偏离预警与阈值收敛配置，`seg_budgets_v1`）

```yaml
schema_version: "seg_budgets_v1"

fast_lane:
  max_production_files: 10
  max_production_net_additions: 500
  max_production_deletions: 300

# 目标偏离与扩围高优预警（针对 agent-lark-ui #56 31 commits / +11,513行 / $206.67，旁路预警不卡合入）
scope_drift_alert:
  max_commits_per_pr: 12
  max_production_net_additions: 1500
  max_non_mechanical_files: 20

# 公共底座收敛豁免（保护 #11639 类跨栈净删旧模块的架构收敛）
foundation_convergence_exemption:
  enabled: true
  min_caller_files_migrated: 3
  require_net_boilerplate_reduction: true

# 阈值聚合生成「顶层架构收敛方案单」的触发门槛
convergence_digest_trigger:
  min_occurrences_across_prs: 2
  max_top_root_causes_per_pr_comment: 3

# 行为散文与插件自身常驻上下文预算（零 MCP 模式下宿主常驻仅 ~300 B）
prose_and_docs:
  seg_host_cold_start_max_bytes: 500    # 零 MCP 模式下 3 Skill 描述实测仅 293 B
  repo_root_agents_md_warn_bytes: 12000
  skill_entry_max_bytes: 400
  active_adr_warn_count: 12

module_ratchet:
  base_authorized_splits: []
  ceilings:
    "src/control_plane/live_decision.py":
      max_code_lines: 650
      max_functions: 42
```

### 1.4 `.seg/review.yaml`（可信评论可见性与仓库内收紧策略，`seg_review_v1`）

```yaml
schema_version: "seg_review_v1"
comment:
  include_shadow_preview: false       # init 生成的首次试用配置为 true；不是规则晋升
  # preview_rule_ids: ["example.rule"] # 可选；省略表示全部 shadow，提供时至少一个有效 ID
disabled_rules:                       # 可选；只能禁用/收紧，不能在仓库内自我晋升
  - rule_id: "example.rule"
    reason: "known false positive in this repository"
```

该文件与其他 `.seg/**` 配置一样只从 `config_base_oid` 读取；PR 默认使用 `pull.base_oid`。未提供文件时等价于 `include_shadow_preview: false` 且无额外禁用规则。`--trial` 仅对本次 review 强制开启 shadow 预览，不写回配置、不改变 `rule_lifecycle`、不产生晋升收据；trusted `disabled_rules` 与本地 override 合并时始终优先，本地状态不能重新启用已被基线禁用的规则。

`review-lens` 的 `review_comment` 投影使用下方协议 schema 的 `#/$defs/reviewCommentProjection`。`presentation_mode` 为 `advisory_only | trial`，`trial_root_cause_ids` 列出本次包含试用 shadow finding 的根因；被 `preview_rule_ids` 排除且没有正式 advisory finding 的根因以 `rule_not_in_preview` 记入 `omitted_root_causes`，不得把“评论为空”解释为 clean。

CI 报告直接持久化 `review-lens --format json` 的完整信封，并可从同一份 JSON 的 `review_comment.markdown` 生成 Markdown；stderr 单独保存，不另造报告 schema、不重新运行第二次分析。示例 workflow 只上传这些产物，不申请评论写权限或自动回写 PR。

---

## 2. 统一机器协议 JSON Schema（V1.0 · 单一可执行权威源）

覆盖全部 7 类机器协议对象：
1. `seg_evaluation_report_v1`：`EntropyVerifyTree` 分层诊断报告（含 `verify_tree_summary`、顶层根因折叠 `root_causes[]`、只读 `remediation_blueprint`、商业化预留槽 `commercial_playbook_slot` 与宿主 LLM 最小证明义务 `ambiguous_obligations[]`）；
2. `seg_queue_view_v1`：跨 PR 与本地 Worktree 分时队列关系与独立修复保护视图；
3. `workflow_delivery_view_v1`：Workflow 按 AC 逐项只读交付视图；
4. `seg_upstream_catalog_v1`：上游核心仓只读能力目录导出快照；
5. `seg_llm_adjudication_v1`：宿主/Code Review LLM 待反查引用输入；
6. `seg_citation_check_v1`：逐项物理锚点反查结果；
7. `seg_preflight_result_v1`：意图、候选路径、能力目录、可选架构/快照与队列证据合并后的非阻塞路标及完整性声明。

未解析的 `config_base_oid`、`diff_base_oid`、`target_content_oid` 使用 `null`，且只能出现在 `input_error` 报告中，禁止以全零或伪造 OID 绑定成功。每个 `ambiguous_obligations[]` 切片及其整个数组的 UTF-8 JSON 总包均不得超过 10240 字节；超限项由应用层确定性移入 `data_completeness.not_measured[]`。PR 评论/advisory 投影最多展示 3 条顶层根因，但完整 JSON 诊断不得因此丢弃 finding 或证据。

### 2.1 统一可执行 JSON Schema（Draft 2020-12）

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://seg.local/schemas/seg-protocols-v1.0.schema.json",
  "oneOf": [
    { "$ref": "#/$defs/seg_evaluation_report_v1" },
    { "$ref": "#/$defs/seg_queue_view_v1" },
    { "$ref": "#/$defs/workflow_delivery_view_v1" },
    { "$ref": "#/$defs/seg_upstream_catalog_v1" },
    { "$ref": "#/$defs/seg_llm_adjudication_v1" },
    { "$ref": "#/$defs/seg_citation_check_v1" },
    { "$ref": "#/$defs/seg_preflight_result_v1" },
    { "$ref": "#/$defs/seg_rule_feedback_v1" }
  ],
  "$defs": {
    "reviewCommentProjection": {
      "type": "object",
      "additionalProperties": false,
      "required": ["root_causes", "omitted_root_cause_ids", "omitted_root_causes", "markdown"],
      "properties": {
        "root_causes": { "type": "array", "items": { "$ref": "#/$defs/rootCauseNode" } },
        "omitted_root_cause_ids": { "type": "array", "items": { "type": "string" } },
        "omitted_root_causes": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["root_cause_id", "reason"],
            "properties": {
              "root_cause_id": { "type": "string" },
              "reason": { "enum": ["rule_not_advisory", "rule_not_in_preview", "comment_limit"] }
            }
          }
        },
        "presentation_mode": { "enum": ["advisory_only", "trial"] },
        "trial_root_cause_ids": { "type": "array", "items": { "type": "string" } },
        "markdown": { "type": "string" }
      }
    },
    "nonEmptyString": { "type": "string", "minLength": 1 },
    "uniqueStringList": {
      "type": "array",
      "items": { "$ref": "#/$defs/nonEmptyString" },
      "uniqueItems": true
    },
    "nullableOid": {
      "oneOf": [
        { "type": "string", "$ref": "#/$defs/nonEmptyString", "pattern": "^[0-9a-f]{40,64}$" },
        { "type": "null" }
      ]
    },
    "snapshotBinding": {
      "type": "object",
      "additionalProperties": false,
      "required": ["snapshot_id", "repository", "config_base_oid", "diff_base_oid", "target_kind", "target_content_oid", "captured_at"],
      "properties": {
        "snapshot_id": { "$ref": "#/$defs/nonEmptyString" },
        "repository": { "$ref": "#/$defs/nonEmptyString" },
        "config_base_oid": { "$ref": "#/$defs/nullableOid" },
        "diff_base_oid": { "$ref": "#/$defs/nullableOid" },
        "target_kind": { "enum": ["remote_pr_head", "commit", "staged", "worktree", "integration_tree", "intent_only"] },
        "target_content_oid": { "$ref": "#/$defs/nullableOid" },
        "pr_number": { "type": "integer", "minimum": 1 },
        "pr_goal_anchor": { "$ref": "#/$defs/nonEmptyString" },
        "captured_at": { "type": "string", "format": "date-time" }
      }
    },
    "diffBucket": {
      "type": "object",
      "additionalProperties": false,
      "required": ["files", "additions", "deletions", "net_additions"],
      "properties": {
        "files": { "type": "integer", "minimum": 0 },
        "additions": { "type": "integer", "minimum": 0 },
        "deletions": { "type": "integer", "minimum": 0 },
        "net_additions": { "type": "integer" }
      }
    },
    "evidenceAnchor": {
      "type": "object",
      "additionalProperties": false,
      "required": ["evidence_id", "role", "kind", "uri", "revision", "locator"],
      "properties": {
        "evidence_id": { "$ref": "#/$defs/nonEmptyString" },
        "role": { "enum": ["supporting", "counter", "missing"] },
        "kind": { "enum": ["code_symbol", "file_range", "in_flight_pr", "worktree", "spec_doc", "upstream_catalog", "native_receipt", "formal_invariant"] },
        "uri": { "$ref": "#/$defs/nonEmptyString" },
        "revision": { "$ref": "#/$defs/nonEmptyString" },
        "locator": { "$ref": "#/$defs/nonEmptyString" },
        "blob_oid": { "$ref": "#/$defs/nonEmptyString" },
        "ast_jaccard": { "type": "number", "minimum": 0, "maximum": 1 },
        "target_oid": { "$ref": "#/$defs/nonEmptyString" },
        "path": { "$ref": "#/$defs/nonEmptyString" },
        "line": { "type": "integer", "minimum": 1 },
        "symbol": { "$ref": "#/$defs/nonEmptyString" },
        "resolved_target": { "$ref": "#/$defs/nonEmptyString" }
      }
    },
    "remediationBlueprint": {
      "type": "object",
      "additionalProperties": false,
      "required": ["canonical_target", "strategy_summary", "ordered_steps", "preserve", "formal_exit_assertion"],
      "properties": {
        "canonical_target": { "$ref": "#/$defs/nonEmptyString" },
        "strategy_summary": { "$ref": "#/$defs/nonEmptyString" },
        "ordered_steps": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/nonEmptyString" } },
        "preserve": { "$ref": "#/$defs/uniqueStringList" },
        "formal_exit_assertion": { "$ref": "#/$defs/nonEmptyString" }
      }
    },
    "rootCauseNode": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "root_cause_id", "level", "category", "severity", "title", "causal_explanation",
        "symptom_finding_ids", "remediation_blueprint", "commercial_playbook_slot"
      ],
      "properties": {
        "root_cause_id": { "$ref": "#/$defs/nonEmptyString" },
        "level": { "enum": ["L0_ARCHITECTURE", "L1_MODULE_CONTRACT"] },
        "category": { "type": "string", "pattern": "^E([1-9]|1[0-2])$" },
        "severity": { "enum": ["S0", "S1", "S2", "S3"] },
        "title": { "$ref": "#/$defs/nonEmptyString" },
        "causal_explanation": { "$ref": "#/$defs/nonEmptyString" },
        "formal_counterexample": { "type": "array", "items": { "$ref": "#/$defs/nonEmptyString" } },
        "symptom_finding_ids": { "$ref": "#/$defs/uniqueStringList" },
        "remediation_blueprint": { "$ref": "#/$defs/remediationBlueprint" },
        "commercial_playbook_slot": {
          "type": "object",
          "additionalProperties": false,
          "required": ["phenomenon_signature", "playbook_id", "execution_mode"],
          "properties": {
            "phenomenon_signature": { "$ref": "#/$defs/nonEmptyString" },
            "playbook_id": { "$ref": "#/$defs/nonEmptyString" },
            "execution_mode": { "const": "blueprint_only_no_code_mutation" }
          }
        }
      }
    },
    "ambiguousObligation": {
      "type": "object",
      "additionalProperties": false,
      "required": ["obligation_id", "tree_node_id", "question_for_host_llm", "goal_alignment_check", "slice_bytes", "candidate_locators"],
      "properties": {
        "obligation_id": { "$ref": "#/$defs/nonEmptyString" },
        "tree_node_id": { "$ref": "#/$defs/nonEmptyString" },
        "question_for_host_llm": { "$ref": "#/$defs/nonEmptyString" },
        "goal_alignment_check": { "$ref": "#/$defs/nonEmptyString" },
        "slice_bytes": { "type": "integer", "minimum": 1, "maximum": 10240 },
        "candidate_locators": { "$ref": "#/$defs/uniqueStringList" }
      }
    },
    "segFinding": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "finding_id", "fingerprint", "rule_id", "rule_version", "rule_lifecycle",
        "tree_level", "category", "secondary_categories", "severity", "basis",
        "analysis_method", "title", "evidence", "preserve"
      ],
      "properties": {
        "finding_id": { "$ref": "#/$defs/nonEmptyString" },
        "fingerprint": { "type": "string", "pattern": "^seg-fp1-[0-9a-f]{16}$" },
        "rule_id": { "$ref": "#/$defs/nonEmptyString" },
        "rule_version": { "$ref": "#/$defs/nonEmptyString" },
        "rule_lifecycle": { "enum": ["proposed", "shadow", "advisory_review", "convergence_digest", "deprecated"] },
        "tree_level": { "enum": ["L0", "L1", "L2"] },
        "folded_into_root_cause_id": { "$ref": "#/$defs/nonEmptyString" },
        "category": { "type": "string", "pattern": "^E([1-9]|1[0-2])$" },
        "secondary_categories": {
          "type": "array",
          "items": { "type": "string", "pattern": "^E([1-9]|1[0-2])$" },
          "uniqueItems": true
        },
        "severity": { "enum": ["S0", "S1", "S2", "S3"] },
        "basis": { "enum": ["formal_proof", "deterministic_fact", "structural_candidate", "insufficient"] },
        "analysis_method": { "enum": ["formal_datalog", "monotonic_diff", "deterministic_l0", "deterministic_la", "deterministic_lb", "prose_ast"] },
        "title": { "$ref": "#/$defs/nonEmptyString" },
        "evidence": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/evidenceAnchor" } },
        "preserve": { "$ref": "#/$defs/uniqueStringList" }
      }
    },
    "seg_evaluation_report_v1": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "schema_version", "engine_version", "bypass_contract", "mode", "analysis_status",
        "snapshot", "verify_tree_summary", "foundation_exemption_applied", "diff_buckets",
        "data_completeness", "missing", "root_causes", "findings", "ambiguous_obligations",
        "detector_errors", "guidance"
      ],
      "properties": {
        "schema_version": { "const": "seg_evaluation_report_v1" },
        "engine_version": { "$ref": "#/$defs/nonEmptyString" },
        "bypass_contract": { "const": "non_blocking_exit_0" },
        "mode": { "enum": ["shadow", "advisory_review", "convergence_digest"] },
        "analysis_status": { "enum": ["clean", "entropy_detected", "ambiguous_needs_host_llm", "input_error"] },
        "snapshot": { "$ref": "#/$defs/snapshotBinding" },
        "verify_tree_summary": {
          "type": "object",
          "additionalProperties": false,
          "required": ["total_nodes", "pruned_clean_nodes", "verified_fact_nodes", "ambiguous_slice_nodes"],
          "properties": {
            "total_nodes": { "type": "integer", "minimum": 1 },
            "pruned_clean_nodes": { "type": "integer", "minimum": 0 },
            "verified_fact_nodes": { "type": "integer", "minimum": 0 },
            "ambiguous_slice_nodes": { "type": "integer", "minimum": 0 }
          }
        },
        "foundation_exemption_applied": { "type": "boolean" },
        "diff_buckets": {
          "type": "object",
          "additionalProperties": false,
          "required": ["production_code", "behavioral_prose", "test_code", "spec_docs", "mechanical_caller_migration"],
          "properties": {
            "production_code": { "$ref": "#/$defs/diffBucket" },
            "behavioral_prose": { "$ref": "#/$defs/diffBucket" },
            "test_code": { "$ref": "#/$defs/diffBucket" },
            "spec_docs": { "$ref": "#/$defs/diffBucket" },
            "mechanical_caller_migration": { "$ref": "#/$defs/diffBucket" }
          }
        },
        "data_completeness": {
          "type": "object",
          "additionalProperties": false,
          "required": ["git_trees", "formal_graph", "lang_level_a", "lang_level_b", "open_pr_queue", "native_receipts", "entrypoint_coverage_ratio", "not_measured"],
          "properties": {
            "git_trees": { "enum": ["full", "partial"] },
            "formal_graph": { "enum": ["full", "partial"] },
            "lang_level_a": { "enum": ["full", "partial"] },
            "lang_level_b": { "enum": ["full", "partial", "off"] },
            "open_pr_queue": { "enum": ["full", "partial", "stale", "unavailable"] },
            "native_receipts": { "enum": ["consumed", "partial", "unavailable", "off"] },
            "entrypoint_coverage_ratio": { "type": "number", "minimum": 0, "maximum": 1 },
            "not_measured": { "$ref": "#/$defs/uniqueStringList" }
          }
        },
        "missing": { "$ref": "#/$defs/uniqueStringList" },
        "root_causes": { "type": "array", "items": { "$ref": "#/$defs/rootCauseNode" } },
        "findings": { "type": "array", "items": { "$ref": "#/$defs/segFinding" } },
        "ambiguous_obligations": { "type": "array", "items": { "$ref": "#/$defs/ambiguousObligation" } },
        "detector_errors": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["detector_id", "message"],
            "properties": {
              "detector_id": { "$ref": "#/$defs/nonEmptyString" },
              "message": { "$ref": "#/$defs/nonEmptyString" }
            }
          }
        },
        "guidance": {
          "type": "object",
          "additionalProperties": false,
          "required": ["recommended_route", "summary"],
          "properties": {
            "recommended_route": { "enum": ["no_action", "reuse_canonical", "wait_or_stack_foundation", "emit_review_comment", "queue_convergence_ticket", "host_llm_adjudicate", "fix_input_source"] },
            "summary": { "$ref": "#/$defs/nonEmptyString" },
            "cli_followup": { "$ref": "#/$defs/nonEmptyString" }
          }
        },
        "telemetry": {
          "type": "object",
          "additionalProperties": false,
          "required": ["formal_solver_ms", "verify_tree_total_ms"],
          "properties": {
            "formal_solver_ms": { "type": "number", "minimum": 0 },
            "verify_tree_total_ms": { "type": "number", "minimum": 0 }
          }
        }
      },
      "allOf": [
        {
          "if": {
            "anyOf": [
              { "properties": { "snapshot": { "type": "object", "properties": { "config_base_oid": { "type": "null" } }, "required": ["config_base_oid"] } } },
              { "properties": { "snapshot": { "type": "object", "properties": { "diff_base_oid": { "type": "null" } }, "required": ["diff_base_oid"] } } },
              { "properties": { "snapshot": { "type": "object", "properties": { "target_content_oid": { "type": "null" } }, "required": ["target_content_oid"] } } }
            ]
          },
          "then": { "properties": { "analysis_status": { "const": "input_error" } } }
        }
      ]
    },
    "seg_queue_view_v1": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schema_version", "snapshot_id", "base_oid", "as_of", "coverage", "missing", "changes", "edges", "preserve", "sequence"],
      "properties": {
        "schema_version": { "const": "seg_queue_view_v1" },
        "snapshot_id": { "$ref": "#/$defs/nonEmptyString" },
        "base_oid": { "$ref": "#/$defs/nonEmptyString" },
        "as_of": { "type": "string", "format": "date-time" },
        "coverage": { "enum": ["full", "partial", "stale", "unavailable"] },
        "missing": { "$ref": "#/$defs/uniqueStringList" },
        "changes": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["id", "source_kind", "target_content_oid", "role", "health"],
            "properties": {
              "id": { "$ref": "#/$defs/nonEmptyString" },
              "source_kind": { "enum": ["remote_pr", "local_worktree", "local_input"] },
              "target_content_oid": { "$ref": "#/$defs/nonEmptyString" },
              "head_oid": { "$ref": "#/$defs/nonEmptyString" },
              "content_oid": { "type": ["string", "null"] },
              "base_oid": { "type": ["string", "null"] },
              "refs": { "$ref": "#/$defs/uniqueStringList" },
              "as_of": { "type": "string", "format": "date-time" },
              "coverage": { "enum": ["full", "partial", "stale", "unavailable"] },
              "repository": { "$ref": "#/$defs/nonEmptyString" },
              "pr_number": { "type": "integer", "minimum": 1 },
              "worktree_path": { "$ref": "#/$defs/nonEmptyString" },
              "dirty": { "type": "boolean" },
              "base": { "$ref": "#/$defs/nonEmptyString" },
              "role": { "enum": ["foundation", "point_fix", "consumer", "independent", "unknown"] },
              "health": { "enum": ["ready", "blocked", "unknown"] },
              "health_evidence_ref": { "$ref": "#/$defs/nonEmptyString" },
              "files": { "$ref": "#/$defs/uniqueStringList" },
              "symbols": { "$ref": "#/$defs/uniqueStringList" },
              "topics": { "$ref": "#/$defs/uniqueStringList" },
              "depends_on": { "$ref": "#/$defs/uniqueStringList" },
              "root_id": { "$ref": "#/$defs/nonEmptyString" },
              "foundation_id": { "$ref": "#/$defs/nonEmptyString" },
              "mixed": { "type": "boolean" },
              "hunks": {
                "type": "array",
                "items": {
                  "type": "object",
                  "additionalProperties": false,
                  "required": ["path", "start", "end"],
                  "properties": {
                    "path": { "$ref": "#/$defs/nonEmptyString" },
                    "start": { "type": "integer", "minimum": 0 },
                    "end": { "type": "integer", "minimum": 0 },
                    "symbols": { "$ref": "#/$defs/uniqueStringList" },
                    "topics": { "$ref": "#/$defs/uniqueStringList" },
                    "depends_on": { "$ref": "#/$defs/uniqueStringList" },
                    "independent": { "type": "boolean" },
                    "preserve": { "$ref": "#/$defs/uniqueStringList" }
                  }
                }
              }
            }
          }
        },
        "edges": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["from", "to", "kind", "refs"],
            "properties": {
              "from": { "$ref": "#/$defs/nonEmptyString" },
              "to": { "$ref": "#/$defs/nonEmptyString" },
              "kind": { "enum": ["clone_candidate", "depends_on", "symbol_collision", "topic_overlap", "co_touch"] },
              "refs": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/nonEmptyString" }, "uniqueItems": true }
            }
          }
        },
        "preserve": { "$ref": "#/$defs/uniqueStringList" },
        "sequence": { "type": "array", "items": { "$ref": "#/$defs/nonEmptyString" } },
        "relationships": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["from", "to", "relationship", "conflict", "refs"],
            "properties": {
              "from": { "$ref": "#/$defs/nonEmptyString" },
              "to": { "$ref": "#/$defs/nonEmptyString" },
              "relationship": { "enum": ["orthogonal", "conflict", "depends_on", "topic_overlap", "clone_candidate", "unknown"] },
              "conflict": { "enum": ["none", "symbol_collision", "hunk_overlap", "unknown"] },
              "refs": { "$ref": "#/$defs/uniqueStringList" }
            }
          }
        },
        "readiness": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["id", "status", "reason"],
            "properties": {
              "id": { "$ref": "#/$defs/nonEmptyString" },
              "status": { "enum": ["ready", "blocked", "unknown"] },
              "reason": { "$ref": "#/$defs/nonEmptyString" }
            }
          }
        },
        "parallel_groups": { "type": "array", "items": { "$ref": "#/$defs/uniqueStringList" } },
        "transitive_closure": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["from", "to", "kind", "path", "refs"],
            "properties": {
              "from": { "$ref": "#/$defs/nonEmptyString" },
              "to": { "$ref": "#/$defs/nonEmptyString" },
              "kind": { "const": "depends_on" },
              "path": { "type": "array", "minItems": 3, "items": { "$ref": "#/$defs/nonEmptyString" } },
              "refs": { "$ref": "#/$defs/uniqueStringList" }
            }
          }
        },
        "fold_groups": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["kind", "key", "change_ids"],
            "properties": {
              "kind": { "enum": ["shared_root", "foundation"] },
              "key": { "$ref": "#/$defs/nonEmptyString" },
              "change_ids": { "$ref": "#/$defs/uniqueStringList" }
            }
          }
        },
        "mixed_changes": { "$ref": "#/$defs/uniqueStringList" },
        "mixed_status": { "enum": ["full", "partial", "unknown"] },
        "mixed_unknown_changes": { "$ref": "#/$defs/uniqueStringList" },
        "data_gaps": { "$ref": "#/$defs/uniqueStringList" },
        "errors": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["code", "message"],
            "properties": {
              "code": { "$ref": "#/$defs/nonEmptyString" },
              "message": { "$ref": "#/$defs/nonEmptyString" },
              "status": { "type": "integer" },
              "page": { "type": "integer", "minimum": 1 }
            }
          }
        }
      }
    },
    "seg_preflight_result_v1": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schema_version", "analysis_status", "mode", "intent", "paths", "as_of", "non_blocking", "root_causes", "foundations", "preserve", "source_refs", "guidance", "signposts", "coverage", "data_completeness"],
      "properties": {
        "schema_version": { "const": "seg_preflight_result_v1" },
        "analysis_status": { "const": "ready" },
        "mode": { "enum": ["intent_only", "evidence_assisted"] },
        "intent": { "type": "string" },
        "paths": { "$ref": "#/$defs/uniqueStringList" },
        "as_of": { "type": "string", "format": "date-time" },
        "non_blocking": { "const": true },
        "root_causes": { "type": "array" },
        "foundations": { "$ref": "#/$defs/uniqueStringList" },
        "preserve": { "$ref": "#/$defs/uniqueStringList" },
        "source_refs": { "$ref": "#/$defs/uniqueStringList" },
        "guidance": {
          "type": "object",
          "additionalProperties": false,
          "required": ["recommended_route", "summary"],
          "properties": {
            "recommended_route": { "$ref": "#/$defs/nonEmptyString" },
            "summary": { "$ref": "#/$defs/nonEmptyString" }
          }
        },
        "signposts": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["id", "kind", "subject", "severity", "confidence", "evidence_refs", "action", "source_as_of", "blocking"],
            "properties": {
              "id": { "type": "string", "pattern": "^preflight:[a-z]+:[a-f0-9]{16}$" },
              "kind": { "enum": ["reuse", "wait", "overlap", "migrate", "none"] },
              "subject": { "$ref": "#/$defs/nonEmptyString" },
              "severity": { "enum": ["info", "warning"] },
              "confidence": { "enum": ["high", "medium", "low"] },
              "evidence_refs": { "type": "array", "minItems": 1, "items": { "$ref": "#/$defs/nonEmptyString" }, "uniqueItems": true },
              "action": { "$ref": "#/$defs/nonEmptyString" },
              "source_as_of": { "type": "string", "format": "date-time" },
              "blocking": { "const": false }
            }
          }
        },
        "coverage": {
          "type": "object",
          "additionalProperties": false,
          "required": ["as_of", "open_pr_queue", "formal_graph", "base_graph", "capabilities", "upstream_catalog", "candidate_paths", "git_diff", "missing", "not_measured"],
          "properties": {
            "as_of": { "type": "string", "format": "date-time" },
            "open_pr_queue": { "enum": ["full", "partial", "stale", "unavailable"] },
            "formal_graph": { "enum": ["full", "partial", "stale", "unavailable"] },
            "base_graph": { "enum": ["full", "partial", "stale", "unavailable"] },
            "capabilities": { "enum": ["full", "partial", "stale", "unavailable"] },
            "upstream_catalog": { "enum": ["full", "partial", "stale", "unavailable"] },
            "candidate_paths": { "enum": ["full", "partial", "stale", "unavailable"] },
            "git_diff": { "const": "unavailable" },
            "missing": { "$ref": "#/$defs/uniqueStringList" },
            "not_measured": { "$ref": "#/$defs/uniqueStringList" }
          }
        },
        "data_completeness": {
          "type": "object",
          "additionalProperties": false,
          "required": ["open_pr_queue", "formal_graph", "base_graph", "capabilities", "upstream_catalog", "candidate_paths", "git_diff", "missing", "not_measured", "native_receipts"],
          "properties": {
            "open_pr_queue": { "enum": ["full", "partial", "stale", "unavailable"] },
            "formal_graph": { "enum": ["full", "partial", "stale", "unavailable"] },
            "base_graph": { "enum": ["full", "partial", "stale", "unavailable"] },
            "capabilities": { "enum": ["full", "partial", "stale", "unavailable"] },
            "upstream_catalog": { "enum": ["full", "partial", "stale", "unavailable"] },
            "candidate_paths": { "enum": ["full", "partial", "stale", "unavailable"] },
            "git_diff": { "const": "unavailable" },
            "missing": { "$ref": "#/$defs/uniqueStringList" },
            "not_measured": { "$ref": "#/$defs/uniqueStringList" },
            "native_receipts": { "const": "off" }
          }
        }
      }
    },
    "workflow_delivery_view_v1": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schema_version", "feature_id", "contract_ref", "integration_snapshot_id", "items", "readiness", "next_action"],
      "properties": {
        "schema_version": { "const": "workflow_delivery_view_v1" },
        "feature_id": { "$ref": "#/$defs/nonEmptyString" },
        "contract_ref": { "$ref": "#/$defs/nonEmptyString" },
        "integration_snapshot_id": { "$ref": "#/$defs/nonEmptyString" },
        "items": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["ac_id", "freshness", "result", "refs"],
            "properties": {
              "ac_id": { "$ref": "#/$defs/nonEmptyString" },
              "freshness": { "enum": ["current", "stale", "unknown"] },
              "result": { "enum": ["passed", "failed", "blocked", "not_run", "unverified"] },
              "refs": { "$ref": "#/$defs/uniqueStringList" }
            }
          }
        },
        "readiness": { "enum": ["unmet", "unknown", "ready_for_acceptance"] },
        "next_action": { "$ref": "#/$defs/nonEmptyString" }
      }
    },
    "seg_upstream_catalog_v1": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schema_version", "namespace", "source_repository", "exported_at_revision", "capabilities"],
      "properties": {
        "schema_version": { "const": "seg_upstream_catalog_v1" },
        "namespace": { "$ref": "#/$defs/nonEmptyString" },
        "source_repository": { "$ref": "#/$defs/nonEmptyString" },
        "exported_at_revision": { "$ref": "#/$defs/nonEmptyString" },
        "capabilities": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["capability_id", "status", "entry_protocols", "cli_entrypoints", "summary"],
            "properties": {
              "capability_id": { "$ref": "#/$defs/nonEmptyString" },
              "status": { "enum": ["active", "in_flight", "retiring", "retired"] },
              "entry_protocols": { "$ref": "#/$defs/uniqueStringList" },
              "cli_entrypoints": { "$ref": "#/$defs/uniqueStringList" },
              "summary": { "$ref": "#/$defs/nonEmptyString" }
            }
          }
        }
      }
    },
    "seg_rule_feedback_v1": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schema_version", "entries"],
      "properties": {
        "schema_version": { "const": "seg_rule_feedback_v1" },
        "as_of": { "type": "string", "format": "date-time" },
        "window_days": { "type": "integer", "minimum": 1, "maximum": 3650 },
        "window": {
          "type": "object",
          "additionalProperties": false,
          "required": ["start", "end"],
          "properties": {
            "start": { "type": "string", "format": "date-time" },
            "end": { "type": "string", "format": "date-time" }
          }
        },
        "entries": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["event_id", "repository", "pr_number", "root_cause_id", "rule_id", "verdict", "observed_at"],
            "properties": {
              "event_id": { "$ref": "#/$defs/nonEmptyString" },
              "repository": { "$ref": "#/$defs/nonEmptyString" },
              "pr_number": { "type": "integer", "minimum": 1 },
              "root_cause_id": { "$ref": "#/$defs/nonEmptyString" },
              "rule_id": { "$ref": "#/$defs/nonEmptyString" },
              "verdict": { "enum": ["upheld", "overturned", "accepted", "rejected"] },
              "observed_at": { "type": "string", "format": "date-time" }
            }
          }
        }
      }
    },
    "citationLocator": {
      "type": "object",
      "additionalProperties": false,
      "required": ["citation_id"],
      "properties": {
        "citation_id": { "$ref": "#/$defs/nonEmptyString" },
        "path": { "$ref": "#/$defs/nonEmptyString" },
        "revision": { "$ref": "#/$defs/nonEmptyString" },
        "snapshot_id": { "$ref": "#/$defs/nonEmptyString" },
        "repository": { "$ref": "#/$defs/nonEmptyString" },
        "head_oid": { "$ref": "#/$defs/nonEmptyString" },
        "blob_oid": { "$ref": "#/$defs/nonEmptyString" },
        "symbol": { "$ref": "#/$defs/nonEmptyString" },
        "start_line": { "type": "integer", "minimum": 1 },
        "end_line": { "type": "integer", "minimum": 1 },
        "pr_number": { "type": "integer", "minimum": 1 }
      }
    },
    "resolvedCitationAnchor": {
      "type": "object",
      "additionalProperties": false,
      "required": ["path", "revision"],
      "properties": {
        "path": { "$ref": "#/$defs/nonEmptyString" },
        "revision": { "$ref": "#/$defs/nonEmptyString" },
        "repository": { "$ref": "#/$defs/nonEmptyString" },
        "symbol": { "$ref": "#/$defs/nonEmptyString" },
        "start_line": { "type": "integer", "minimum": 1 },
        "end_line": { "type": "integer", "minimum": 1 },
        "pr_number": { "type": "integer", "minimum": 1 },
        "blob_oid": { "$ref": "#/$defs/nonEmptyString" }
      }
    },
    "seg_llm_adjudication_v1": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schema_version", "snapshot_id", "citations"],
      "properties": {
        "schema_version": { "const": "seg_llm_adjudication_v1" },
        "snapshot_id": { "$ref": "#/$defs/nonEmptyString" },
        "repository": { "$ref": "#/$defs/nonEmptyString" },
        "pr_number": { "type": "integer", "minimum": 1 },
        "head_oid": { "$ref": "#/$defs/nonEmptyString" },
        "citations": { "type": "array", "items": { "$ref": "#/$defs/citationLocator" } }
      }
    },
    "seg_citation_check_v1": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schema_version", "snapshot_id", "all_valid", "citations"],
      "properties": {
        "schema_version": { "const": "seg_citation_check_v1" },
        "snapshot_id": { "$ref": "#/$defs/nonEmptyString" },
        "all_valid": { "type": "boolean" },
        "citations": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["citation_id", "valid"],
            "properties": {
              "citation_id": { "$ref": "#/$defs/nonEmptyString" },
              "valid": { "type": "boolean" },
              "resolved_anchor": { "$ref": "#/$defs/resolvedCitationAnchor" },
              "reason": { "$ref": "#/$defs/nonEmptyString" }
            },
            "allOf": [
              {
                "if": { "properties": { "valid": { "const": true } }, "required": ["valid"] },
                "then": {
                  "properties": { "resolved_anchor": { "$ref": "#/$defs/resolvedCitationAnchor" } },
                  "required": ["resolved_anchor"]
                },
                "else": {
                  "properties": { "reason": { "$ref": "#/$defs/nonEmptyString" } },
                  "required": ["reason"]
                }
              }
            ]
          }
        }
      }
    }
  }
}
```

### 2.2 经 Schema 校验的协议样例（构造样例）

#### 样例 A：`seg_evaluation_report_v1`（展示 `VerifyTree` 剪枝 + 顶层根因折叠 + 只读方案蓝图 + 商业化槽位）
```json
{
  "schema_version": "seg_evaluation_report_v1",
  "engine_version": "1.0.0",
  "bypass_contract": "non_blocking_exit_0",
  "mode": "advisory_review",
  "analysis_status": "entropy_detected",
  "snapshot": {
    "snapshot_id": "snap-20261229-001",
    "repository": "org/demo-repo",
    "config_base_oid": "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
    "diff_base_oid": "9988776655443322110099887766554433221100",
    "target_kind": "remote_pr_head",
    "target_content_oid": "f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3b2a1f6e5",
    "pr_number": 123,
    "pr_goal_anchor": "加固业务模块状态文件读取防符号链接穿透",
    "captured_at": "2026-12-29T02:00:00Z"
  },
  "verify_tree_summary": {
    "total_nodes": 18,
    "pruned_clean_nodes": 13,
    "verified_fact_nodes": 4,
    "ambiguous_slice_nodes": 1
  },
  "foundation_exemption_applied": false,
  "diff_buckets": {
    "production_code": { "files": 2, "additions": 145, "deletions": 12, "net_additions": 133 },
    "behavioral_prose": { "files": 0, "additions": 0, "deletions": 0, "net_additions": 0 },
    "test_code": { "files": 1, "additions": 90, "deletions": 0, "net_additions": 90 },
    "spec_docs": { "files": 0, "additions": 0, "deletions": 0, "net_additions": 0 },
    "mechanical_caller_migration": { "files": 0, "additions": 0, "deletions": 0, "net_additions": 0 }
  },
  "data_completeness": {
    "git_trees": "full",
    "formal_graph": "full",
    "lang_level_a": "full",
    "lang_level_b": "off",
    "open_pr_queue": "full",
    "native_receipts": "consumed",
    "entrypoint_coverage_ratio": 1.0,
    "not_measured": []
  },
  "missing": [],
  "root_causes": [
    {
      "root_cause_id": "RC-ARCH-001",
      "level": "L0_ARCHITECTURE",
      "category": "E2",
      "severity": "S1",
      "title": "基础层安全状态 I/O 单一权威底座尚在途受阻，引发业务层散点重写底层原语",
      "causal_explanation": "因公共底座 gh:pr:18 尚处于读写配额不对称阻塞态，业务模块直接内联复制重解析点检查逻辑与 0x400 常量，将造成多处同步维护债",
      "formal_counterexample": [
        "SingleAuthority(safe_state_io) violated: {runtime/safe_state_io.py@gh:pr:18, module_b/store.py@gh:pr:19}"
      ],
      "symptom_finding_ids": ["SEG-E2-001"],
      "remediation_blueprint": {
        "canonical_target": "src/runtime/safe_state_io.py",
        "strategy_summary": "本业务 PR 照常推进不阻断；后续立项解除底座读写配额不对称后，将业务层重解析点样板统一收敛回 safe_state_io",
        "ordered_steps": [
          "1. 保持本 PR 中 module_b/store.py:160-185 的独立重试逻辑不变",
          "2. 修复底座 gh:pr:18 中 MAX_WRITE_BYTES > MAX_READ_BYTES 的配额不对称问题并合入",
          "3. 在后续收敛切片中将各业务模块内联 _is_reparse_point 替换为 read_safe_state"
        ],
        "preserve": ["module_b/store.py:160-185#independent-retry-fix"],
        "formal_exit_assertion": "SingleAuthority(safe_state_io) == 1 && Const(MAX_WRITE_BYTES) <= Const(MAX_READ_BYTES)"
      },
      "commercial_playbook_slot": {
        "phenomenon_signature": "cross-module-primitive-clone-with-in-flight-foundation",
        "playbook_id": "seg-pro.converge-scattered-io-primitive",
        "execution_mode": "blueprint_only_no_code_mutation"
      }
    }
  ],
  "findings": [
    {
      "finding_id": "SEG-E2-001",
      "fingerprint": "seg-fp1-8b3d41e9a02c771f",
      "rule_id": "cluster.boilerplate-clone-wave",
      "rule_version": "1.0.0",
      "rule_lifecycle": "advisory_review",
      "tree_level": "L2",
      "folded_into_root_cause_id": "RC-ARCH-001",
      "category": "E2",
      "secondary_categories": ["E1"],
      "severity": "S1",
      "basis": "structural_candidate",
      "analysis_method": "deterministic_la",
      "title": "module_b/store.py 新增 _is_reparse_point 与在途底座 gh:pr:18 结构克隆度 0.78",
      "evidence": [
        {
          "evidence_id": "EV-001",
          "role": "supporting",
          "kind": "code_symbol",
          "uri": "sym://module_b/store.py#_is_reparse_point",
          "revision": "f6e5d4c3b2a1f6e5d4c3b2a1f6e5d4c3b2a1f6e5",
          "locator": "module_b/store.py:88-153",
          "blob_oid": "79c0a42e9910",
          "ast_jaccard": 0.78
        }
      ],
      "preserve": ["module_b/store.py:160-185#independent-retry-fix"]
    }
  ],
  "ambiguous_obligations": [
    {
      "obligation_id": "OBL-001",
      "tree_node_id": "L1.variant-or-duplicate",
      "question_for_host_llm": "核实 module_b/store.py 是否存在零依赖隔离约束必须保留独立 I/O 原语，抑或可收敛至 safe_state_io",
      "goal_alignment_check": "确认当前改动未偏离 PR 声明目标『加固业务模块状态文件读取』",
      "slice_bytes": 2480,
      "candidate_locators": ["module_b/store.py:88-185", "src/runtime/safe_state_io.py:24-108"]
    }
  ],
  "detector_errors": [],
  "guidance": {
    "recommended_route": "emit_review_comment",
    "summary": "业务 PR 旁路放行（Exit 0）；Code Review 可将 RC-ARCH-001 折叠根因与收敛思路附入 PR 评论区",
    "cli_followup": "seg verify-citations --snapshot snap-20261229-001"
  },
  "telemetry": {
    "formal_solver_ms": 18.2,
    "verify_tree_total_ms": 194.6
  }
}
```

#### 样例 B：`seg_queue_view_v1`
```json
{
  "schema_version": "seg_queue_view_v1",
  "snapshot_id": "snap-20261229-001",
  "base_oid": "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
  "as_of": "2026-12-29T02:00:00Z",
  "coverage": "full",
  "missing": [],
  "changes": [
    { "id": "gh:pr:18", "source_kind": "remote_pr", "target_content_oid": "tree-18", "role": "foundation", "health": "blocked", "health_evidence_ref": "review/pr-18/changes-requested" },
    { "id": "gh:pr:19", "source_kind": "remote_pr", "target_content_oid": "tree-19", "role": "point_fix", "health": "unknown" },
    { "id": "gh:pr:20", "source_kind": "remote_pr", "target_content_oid": "tree-20", "role": "independent", "health": "ready", "health_evidence_ref": "ci/pr-20/green" }
  ],
  "edges": [
    { "from": "gh:pr:19", "to": "gh:pr:18", "kind": "clone_candidate", "refs": ["ast-minhash/0.78/store.py:88-153"] },
    { "from": "gh:pr:19", "to": "gh:pr:20", "kind": "co_touch", "refs": ["file-overlap/operator_provider.py"] }
  ],
  "preserve": [
    "gh:pr:19/module_b/store.py:160-185",
    "gh:pr:20/runtime/locator_retry.py:10-95"
  ],
  "sequence": ["unblock_foundation:gh:pr:18", "preserve_independent:gh:pr:20", "converge_point_fix_later:gh:pr:19"]
}
```

#### 样例 C：`workflow_delivery_view_v1`
```json
{
  "schema_version": "workflow_delivery_view_v1",
  "feature_id": "project-progress",
  "contract_ref": "specs/features/project-progress/04-contract.md@sha256:aaaa",
  "integration_snapshot_id": "integration-42",
  "items": [
    { "ac_id": "AC-1", "freshness": "current", "result": "passed", "refs": ["run-31"] },
    { "ac_id": "AC-2", "freshness": "current", "result": "failed", "refs": ["run-32"] }
  ],
  "readiness": "unmet",
  "next_action": "修复原生 UUID 身份解析并重跑 AC-2，保留 AC-1 有效证据"
}
```

#### 样例 D：`seg_upstream_catalog_v1`
```json
{
  "schema_version": "seg_upstream_catalog_v1",
  "namespace": "example-core",
  "source_repository": "example-project/core",
  "exported_at_revision": "45ceeb687c",
  "capabilities": [
    {
      "capability_id": "anti-entropy-governance",
      "status": "active",
      "entry_protocols": ["example_anti_entropy_receipt_v0"],
      "cli_entrypoints": ["example anti-entropy inspect", "example anti-entropy verify"],
      "summary": "Deterministic AST delete-first retirement and ghost-code hygiene oracle"
    }
  ]
}
```

---

## 3. 零 MCP 纯 CLI 命令面与 3 个超薄插件 Skill 模板

> **零 MCP 极致低熵收益**：移除 MCP Server 后，常驻工具 Schema 开销为 **`0 B`**；3 份超薄 Skill 注入宿主的 `description` 合计仅 **`293 B`**（磁盘源码含末尾换行合计 **`1,104 B`**，单份均 `<= 400 B`）。所有命令面向业务工作流默认 **`Exit 0` 旁路返回**。

### 3.1 标准 CLI 接口契约

```bash
# 1. 开工前 Shift-Left 形式化路标（<200ms，Exit 0）
seg preflight --intent "<task-summary>" [--paths <dir1,dir2>] --format json

# 2. 本地编码/Git Hook 非阻塞自顶向下 VerifyTree 快检（<500ms，Exit 0）
seg check [--target worktree|staged|head] [--goal "<intent>"] --format json

# 3. 供 Code Review Agent 调用的 PR 反熵透镜与评论卡片生成（Exit 0）
seg review-lens --pr <number> [--goal "<pr-title-or-contract>"] --format <json|markdown-comment>

# 4. 对宿主/Code Review LLM 语义兜底结论做本地不可变 Git Tree 物理反查（Post-Check）
seg verify-citations --snapshot <snapshot-id> --input <llm-adjudication.json> --format json

# 5. 分时跨 PR 队列视图与阈值聚合架构收敛方案单生成
seg queue inspect [--as-of <iso-utc>] --format json
seg digest build [--since 14d] --format markdown

# 6. 一键安装多宿主插件壳（超薄 Skills + 非阻塞 Git Hooks）与引擎严格自测
seg plugin install --target <dir> --host <claude|codex|antigravity|cursor|generic> [--with-git-hooks]
seg self-test --strict-self-check

# 7. 紧急降级：仅写入 <git-common-dir>/seg/rule-overrides.json，下一次调用生效
seg rule demote --rule <rule-id> --reason <text> --format json
seg rule feedback --input <feedback.json> [--report <frozen-report.json>] [--apply] [--as-of <RFC3339>] [--window-days <N>] [--cwd <dir>] --format json
seg rule promote --rule <rule-id> --evidence <evidence.json> [--cwd <dir>] --format json

# 8. 只读现象目录：稳定指纹、适用规则、preserve 与形式化验收断言
seg playbook list [--rule <rule-id>] --format json
seg playbook show --playbook <playbook-id> --format json
```

Playbook 目录只提供通用蓝图和 `blueprint_only_no_code_mutation` 槽位，不联网、不执行自动改码，也不回显 PR、仓库、本地路径或评论内容。未知规则或现象使用 `seg-pro.general-architecture-convergence`；已知现象的跨 PR 稳定指纹不包含 target path。

`rule feedback` 默认仅 dry-run；只有显式 `--apply` 才写入 common-dir override。窗口为 `[start,end]`，默认截至当前时刻的 30 天；event_id 先去重，同 PR+root_cause+rule 以窗口内最新 observed_at 裁决，同时间冲突 fail-closed。推翻率严格大于 `0.15` 才写入 `enabled:false, lifecycle:"shadow"`。`rule promote` 只接受通过外部证据门的输入，不因命令调用本身晋升。

### 3.2 3 个 `<= 400 B` 超薄 Skill 模板（常驻描述合计 `293 B`）

#### `skills/seg-preflight/SKILL.md`（`361 B` / 含末尾换行 `362 B`）
```markdown
---
name: seg-preflight
description: Shift-left 200ms formal architecture and in-flight foundation signpost before coding (non-blocking).
---
Before creating modules or branching, run `seg preflight --intent "<task>" --format json`. Check `root_causes` and `guidance` to reuse canonical owners or align with in-flight foundations without reinventing primitives.
```

#### `skills/seg-dev-guard/SKILL.md`（`350 B` / 含末尾换行 `351 B`）
```markdown
---
name: seg-dev-guard
description: Non-blocking top-down VerifyTree entropy check during coding and before commit via seg CLI.
---
Before committing, run `seg check --target staged --format json`. Review top-level `root_causes` and `ambiguous_obligations`; keep runtime state out of Git and never edit `.seg/` baselines to mask architectural drift.
```

#### `skills/seg-review-lens/SKILL.md`（`390 B` / 含末尾换行 `391 B`）
```markdown
---
name: seg-review-lens
description: Code review anti-entropy lens folding symptoms into top-level architecture blueprints for PR comments.
---
During PR code review, run `seg review-lens --pr <N> --format json`. Adjudicate `ambiguous_obligations` against PR goals, verify anchors via `seg verify-citations`, and post top `root_causes` + `remediation_blueprint` as a non-blocking PR note.
```

---

## 4. 核心形式化与确定性规则字典（V1.0 权威清单）

| Rule ID | 树层级 | 类别 | 严重度 | 验证方法 | 判定条件与向上归因边界 |
|---|---:|---:|---:|---|---|
| `gov.fail-closed-baseline-missing` | L0 | E9 | S0 | `deterministic_l0` | 缺可信 `config_base_oid`、`.seg/` 不可读或未知 `schema_version`（内部置 `input_error` 不伪造 `clean`，外层保持旁路 `Exit 0`） |
| `gov.policy-or-baseline-mutation` | L0 | E9 | S1 | `monotonic_diff` | 待审分支修改 `.seg/**`（当次不自生效，提示架构 Owner 关注） |
| `gov.coverage-denominator-gap` | L0 | E9 | S1 | `formal_datalog` | 可执行入口集合未完全落入扫描分母 $U_{\text{entry}} \not\subseteq S_{\text{scanned}}$（防 `#62→#131` 漏扫 `bin/`） |
| `arch.forbidden-layer-import` | L0 | E8 | S1 | `formal_datalog` | 传递闭包存在禁止跨层依赖路径，直接输出最短反例链 |
| `arch.pure-layer-io-import` | L0 | E8 | S1 | `formal_datalog` | `forbid_io_imports: true` 分层可达 I/O 或子进程原语 |
| `arch.adapter-bypass-surface` | L0 | E8 | S1 | `formal_datalog` | 违反必经网关不变量 $\text{reaches}_{G \setminus A_{\text{auth}}}(e, s)$（防 `#245` `sh('gh',...)` 与 `#83/#124/#136` 绕过） |
| `arch.surface-thickness-warning` | L1 | E8 | S2 | `deterministic_l0` | 薄入口单文件代码行超预警线 |
| `budget.pr-scope-circuit-breaker` | L1 | E7 | S1 | `monotonic_diff` | 未命中底座豁免且显著超出 `scope_drift_alert`（防 `#56` 扩围偏离目标，生成高优收敛提醒） |
| `vocab.contract-symmetry-broken` | L1 | E4 | S1 | `formal_datalog` | 跨端生产者/消费者枚举集合不等或读写配额常量违反对偶约束（防 `#12359` `>256KiB` 自读写拒绝） |
| `vocab.cross-runtime-twin-drift` | L1 | E4 | S1 | `deterministic_la` | Python/TS 共享闭集枚举集合失步或存在无生产者死字面量 |
| `prose.cold-start-budget-exceeded` | L1 | E10 | S1 | `prose_ast` | 插件常驻注入描述或根行为散文超预算 |
| `prose.dead-code-or-spec-reference` | L1 | E10 | S1 | `prose_ast` | 活跃文档/README 中的链接、路径、CLI 命令、`REQ-*`/`ADR-*` 死链（承接 HeyDeer 19.6% 漂移） |
| `prose.active-adr-ceiling-warning` | L1 | E10 | S2 | `prose_ast` | 活跃 ADR 数超参考预警线或归档状态非法 |
| `ratchet.module-ceiling-exceeded` | L1 | E6 | S2 | `monotonic_diff` | 模块规模突破基线棘轮且无基线授权拆分 |
| `ratchet.shortcut-expired-or-malformed` | L1 | E6 | S1 | `deterministic_l0` | `// seg-shortcut:` 缺元数据或已过退场里程碑 |
| `retire.retired-path-reintroduced` | L1 | E6 | S1 | `monotonic_diff` | `status: retired` 路径在增量中复活 |
| `retire.symbol-residual-reference` | L2 | E6 | S1 | `deterministic_lb` | 退场符号在后置全树仍有引用（缺 Level-B 时输出 `insufficient`） |
| `polyfill.retirement-ready` | L1 | E6 | S2 | `deterministic_l0` | 下游 Polyfill 对应上游能力已就绪且对等测试通过 |
| `cluster.boilerplate-clone-wave` | L2 | E2 | S1 | `deterministic_la` | 新增函数骨架与队列/在途底座 AST MinHash $\hat{J}_{\text{ast}} \ge 0.55$（向上折叠至 L0 单源缺失根因） |
| `cluster.exact-symbol-collision` | L2 | E3 | S1 | `deterministic_la` | 与活跃 Open PR / 本地 Worktree 并发修改同一生产符号 |
| `cluster.duplicate-topic-in-flight` | L0 | E3 | S1 | `deterministic_l0` | 同 `topic_key` 存在并行在途变更且无 `--stack-on` |
| `gov.never-cut-assertion-removed` | L2 | E11 | S0 | `deterministic_la` | `never_cut: true` 模块净删安全/权限断言或测试文件无替代 |
| `verify.stateless-mock-or-empty-test` | L2 | E11 | S2 | `deterministic_la` | 新增测试 `0` 断言、全 `skip` 或无状态假 Mock 外部契约 |
| `pollute.runtime-or-secret-tracked` | L2 | E12 | S0 | `deterministic_l0` | Git 跟踪树出现运行态目录、凭据、绝对路径、自指 `bound_head` 收据或 symlink 越权路径 |
