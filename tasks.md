# SEG M0–M3 任务状态

> 执行顺序以 `.trae/documents/seg-m0-m3-implementation-plan.md` 为准。只有实际验证通过才能勾选；外部证据不足的子项明确标记阻塞。
>
> **独立审查门禁**：每个任务在测试与验收证据通过后、将 `- [ ]` 改为 `- [x]` 或将状态改为 ✅ 前，必须由独立审查上下文调用项目级 `entropy-reviewer`，审查该任务对应的不可变 `base=<任务起点 OID>...head=<任务最终实现 OID>`；实现者自审不算通过。
>
> - 只有 reviewer 最终结论为 `PROCEED` 才允许勾选并进入下一任务；`FIX-BEFORE-PROCEED` 或 `BLOCK` 时不得勾选，须修复或补齐证据后对新的冻结 SHA 重审。
> - 每个任务的“验证”项必须记录审查范围 OID、最终结论及阻断项处理结果。reviewer 只读，不得自行修改本文件或任务状态。
> - 本规则生效前已勾选但无 `entropy-reviewer` 审查记录的任务，不自动视为通过本门禁；最终验收前须按原任务边界补审，发现阻断问题时重新打开对应任务。

- [x] T01 初始化 TypeScript monorepo 与测试闭环
  - 验证：8/8 测试通过，typecheck/build 通过；基线提交 `1119ed2`，私有远端 `JustinIanAI/anti-entropy` 已创建
  - 状态：✅
- [x] T02 提取可执行 Schema 并完成契约澄清
  - 验证：31/31 测试通过；04 全部 JSON/YAML 样例、负例、可空 OID、引用协议、DAG 与 10KB 总包约束通过；schema:check/typecheck/build 通过
  - 状态：✅
- [x] T03 CLI 外壳、确定性序列化与规则注册表
  - 验证：37/37 测试通过；用法错误退出 2、业务输入错误默认 0/strict 1；24 条规则、稳定序列化、异常隔离与 common-dir demote 通过；独立复审发现 rule feedback/promote 坏输入退出码旁路回归，已补 Exit 0/1/2 矩阵，待冻结 SHA 复审
  - 状态：✅ 复审 G1/G2 PROCEED @0ca6e25
- [x] T04 不可变三元组快照与 Base-Trusted 配置
  - 验证：60/60 通过（默认 1 个真实仓用例 skip），显式启用后 #235 固定 OID 回放通过；typecheck/build/schema:check 通过，覆盖双暂存区、重命名、配置基线、symlink 与 head 漂移
  - 状态：✅
- [x] T05 五桶 Diff、污染与策略变更检测
  - 验证：74/74 通过（#235 默认 skip），typecheck/build/diff-check 通过；重命名旧新路径、五桶统计、blob 证据、合法测试/文档误报负例与索引不变均覆盖
  - 状态：✅
- [x] T06 纯 TS 关系图与单调性求解器
  - 验证：110/110 通过（#235 默认 skip），typecheck/build 通过；最短稳定路径、授权剪枝、跨层/网关/入口/枚举/数值/新增违规原语及注入时钟计时覆盖
  - 状态：✅
- [x] T07 架构图提取与五类形式化不变量适配
  - 验证：141/141 通过（#235 默认 skip），typecheck/build 通过；跨层/IO/surface 绕过、网关最小路径、全局入口分母、numeric/enum、合法变体及 not_measured 覆盖，主文件拆至 290 行
  - 状态：✅
- [x] T08 VerifyTree DAG、剪枝、数据完备性与缓存
  - 验证：158/158 通过（#235 默认 skip），schema:check/typecheck/build 通过；DAG 孤儿/环/依赖、必需全局节点、三态守恒、异常隔离、缓存漂移/symlink 与工作树零污染覆盖，check 输出合法完整报告；独立复审发现检测器身份缺失及 JSON 缓存偏离 SQLite WAL 契约，已补 v7 内容身份、seg.db WAL、损坏重建、SQLite 懒加载和有界锁等待，并发 cold-check 连续 3 次通过，待冻结 SHA 复审
  - 状态：✅ 复审 G1/G2 PROCEED @0ca6e25
- [x] T09 L1 文档、规模、棘轮与退场规则
  - 验证：169/169 通过（#235 默认 skip），typecheck/build/schema:check/diff-check 通过；覆盖真实死链与代码块排除、ADR/冷启动预算、规模棘轮、有效/过期/畸形授权、退休路径回流与合法历史提及、surface 厚度及报告/缓存接入
  - 状态：✅
