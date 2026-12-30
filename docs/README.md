# SEG：软件熵增治理

SEG（Software Entropy Governance）帮助团队在本地提交和 GitHub PR 中发现架构越界、范围膨胀、重复实现、契约漂移、测试质量下降等熵增问题，并把零散告警整理成少量优先根因和整改建议。

它只做只读分析，不自动修改业务代码，也不会替代人工评审。

## 产品特性

- **接入简单**：`seg init` 生成最小配置；缺少 capabilities/budgets 时使用安全默认值。
- **面向 PR**：固定 PR base/head，输出文件、符号、证据锚点、根因和整改蓝图。
- **自上而下分析**：覆盖架构分层、网关、契约、能力、预算、依赖范围、AST 克隆、测试质量和运行时污染。
- **可信基线**：`.seg/**` 从 Git base tree 读取，当前 PR 不能通过修改自己的配置临时放宽规则。
- **默认不阻塞**：业务分析保持旁路 Exit 0；需要把内部错误作为失败时，显式使用 `--strict-self-check`。
- **Agent 友好**：CLI 提供稳定 JSON，可结合宿主 Agent 判断灰区问题并校验引用。
- **CI 报告产物**：可上传 JSON、Markdown 和 stderr，不需要 PR 写权限。

## 安装

要求 Node.js `>= 22.22` 和 Git。

### 当前开发版：从源码运行

```bash
git clone https://github.com/JustinIanAI/anti-entropy.git
cd anti-entropy
npm ci
npm run build

# 在当前 shell 中提供 seg 命令
alias seg="node $PWD/packages/surfaces/dist/cli/seg.js"
seg --help
```

也可以不设置 alias，直接使用 `node /path/to/anti-entropy/packages/surfaces/dist/cli/seg.js`。

### npm 发布后

首个 `@seg/surfaces@0.1.0` 尚未正式发布。发布后可在目标仓库安装：

```bash
npm install --save-dev @seg/surfaces@0.1.0
npx seg --help
```

本地 tarball 安装已经验证，但不等同于 npm 已发布。

## 快速开始

在目标 Git 仓库中初始化：

```bash
cd /path/to/your-repo
seg init
```

先提交生成的可信配置，再分析后续代码改动：

```bash
git add .seg/architecture.yaml .seg/review.yaml
git commit -m "chore: initialize SEG"

# 修改代码后检查工作树
seg check --target worktree > /tmp/seg-report.json
```

注意：

- 未提交的 `.seg` 修改不会在当次分析中生效。
- `layers: []` 表示尚未声明架构层，架构覆盖会标记为未测量，不代表架构完整。
- PRD、RFC、ADR 是架构决策背景，不会被自动转换成可信架构规则；架构配置应随正式架构变更经过评审后更新。

分析 GitHub PR：

```bash
GITHUB_TOKEN=<token> seg review-lens \
  --pr <PR_NUMBER> \
  --format json \
  > /tmp/seg-pr-report.json
```

`--repo <owner/name>` 可在无法从 `origin` 推断仓库时显式传入。SEG 会在缺少 Git 对象时自动补取，不要求本地工作树干净。命令只生成报告，不会自动发表 PR 评论。

## 应用场景

| 场景 | 使用方式 |
|---|---|
| 新项目建立反熵基线 | 执行 `seg init`，先提交最小 `.seg` 配置，再按需补充架构层、网关和预算 |
| 编码前了解既有能力与冲突 | 使用 `seg preflight --intent "<目标>" --paths "<候选文件>"` |
| 提交前自查 | 使用 `seg check --target staged` 或 `--target worktree` |
| PR Code Review | 使用 `seg review-lens --pr <N>`，查看根因、证据、灰区义务和整改建议 |
| GitHub CI 留档 | 复制 [PR 报告产物 workflow](../examples/ci/github/pr-review.yml)，下载 JSON、Markdown 和 stderr |
| Agent 自动接入与出报告 | 让 Agent 按 [AGENTS.md](../AGENTS.md) 的意图流程执行 |

## 文档入口

- [产品需求与规则分类](./prd/02-seg-prd-v1.0.md)
- [技术架构](./design/03-seg-technical-architecture-v1.0.md)
- [CLI、配置和 JSON Schema](./design/04-seg-contracts-and-schemas-v1.0.md)
- [评测、基准与规则晋升](./plans/07-benchmark-and-promotion-v1.0.md)
- [实证评估与研究边界](./research/01-empirical-evidence-and-assessment-v1.0.md)

接入或分析过程中遇到问题时，交给 Agent 阅读 [AGENTS.md](../AGENTS.md)；其中包含命令选择、报告解析、失败处理和禁止事项。
