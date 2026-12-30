# SEG：让软件演进保持低熵

SEG（Software Entropy Governance）是一个面向 Git 仓库和 GitHub PR 的软件熵增治理工具。它关注的不只是单行代码风格，而是持续交付中逐渐出现的架构旁路、重复实现、契约漂移、范围膨胀、测试质量下降和文档失真，并将零散告警尽量归纳为少量优先根因与整改思路。

SEG 以纯 CLI 和稳定 JSON 为主要接口，不要求 MCP Server，也不依赖内置大模型 API。它只做只读分析并提出建议，不会自动修改业务代码，也不会替代人工 Code Review。

## 为什么需要 SEG

多人或多 Agent 并行开发时，每个局部改动都可能合理，但合在一起可能出现：

- 同一能力在多个模块重复实现，缺少明确的单一归属；
- 新代码绕过既有网关、权威适配器或架构分层；
- 生产者、消费者和跨端契约逐渐失配；
- PR 范围偏离原始目标，或多个在途工作同时修改同一组能力；
- 测试仍能通过，却出现空断言、无意义跳过或关键权限断言被删除；
- 文档、代码引用和真实实现逐渐脱节。

SEG 的设计重点是 **尽早发现、基于证据归因、承认未知、低噪声交付**：

1. **Shift-Left**：编码前查询已有能力、候选路径和在途底座，减少重复造轮子。
2. **不可变证据**：本地分析绑定 Git tree，PR 固定 base/head；可信 `.seg/**` 默认从基线读取，当前 PR 不能通过修改自己的配置临时放宽规则。
3. **自顶向下归因**：从架构、模块和契约延伸到 AST 克隆、符号碰撞等底层症状，优先输出根因，而不是堆叠告警。
4. **人机分工**：静态工具处理可证明的事实；无法确定的业务语义作为灰区义务交给人和 Agent，并可校验其引用是否真实存在。
5. **默认旁路**：业务分析通常保持 Exit 0，不阻断提交或 PR；内部输入错误必须在报告中明确标记，不能伪装成“无问题”。

## 适用场景

| 场景 | 能做什么 |
| --- | --- |
| 新项目建立反熵基线 | 生成最小 `.seg` 配置，按需声明真实架构层、网关和预算 |
| 编码前预检 | 了解已有实现、候选文件冲突和在途工作，避免重复建设 |
| 提交前自查 | 分析暂存区、工作树或指定 HEAD 区间的增量变化 |
| GitHub PR Review | 固定 PR base/head，输出根因、证据锚点、灰区义务和整改蓝图 |
| CI 留档 | 上传同一次分析产生的 JSON、Markdown 和 stderr，不需要 PR 写权限 |
| Agent 辅助审查 | 通过 JSON 调用 SEG，结合 PR 目标判断灰区项，再校验结论引用 |

## 人类快速开始

### 环境要求

- Node.js `>= 22.22`
- Git
- 分析 GitHub PR 时，需要可访问目标仓库的 GitHub 凭据；可复用 `GITHUB_TOKEN` 或 `GH_TOKEN`

### 1. 从源码构建 CLI

```bash
git clone https://github.com/JustinIanAI/anti-entropy.git
cd anti-entropy
npm ci
npm run build

# 仅在当前 shell 中注册 seg
alias seg="node $PWD/packages/surfaces/dist/cli/seg.js"
seg --help
```

也可以直接运行：

```bash
node /path/to/anti-entropy/packages/surfaces/dist/cli/seg.js --help
```

当前仓库版本为 `0.1.0`，首个 npm 包尚未正式发布。若目标版本已经发布，也可以在业务仓库中使用：

```bash
npm install --save-dev @seg/surfaces@0.1.0
npx seg --help
```

本地 tarball 安装已经验证，但这不代表 npm 发布已经完成。

### 2. 在目标仓库初始化

```bash
cd /path/to/your-repo
seg init
```

`seg init` 不会覆盖已有配置。生成文件后，先将可信配置提交到仓库基线：

```bash
git add .seg/architecture.yaml .seg/review.yaml
git commit -m "chore: initialize SEG"
```

未提交的 `.seg` 修改不会在当次分析中生效。`layers: []` 表示尚未声明架构层，此时架构覆盖会标记为“未测量”，并不代表架构完整。

### 3. 检查本地改动

```bash
# 暂存区
seg check --target staged --format json > /tmp/seg-report.json

# 未提交工作树
seg check --target worktree --format json > /tmp/seg-report.json

# 当前 HEAD 相对指定 base
seg check --target head --base-oid <base-oid> --format json > /tmp/seg-report.json
```

编码前还可以先做预检：

```bash
seg preflight \
  --intent "<本次准备实现的目标>" \
  --paths "<候选文件或目录，多个用逗号分隔>" \
  --format json
```

### 4. 分析 GitHub PR

```bash
seg review-lens \
  --pr <PR_NUMBER> \
  --format json \
  > /tmp/seg-pr-report.json 2> /tmp/seg-pr-stderr.log
```

无法从 `origin` 推断仓库时，增加 `--repo <owner/name>`；目标仓库不在当前目录时，增加 `--cwd /path/to/your-repo`。

SEG 会使用 API 返回的精确 PR base/head，并在 Git 对象不足时隔离补取。不需要先清理工作树、切换到 PR head 或手动 fetch。命令只生成报告，不会自动发表 PR 评论。

需要直接生成 PR Markdown 时，可以使用：