- [x] T10 Level-A AST、克隆与测试质量检测
  - 验证：182/182 通过（#235 默认 skip），typecheck/build/schema:check/diff-check 通过；7 文件同构克隆、变量归一、合法变体、空测试/skip/mock、never_cut 净删、语法/WASM/TSX 失败隔离及构建后外部 cwd 入口覆盖
  - 状态：✅
- [x] T11 五维范围、收敛豁免、根因折叠与 10 KB 灰区包
  - 验证：198/198 通过（#235 默认 skip），typecheck/build/schema:check/diff-check 通过；Q5 收敛/扩围/preserve/稳定折叠/蓝图/10240–10241 字节与多字节边界/最多 3 根因覆盖；#11639 本地真实 diff 可分析但迁移/样板指标不足，未宣称真实豁免，#56 仅合成样本
  - 状态：✅
- [x] T12 CLI 全命令、三个 Skills、Hooks 与 M0 准出
  - 验证：213/213 通过（#235 默认 skip），verify:m0、构建后 9/9 自检、Q1–Q6 离线 PASS；Skills 均 <400B 且 description 合计 293B，hook 幂等非阻塞；P95 formal 2.415ms/warm 45.919ms/cold 200.24ms；CI 固定 Node 22.22.0，外部 Shadow/市场/实时证据仍 blocked
  - 状态：✅
- [x] T13 GitHub ETag、Worktree 与原生收据适配器
  - 验证：237/237 通过（#235 默认 skip），typecheck/build/schema/skills/arch/diff-check 通过；本地 mock 覆盖 ETag/304、分页/限流/断网、同 head/content 去重与 refs 保留、多 worktree、收据七态及缓存挥发性字段隔离；真实 GitHub 与 loopx writer 互操作仍待授权
  - 补充验证：Open PR ETag 已接入 Git common-dir 持久缓存并与 `as_of` 解耦；逐页保存 validator，缓存 URL 重验 origin/仓库路径，末页后补探且空页终止，100 页上限输出 `page_limit_exceeded/open_pr_page_limit`；两个独立 CLI 进程及连续四轮空页 ETag 验证通过。独立复审范围 `d50136e...a0361cd`，最终 G1–G6 PROCEED
  - 状态：✅
- [x] T14 非传递队列图、符号碰撞与主题重叠
  - 验证：251/251 通过（#235 默认 skip），typecheck/build/schema/skills/arch/diff-check 通过；合成同文件正交 preserve、符号/hunk 冲突、直接依赖/主题/co-touch、A→B→C 不生成 A-C 直接边、unknown 与无冲突分离及确定性排序覆盖；历史 #12462/#12343 缺原始快照未冒充真实回放
  - 补充验证：跨 change 的规范化 AST 骨架经 3-gram/MinHash/LSH 生成直接 clone candidate 边并接入 queue inspect；3 个新测试覆盖同 PR 排除、短函数/低相似过滤、preserve 和重排稳定，真实 Cohort A 回放另见 T17/T23；独立复审范围 `dea0d7e...bc09fac`，结论 PROCEED。后续审计已让悬空非依赖边离开图并写入 `unknown_edge_endpoint`，合并 input/analysis/sequence/external data gaps 入快照身份，并增加 `mixed_status=full/partial/unknown` 与 `mixed_unknown_changes`，不以空 `mixed_changes` 冒充已检测无混合；范围 `d50136e...a0361cd` 复审 PROCEED
  - 状态：✅
- [x] T15 PreflightService 与在途底座复用
  - 验证：272/272 通过（#235 默认 skip），typecheck/build/schema/skills/arch/diff-check 通过；合成四阶段 as_of 无未来泄漏、canonical/owner/gateway/polyfill/topic/preserve、离线与 partial 缺口覆盖；独立实测 service P95 51.582ms、dist CLI P95 144.701ms，均 <=200ms；真实历史 PR 时态回放留 T17；独立复审发现带快照参数会绕过 PreflightService，现明确拒绝 check-only 参数并返回用法 2，队列/配置路径统一进入服务，待冻结 SHA 复审
  - 状态：✅ 复审 G1/G2 PROCEED @0ca6e25
- [x] T16 review-lens、引用物理反查与 PR 评论卡片
  - 验证：285/285 通过（#235 默认 skip），typecheck/build/schema/skills/arch/diff-check 通过；PR head 缺失/本地新 head/分析中漂移均 fail-closed，11/11 合成幻觉锚点拦截，blob/revision/snapshot/PR/符号/行号反查、base-only 显式校验、最多 3 根因 Markdown 与完整 JSON 保留；mock 请求仅 GET，真实 GitHub 写回审计待 T17
  - 补充验证：可信 PR 编号只来自 `snapshot.pr_number` 或显式 `expectedPrNumber`，verdict/citation 自报编号不再通过无绑定校验，冲突和未验证分别 fail-closed；`review-lens --pr` 合并 Open PR 队列并输出 `queue/queue_comparison`，当前不可变 PR 对同 ID stale 记录 first-wins，列表 HTTP 失败或合并异常仍保留当前 PR 并标记 partial/未测量。独立复审范围 `d50136e...a0361cd` PROCEED
  - 状态：✅
