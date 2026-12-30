# SEG Agent 操作指南

本指南供 Agent 帮用户在目标仓库安装、运行 SEG 并输出报告。若任务是修改 SEG 自身实现，还必须遵守该源码仓的 spec、任务计划和开发验收规则，不能把本指南当作降低开发标准的理由。

## 先确定执行环境

1. 确认目标仓库根目录、当前分支和用户要分析的对象：工作树、暂存区、HEAD 或 GitHub PR。
2. 确认 `seg` 是否在 `PATH`。否则使用已构建的 CLI：

   ```bash
   node /path/to/anti-entropy/packages/surfaces/dist/cli/seg.js --help
   ```

3. 若源码尚未构建，在 SEG 源码仓执行 `npm ci && npm run build`。不要在目标业务仓执行 SEG 自身的开发测试命令。
4. 报告优先写入用户指定目录；未指定时写到目标仓库之外的临时目录，避免把报告文件混入被分析 diff。
5. 不打印、记录或提交 GitHub token。PR 分析优先复用环境中的 `GITHUB_TOKEN` 或 `GH_TOKEN`。

## 按用户意图选择流程

### 安装或初始化

当用户说“接入 SEG / 安装 / 初始化 / 配置反熵检查”时：

```bash
seg init --cwd /path/to/target-repo --format json
```

- 无法从 `package.json` 或目录名推断合法 project id 时，询问用户或使用明确的 `--project-id <owner/name>`。
- `seg init` 使用独占创建，不覆盖已有 `.seg/architecture.yaml` 或 `.seg/review.yaml`。遇到“已存在”或 symlink 拒绝时停止重试，读取现有配置并向用户说明。
- 创建后提醒：必须先把 `.seg` 文件提交到可信基线，再分析后续改动；未提交配置不会在当次分析生效。
- 不要把 `layers: []` 改成猜测的分层，也不要声称架构已经覆盖完整。
- 用户要求声明架构时，只根据用户确认的目录事实填写层 `id`、`paths` 和依赖约束。PRD/RFC/ADR 只能作为建议依据，不能由 Agent 自动覆盖可信配置。

### 编码前预检

当用户准备改代码、新建模块或询问是否已有类似能力时：

```bash
seg preflight \
  --intent "<用户目标>" \
  --paths "<逗号分隔的候选路径>" \
  --format json
```

总结可复用能力、在途底座、潜在冲突和未测量项。不得把预检路标表述为完整 PR 检查或“无问题”证明。

### 本地改动检测

根据用户意图选择 target：

```bash
# 已暂存改动
seg check --target staged --format json > report.json

# 未提交工作树改动
seg check --target worktree --format json > report.json

# 当前 HEAD 相对指定 base
seg check --target head --base-oid <base-oid> --format json > report.json
```

未传 `--config-base` 时默认读取 `HEAD`。如果目标是分析某个历史 base，显式传可信的 `--config-base <oid>`。

执行后必须解析 JSON，不能只看退出码：

- `analysis_status`
- `missing`
- `data_completeness`
- `detector_errors`
- `root_causes`
- `findings`
- `ambiguous_obligations`
- `not_measured`

若状态为 `input_error`，先修复可操作的输入问题，例如先提交 `.seg`、补齐初始 commit 或提供正确 base OID。保留已经产生的 findings 和未测量信息，不得把失败改写成 clean。

### GitHub PR 检测与报告

当用户给出 PR 编号、PR URL 或要求“分析这个 PR / 输出熵增报告”时：

```bash
GITHUB_TOKEN="$GITHUB_TOKEN" seg review-lens \
  --pr <PR_NUMBER> \
  --repo <owner/name> \
  --cwd /path/to/target-repo \
  --goal "<可选：PR 目标>" \
  --format json \
  > report.json 2> stderr.log
```

- `--repo` 能从 `origin` 推断时可省略。
- 不要求用户先清理工作树、切到 PR head 或手动 fetch；缺对象时 CLI 会在隔离 bare 仓补取。
- fetch、网络或凭据失败时，报告错误和人工 fetch 指引；不得回退分析本地 HEAD。
- 只执行一次分析并保存同一份 JSON。若存在 `report.review_comment.markdown`，将其原样保存为 `report.md`，不要为了生成 Markdown 再请求一次 PR 或重新分析。
- 用户明确要求试用所有 shadow 预览时，只为本次命令增加 `--trial`；不要修改规则生命周期或写入晋升数据。
- 当前 CLI 与 CI 示例不会自动发表 PR 评论。没有用户的明确指令和相应写权限时，不得声称已经评论，也不得自行调用 GitHub 写接口。

### 灰区裁决与引用校验

只有存在 `ambiguous_obligations` 或用户要求结合 PR 目标复核时，才使用宿主上下文进行语义判断：

1. 阅读灰区义务、PR 目标和相关代码，不把相似候选直接认定为重复或违规。
2. 输出带真实证据锚点的 verdict，不虚构文件、行号、符号或 OID。
3. 如生成 verdict JSON，运行：

   ```bash
   seg verify-citations \
     --input verdict.json \
     --snapshot report.json \
     --pr <PR_NUMBER> \
     --format json
   ```

4. 只采用通过物理校验的引用；校验失败时修正或撤回结论。

### CI 接入

当用户要求“给仓库加 PR 检测 / CI 报告”时：

1. 复制 `examples/ci/github/pr-review.yml` 到目标仓库 `.github/workflows/`。
2. 确认首个 `@seg/surfaces@0.1.0` 已发布；未发布时明确说明模板暂不能直接从 npm 安装，不要谎称已验证 hosted run。
3. 保留 `contents: read`、`pull-requests: read` 和 artifact 上传；不擅自增加 PR 写权限、评论步骤或 `workflow_run` 特权回写。
4. 提醒用户：`.seg` 初始化配置必须先进入 PR base，通常先合入默认分支，后续 PR 才能使用。

### 修复后复查

用户要求修复时，只修改授权范围内的业务代码，并沿用相同 target/base 重新运行检测。不要通过以下方式让报告变绿：

- 修改或删除 `.seg` 基线来掩盖本次漂移；
- 删除断言、测试或证据；
- 把未测量项解释为通过；
- 把 shadow 预览说成正式规则晋升。

确需调整架构配置或降级误报时，单独说明原因并让用户评审。

## 向用户汇报

完成一次分析后，简要给出：

1. 分析对象：仓库、PR 编号或本地 target、base/head（如报告提供）。
2. `analysis_status`，以及关键 `missing`、`detector_errors` 和未测量范围。
3. 最多三个优先根因及对应整改建议；其他问题给出数量和完整报告位置。
4. `report.json`、`report.md`、`stderr.log` 的实际路径。
5. 明确说明是否存在灰区项，以及是否仍需人工评审。

普通业务命令可能即使发生 `input_error` 也退出 0；用法错误通常为 2。不得用“进程退出 0”代替报告有效性判断。