```bash
seg review-lens --pr <PR_NUMBER> --format markdown-comment
```

### 5. 正确阅读结果

不要只看进程退出码，至少检查 JSON 中的：

- `analysis_status`
- `missing`、`detector_errors`
- `data_completeness`、`not_measured`
- `root_causes`、`findings`
- `ambiguous_obligations`
- `review_comment.markdown`（PR 报告）

`input_error`、检测失败或“未测量”都不能解释为检查通过。`--trial` 只用于显式预览 shadow 结果，不代表规则已正式晋升。

## 面向 Agent：安装与使用提示词

将下面内容复制给 Coding Agent，并替换尖括号中的路径和分析对象。下文的 `seg` 代表 `node <SEG_HOME>/packages/surfaces/dist/cli/seg.js`；若命令已加入 `PATH`，直接使用 `seg` 即可。

```text
你是我的 SEG 安装与分析助手。

目标仓库：<TARGET_REPO>
SEG 源码目录：<SEG_HOME>
分析对象：<worktree | staged | head | PR_NUMBER>
报告输出目录：<OUTPUT_DIR，未指定时使用目标仓库之外的临时目录>

请先阅读 <SEG_HOME>/AGENTS.md，并遵守其中的操作边界，然后完成任务：

1. 检查 Node.js、Git 和 SEG CLI：
   node <SEG_HOME>/packages/surfaces/dist/cli/seg.js --help
   如果 CLI 尚未构建，只在 <SEG_HOME> 中执行 `npm ci` 和 `npm run build`；
   不要在目标业务仓库执行 SEG 自身的开发测试或修改其依赖。

2. 如果目标仓库尚未初始化，运行：
   seg init --cwd <TARGET_REPO> --format json
   不要覆盖已有 .seg 配置，不要猜测或补造架构层。
   提醒我先将 .seg/architecture.yaml 和 .seg/review.yaml 提交到可信基线；
   除非我明确授权，不要自行 git commit。

3. 根据我选择的对象执行一次分析，并将 JSON 保存到输出目录：
   - worktree：
     seg check --cwd <TARGET_REPO> --target worktree --format json > <OUTPUT_DIR>/report.json
   - staged：
     seg check --cwd <TARGET_REPO> --target staged --format json > <OUTPUT_DIR>/report.json
   - head：
     seg check --cwd <TARGET_REPO> --target head --base-oid <BASE_OID> --format json > <OUTPUT_DIR>/report.json
   - GitHub PR：
     seg review-lens --pr <PR_NUMBER> --cwd <TARGET_REPO> \
       --format json > <OUTPUT_DIR>/report.json 2> <OUTPUT_DIR>/stderr.log
     无法从 origin 推断仓库时增加 --repo <OWNER/NAME>。
     只有我明确要求 trial 时才增加 --trial。
   如果 PR 报告中存在 review_comment.markdown，从同一份 report.json 原样保存
   <OUTPUT_DIR>/report.md，不要为了生成 Markdown 重新请求 PR 或再次分析。

4. 解析 JSON，而不是只看退出码。检查 analysis_status、missing、
   detector_errors、data_completeness、not_measured、root_causes、findings 和
   ambiguous_obligations。若为 input_error，先说明具体输入问题；不得回退分析本地 HEAD，
   不得把失败、缺数据或未测量改写成 clean。

5. 只对 ambiguous_obligations 做必要的源码语义复核。若生成 verdict JSON，使用同一
   report.json 运行 `seg verify-citations --input <OUTPUT_DIR>/verdict.json --snapshot <OUTPUT_DIR>/report.json`；未通过物理引用校验的文件、行号、符号或 OID
   不得写入最终结论。

6. 最终向我报告：分析对象和 base/head、analysis_status、检测错误与未测量范围、
   最多三个优先根因及整改建议、灰区项，以及实际生成的 report.json、report.md、
   stderr.log 路径。

约束：
- 不打印、记录或提交 GitHub token。
- 不自动调用 GitHub 写接口或发表 PR 评论，除非我另行明确授权。
- 不通过修改或删除 .seg 基线、删除测试/断言、降级规则来让报告变绿。
- 不把 shadow/trial 预览说成正式规则晋升，不把未测量项说成通过。
- 未经我要求，不修改业务代码；修复建议与实际代码变更必须分开。

只有我明确要求安装宿主 Skill 或 Git Hook 时，才执行：
seg plugin install --target <AGENT_CONFIG_DIR> --host <generic|claude|codex|antigravity|cursor>
```

更多 Agent 细节见 [AGENTS.md](AGENTS.md)。

## CI 与完整文档

- [完整用户与 CLI 指南](docs/README.md)
- [Agent 操作指南](AGENTS.md)
- [GitHub PR 报告产物 workflow](examples/ci/github/pr-review.yml)
- [产品需求与规则分类](docs/prd/02-seg-prd-v1.0.md)
- [技术架构](docs/design/03-seg-technical-architecture-v1.0.md)
- [CLI、配置和 JSON Schema](docs/design/04-seg-contracts-and-schemas-v1.0.md)
- [评测、基准与规则晋升](docs/plans/07-benchmark-and-promotion-v1.0.md)

CI 示例默认只申请 `contents: read` 和 `pull-requests: read`，上传 JSON、Markdown 与 stderr 产物。接入前需确保 `.seg` 可信配置已经进入 PR base；如果使用模板中的 npm 包，请先确认对应版本已经发布。