- [ ] T17 M1 本地固定 revision、真实 PR 补采与 Shadow 验收
  - 验证：31 个固定 PR 已纳入回放（新增 #11602）；原 30 个样本中，原始只读根 28 PASS + #124/#136 UNAVAILABLE，临时补对象后 30/30 PASS，#235 真实仓 4/4；回放改用生产 merge-base 作为 diff_base 后，#11639 为 101 files/+9618/-5805、三项 API 差均 0，#124/#136 同样为 0；新增 20 个 clone cohort PR 全部 PASS，共 555 hunks/558 symbols，只证明确定性覆盖；真实首 50 PR（231 文件名、31 edges/30 relationships）P95 1.884ms、顺序无关，全量打开队列 336 PR/4 页无错误，真实条件请求观察到 304；仅最小 OID/计数/时间戳和脱敏聚合入库；对 #12359 的完整不可变 `check` 因 base 缺 `.seg/architecture.yaml` 返回 `missing_config/input_error`，不能计作 Shadow clean 或 FP=0，真实 GitHub #12359 只读 `review-lens` 绑定与投影已跑通
  - 跨 PR AST 补充证据：新增 `clone_functions` 本地输入到 `clone_candidate` 边的生产实现；固定 20 个 clone cohort PR 本次对象齐全，回放状态 `complete`，20/20 changes、337 个 hunk 覆盖函数、108 条候选边/PR 对、20 PR 有候选、103 条 clone relationships，边与完整队列快照均顺序确定、failures=[]；逐 PR 零函数及聚合零函数/零候选/顺序漂移会失败，对象缺失标 `partial/unavailable`。这只证明结构候选与确定性，不证明预期七克隆、语义同构、人工折叠或 TP/FP；实现与回放独立复审 `dea0d7e...bc09fac` PROCEED
  - 补充验证：固定 #62/#83/#131 已锁定入口总数、缺失路径和 formal gap（#62 为 31 entries/0 missing/7 bin；#83 为 3 missing；#131 为 37 entries/1 missing `.githooks/pre-commit`）；#245 在显式派生 gateway 策略下产生 `lib/review/cache-store.js:99` 与 `lib/review/packet.js:146` 等最小直接路径，该策略不是目标仓真实 `.seg` 配置或违规结论；#235/#245/#239/#244 均明确断言缺少 `.seg/architecture.yaml` 的 `input_error`。原始只读根的 31 项为 29 PASS、loopx `#124/#136` UNAVAILABLE；将远端已核实的固定对象仅抓入 `/tmp` 隔离对象库并设置 `SEG_REQUIRE_ALL_FIXED_OBJECTS=1` 后为 31/31 PASS、0 UNAVAILABLE，strict 负控在无 alternate 时按预期失败，summary 新增 `fixed_object_coverage`。补录的 loopx `#83/#124/#136` `review_count=0` 只表示无已记录 review，不是维护者批准或人工 ground truth；它们与 loopx-workflow `#235/#239/#244/#245` 分属不同仓库。独立复审范围 `a13b160...493b93e` 及增量 `954acb9...3b0483d` 均 PROCEED
  - 状态：⏸ 离线项完成；真实 Shadow/维护者盲评、workflow_delivery_view 实际契约联调、人工依赖/review ground truth 与业务观察证据外部阻塞，未按完成勾选
  - workflow 部分证据（不等于 T17 完成）：经用户授权，loopx-workflow 分支 `feature/seg-shadow-adapter` 在 `6064ce3` 上保留未提交的四个适配器文件；`LOOPX_SEG_SHADOW=1` 才启用，默认零进程，仅在宿主 submit 的原生校验/发布/readback 后附加独立 `seg_shadow`，超时、异常、非零及 PR/仓库/head/report/snapshot 绑定失败均返回原对象；冻结 tree `d7eb7dd` 独立复审 PROCEED，adapter 30/30、host-delegation 40/40，typecheck/lint/ratchet 通过；真实 #11602 返回 `missing_config/input_error` 后被丢弃，不计 Shadow 成功；参考仓未提交、未推送，既有 `.loopx/registry.json` 与用户未跟踪文件未动
- [x] T18 Level-B 精确引用与跨运行时词表对称
  - 验证：327/327 通过（5 个真实回放默认 skip），typecheck/build/schema/skills/arch/diff-check 通过；20 项语言无关引用表覆盖解构/遮蔽/别名/重导出/循环歧义/Python 相对导入，全树残留与 unresolved 并存、off/partial 不猜 clean、闭集双向漂移与 consumer-only 死字面量、缓存隔离覆盖；无重型默认 LSP/二进制依赖
  - 状态：✅
- [x] T19 digest build 与跨 PR 顶层收敛方案单
  - 验证：347/347 通过（5 个真实回放默认 skip），typecheck/build/schema/skills/arch/diff-check 通过；2 PR 阈值边界、同 PR 多根因/重复/新旧 revision、14d/未来/as_of、坏报告与关键 partial 排除、输入重排稳定、Markdown 六要素、无数据及零 Git/GitHub 写调用覆盖；仅消费显式报告，不主动采集或建单
  - 状态：✅
- [ ] T20 盲法消融、性能复核与 M2 准出
  - 验证：374/374 通过（5 个真实回放默认 skip），typecheck/build/schema/skills/arch/diff-check 通过；manifest/顺序/标签哈希、预测完整性、TP/FP/FPR/folding/preserve/citation/P95/token 与 M1/M2 paired 消融覆盖；实测 formal 9.997ms、warm 45.231ms、preflight service 98.478ms、queue P95 6.114ms；合成样本 promotion_eligible=false，Level-B 保持默认 off
  - 补充验证：非零 FPR 统一使用精确 Clopper–Pearson 上界，仅零事件且 n<59 为 `insufficient_data`；n=100/1 event 上界约 0.04656 可通过，n=58/1 event point pass 但 upper≈0.07920 为 fail。外部 manifest 强制 `threshold_set_hash` 与固定阈值集一致，可选 `thresholds` 同步校验；`annotator_count=1` 强制 `non_final_calibration_only`，至少 2 人及三项独立性 attestation 才可 attested。preserve 必须显式 `status`，字符串、缺失、未知、布尔类型错误或状态冲突均拒绝；新增真实 root 误并、preserve erased/missed、citation false/missing 的 benchmark 级负例。历史/benchmark 均记录 `actual_rework_avoided=0`、实时净收益未测量。独立复审范围 `a13b160...493b93e`，经两轮 G4 阻断修复后 G1–G6 PROCEED
  - 状态：⏸ 离线 harness/性能完成；真实仓外独立留出、标注研发分离、维护者盲评、宿主常驻零降分及 M2 净增益外部证据阻塞，未按完成勾选
- [x] T21 规则反馈窗口、晋升和一分钟降级
  - 验证：393/393 通过（5 个真实回放默认 skip），typecheck/build/schema/skills/arch/diff-check 通过；event/PR-root-rule 去重、30 天窗口与 15% 严格边界、4/20 降级、幂等 apply、common-dir override 接入和缓存隔离；新 CLI 进程即时生效且工作树不变；三通道晋升证据拒绝合成/不足指标，PR/digest 按 lifecycle 过滤，无真实晋升；补强制 negative/false-positive 计数、FPR 算术一致性和 Clopper–Pearson 上界重算，拒绝伪造 upper bound，冻结 SHA `0ca6e25` 复审 G1/G2 PROCEED
  - 补充验证：规则晋升的外部 attestation 同步要求 `annotator_count>=2`；单人明确返回 `non_final_calibration_only`，缺失/不足人数返回 `annotator_count_required`，不能仅凭三项独立性声明晋升。该变更包含在独立复审 `a13b160...493b93e` 的 G2 范围内，结论 PROCEED
  - 状态：✅ 复审 G1/G2 PROCEED @0ca6e25；补充变更复审 `a13b160...493b93e` PROCEED
- [x] T22 高频现象指纹与只读 Playbook 目录
  - 验证：400/400 通过（5 个真实回放默认 skip），typecheck/build/schema/skills/arch/diff-check 通过；14 个通用条目显式覆盖 24 条规则，未知现象稳定回退；跨 PR/不同 target 指纹一致，preserve 合并且槽位符合协议；`playbook list/show` 构建后 CLI 通过，无网络、改码或样本私密数据
  - 状态：✅
- [ ] T23 Q1–Q6、Cohort A–D 与最终发布验收
  - 验证：默认 428/428 通过（5 个真实回放默认 skip，合计 433 项），显式启用全部真实回放时 433/433 通过，含 #124/#136 与 #235 固定 revision；`q:m0` 的 Q1–Q6 离线套件全绿，typecheck/build/schema/skills/arch/self-test 通过；142 文件、15254 LOC、最大 299 行；formal/warm/cold CLI 与 queue benchmark 通过（本次 synthetic queue total P95 2.096ms），优化后本机 preflight service P95 6.66ms，Node 22.22.0 的 GitHub Actions run 52519800971 全绿（0ca6e25，含 SQLite/并发/dist 性能）；补齐 claude/codex/antigravity/cursor/generic 五宿主显式 target 安装测试；跨 PR clone 补充实现及严格真实回放经独立复审 `dea0d7e...bc09fac` PROCEED；后续队列身份/引用绑定/当前 PR 合并/混合证据/逐页 ETag 与分页上限经 `d50136e...a0361cd` 多轮阻断修复后 G1–G6 PROCEED，最终显式真实回放 `failures=[]`、20/20、337 functions、108 candidates、边与队列确定性均为 true
  - 补充验证：`493b93e` 上默认 `verify:m0` 为 64 files passed/2 skipped、441 tests passed/6 skipped，build 与 9 项 self-test 通过；`q:m0` Q1–Q6 全 PASS（本轮 queue total P95 2.253ms，复审独立复测 3.141ms）；显式真实环境全量 `npm test` 为 66 files、447/447 tests 通过，`/tmp/seg-real-pr-replay-final-r3.json` 的 failures=[]、20/20 clone cohort、337 functions、108 candidate edges、顺序确定且 `actual_rework_avoided=0`。arch guard 为 142 files、15310 LOC、最大文件 299 行，未放宽 300 行硬限制。完整范围 `a13b160...493b93e` 经独立 entropy-reviewer 复审为 G1–G6 PROCEED。`3b0483d` 上再次通过 `verify:m0` 与显式 `npm test` 447/447；strict 真实回放使用临时 `/tmp` alternate 对象库，31 expected/31 passed/0 unavailable/0 failed，summary `/tmp/seg-real-pr-replay-strict-r6.json`，增量 `954acb9...3b0483d` 复审 PROCEED。该结论仅覆盖上述离线范围，不解除外部运营准出阻塞
  - Q1–Q6 边界：Q1 仅离线破坏输入和固定样本，真实维护者盲评未签署；Q2 合成七文件波通过，#12345–#12361/#12461/#12465–#12475 共 20 个真实 PR 已完成 merge-base/diff/hunk/symbol 及跨 PR AST 候选回放：337 个函数产生 108 个候选 PR 对，完整队列顺序确定，但真实同构根因折叠、语义等价与人工 TP/FP 未验证；Q3 形式化反例与 preserve 测试通过，真实人工依赖图未标注；Q4 灰区/10KB/未知错误和报告校验通过，连续两个观察窗 `<10%` 业务阻塞及零事故无运营证据；Q5 #11639 已测得 75 个生产文件 +8699/-5761、净增 2938，分类器判定 mechanical_caller_migration=0，13 个纯删文件共 -2467；这些删减不等于样板/调用方收敛，真实迁移语义与重复代码净删减仍未标注，因此未获豁免，22 个已测 cohort PR 的分类器 mechanical 计数均为 0；#11602 已补采并回放为 26 files/+411/-175、生产 19 files/+287/-167，API 三项差为 0，仍因 non_mechanical_files_exceeded drift，尚无真实收敛豁免；Q6 缓存/降级/五宿主离线及真实首 50 PR 队列 P95 1.884ms 已通过，跨机持久缓存、宿主常驻零降分和净节省未测量
  - Cohort A–D：A 已验证 20 个 clone cohort 及 #12359/#12462/#12343 的确定性 diff/hunk/symbol，并在 20 个 clone cohort 上生成跨 PR AST 候选边；真实七克隆归属、同构折叠准确率与 preserve ground truth 仍不足；B #11639/#56/#124/#136 等可回放且 API 计数一致，盲评未完成；C #83/#62/#131 入口分母可读取但存在 not_measured，不能声称完整 clean；D #235 真实仓测试及离线依赖波通过；loopx-workflow 最小 SEG 适配器、总开关和异常撤退已在 `feature/seg-shadow-adapter` 通过 30/30 隔离测试及独立复审（tree `d7eb7dd`），但具备 SEG 配置的真实目标仓完整 review 观测、`workflow_delivery_view_v1` 契约和连续运营观察仍未验证
  - 状态：⏸ 工程实现与本地/CI 自动验收完成；真实 Shadow、人工盲评、独立留出、两个观察窗、实际 rework 净节省及 Cohort A–D 运营签署外部阻塞
