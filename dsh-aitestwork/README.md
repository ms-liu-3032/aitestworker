# AITestWork for local DeepSeek Harness（开发试点）

此插件把 AITestWork 项目、语义上下文、历史用例、个人草稿和浏览器采集接入本机 DeepSeek Harness。需求分析与用例编写由 DSH 模型完成，新接入的后端接口不调用 LLM。远程 AITestWork 仍负责身份、权限、资产和证据。插件是本机客户端扩展；服务端只升级原有 AITestWork Jar，不部署第二套 DSH 后端或数据库。

## 构建与安装

0.1.59 增加 DSH 执行前审批：选择 TOM 模式、首次对某项目及站点执行 UI/API/本地测试或启动采集时，必须通过 DSH 审批界面；无审批服务或拒绝时停止。同一连接、项目和站点的执行许可最多保留 8 小时，换地址重新确认。审批不是服务端防绕过机制，拥有本机凭据和终端权限的进程仍可直接调用后端接口；后端继续执行原有资产与方法论校验。

0.1.57 支持在既有 UI/API 映射中保存可选日志规则，并自动发现服务、为全部副本建立动作前检查点、提取本次响应追踪 ID、合并日志断言与 AITestWork 结果。日志地址取当前测试地址的 origin 加 `/vsk/virsical-admin`，不保存独立域名。先在 DSH 调用日志连接工具并手工登录；账号密码不用发给模型，尚未实现无人值守登录。规则随资产版本复用和审核，AITestWork 只保存脱敏摘要/哈希，不保存原始日志或 Cookie；必须部署原后端的 V72 迁移/Jar 与新版 Web 后才能完整回写。底层单独日志工具仍仅保存本机证据。支持新增完整单行的正向关联断言；不支持无错误/计数，读取不完整不得算通过。

在仓库根目录运行 `./packaging/build-dsh-plugin-package.sh`，会生成 `release/dsh-plugin/` 下可分享的 `.tgz` 插件包和 `INSTALL.md`。使用者在 DSH Desktop 插件页添加 `.tgz` 后重启即可。安装包已含 Skill、Playwright 执行和采集代码，不用另外启动 worker 窗口；执行 UI 测试需要本机可用的 Chrome 或 Playwright Chromium。

连接 AITestWork 是可选的。只做本地测试时无需后端服务地址或绑定码；需要 TOM、Wiki、正式用例和运行结果回写时，再从 AITestWork Web 获取一次性绑定码。DSH 的模型 API Key 与 AITestWork 连接凭据相互独立。

## 在 DSH 中使用

### 不连接 AITestWork：本地设计与 UI 自动化

直接用自然语言说“按这份需求先列测试点，再设计独立可执行的用例，只保存在本机”。DSH 会读取插件内的通用写作规则，用本轮需求和实测页面作依据；本地草稿有唯一 ID 与版本，保存在 `~/.dsh/aitestwork-local/designs/`。之后可说“为这条本地用例建立 Playwright 映射并执行 UI 测试”，插件会在同机生成带截图的 PDF 报告和原始 trace，结果标为 `LOCAL_ONLY`。离线模式不读取 AITestWork 的 TOM、Wiki、正式用例或审核规则，不能把本地草稿称为 AITestWork 正式资产。

### 连接 AITestWork：项目资产与回写


1. 绑定后直接用普通对话说“在 AITestWork 创建访客模块项目，说明是新版回归测试”。Agent 调用创建工具并报告项目 ID。
2. 继续说“结合该项目的历史需求、规则和已有用例，分析新需求并生成增量测试用例，保存到我的个人草稿”。Agent 先检查 AITestWork 连接并合并阻断问题，同时询问 TOM 模式；取得回答后调用 `aitestwork_prepare_case_design` 一次读取本项目事实、设计规则、TOM、正式用例和个人偏好。准备成功才创建任务和展示测试点；得到反馈或“继续”后按少量测试点分组提前校验用例，再汇总设计、写入个人草稿。内部校验批次不需要用户选择。插件从已保存任务中读取需求原文写草稿，避免模型改写原文导致后端拒绝。
3. 说“打开这个页面测试并记录操作、网络、截图和录屏帧”，Agent 启动采集浏览器；人工操作时在该窗口测试，再对 Agent 说“停止采集并把证据保存在本机”。说“查看刚才的证据”即可查看清单。
4. 正式用例仍需本人审核。当前可在原 Web 审核页操作，或使用保留的 `/aitestwork-draft`、`/aitestwork-submit` 命令；模型不能自行把草稿变为正式资产。

本人可用 `/aitestwork-style <项目 ID> <写作偏好>` 直接保存项目内个人习惯；DSH 的 `aitestwork_get_my_style` 只读取。Agent 可用 `aitestwork_propose_style` 根据反馈提出候选，但不会改变生效偏好；本人运行 `/aitestwork-style-candidates <项目 ID>` 查看全文及依据，再运行 `/aitestwork-style-accept <项目 ID> <候选 ID>` 或 `/aitestwork-style-reject <项目 ID> <候选 ID>`。用 `/aitestwork-drafts <项目 ID>` 列出个人草稿，先运行 `/aitestwork-draft <项目 ID> <草稿 ID>` 查看完整内容，再运行 `/aitestwork-submit <项目 ID> <草稿 ID> <审核过的完整标题>` 提交。插件把审核时的内容指纹绑定到该次提交；草稿在两步之间变化时服务端拒绝提交。

阶段快照由模型工具 `aitestwork_start_work`、`aitestwork_save_stage` 写入。草稿保存需要需求分析、测试点、覆盖计划、用例设计和质量检查的最新有效快照，不再要求逐阶段人工确认；本人可以在对话中要求查看或修订。上游修订会使下游快照失效。正式资产审核规则不变。

DSH 路径要求本轮任务明确选择 `DIRECT`、`PROJECT_TOM` 或 `PROJECT_AND_SYSTEM_TOM`，并读取所选范围的已启用 TOM。业务事实来自 TOM 和知识；用例写法参考基础项目或当前项目手动导入的历史用例（`importedHistoricalExamples`），以及本人的写作偏好。正式用例用于查重与增量设计，不能把旧需求事实复制到新用例。`aitestwork_get_design_rules` 返回原有 `FunctionalTestDesignPolicy` 的方法和覆盖义务；原后端现对 DSH 的测试点、覆盖计划、用例设计和草稿执行确定性校验，缺少设计方法、覆盖义务、来源、具体步骤或逐步预期时拒绝保存。它仍未调用旧 Web 的完整 `ConversationOrchestrator`/`TestPointGenerationService`，因此不能声称与旧 Web 的全部语义推演完全等价。

普通需求分析、测试点、用例设计和浏览器采集均由共享插件与原后端完成，**不需要在每个本地项目生成 Python 文件**。只有用户明确要求可执行 Python 脚本或导出物时才写入文件；浏览器动作复用插件内的 Playwright 能力。

插件现在还向 DSH 的系统提示贡献简短的 AITestWork 入口约束，减少 Skill 未主动加载时直接离线编写的概率。`aitestwork_start_work` 必须先有同项目、同原始需求、同 TOM 模式的成功准备记录；`CASE_DESIGN` 保存前，每条用例必须先通过 `aitestwork_validate_case_batch`。这些门槛约束插件的正式工作流，无法禁止通用 DSH 模型在普通聊天中自行输出文字；AITestWork 不在线时那种文字不应称为符合 AITestWork 规则的用例，也不能写入 AITestWork 草稿。

人工被动采集使用 `/aitestwork-capture-start <项目ID> <URL> [任务ID] [名称]` 与 `/aitestwork-capture-stop <项目ID> <会话ID>`；模型主动操作使用同名采集工具。事件、网络、截图、trace 和录屏帧只保存在本机，停止采集会回收浏览器窗口，不上传原始证据。旧版远程证据可用只读查看/下载命令访问。浏览器需安装 Chrome 或 Playwright Chromium。

`AITESTWORK_CONNECTION` 通过 DSH `ctx.credentials` 保存在使用者本机，不写入 composition 文件。绑定码兑换后，插件取得的是**本机 DSH 连接 AITestWork 后端的用户登录凭据**；后端据此识别原 Web 登录用户并检查其项目权限。这不是登录 DSH 的凭据，也不是某条命令的令牌。Agent 的创建项目工具代表绑定用户调用原有后端；正式用例提交仍不开放为模型工具。使用者在 DSH 配置的模型 API Key 与上述 AITestWork 后端连接凭据无关。

插件为工具调用向原有后端发送 `STARTED/SUCCEEDED/FAILED/ABORTED` 运行事件。后端结构化日志记录用户、连接、工具名、调用 ID、耗时和错误代码；不记录参数、绑定码或 API Key。日志上传失败不阻断测试。DSH 模型 Token 用量不在该工具事件里，后台目前不能展示精确用量；需 DSH 提供对应事件或统计接口后接入。

当前插件使用 DSH `0.0.1-rc.1` 服务 API 的 `credentialRef`，由 DSH 凭据提供者存储；是否加密由该提供者决定。Desktop 组件已确认运行中，仍需在真实会话核验成功绑定、凭据和浏览器生命周期。

## 与 DSH 官方能力组合

AITestWork 插件负责项目资产、测试阶段、用例、审核和证据归属。DSH 内置 Agent 循环负责规划和调用；子智能体可拆分需求分析、测试设计与审查；网页搜索只补充公开资料，不能替代项目已审核事实；终端可运行本地 API/回归脚本，但执行结果要写回 AITestWork。语音输入、智能体团队和开发者工具是可选的交互或调试能力。自动授权审查不能代替本人确认阶段和正式用例提交。同一采集任务只由 AITestWork 插件拥有浏览器会话，避免与其他浏览器插件分别操作不同页面而错配证据。

## 开发联调

准备本机一次性 MySQL 测试库并启动后端后，可运行真实 Chrome 联调：

```bash
AITESTWORK_SMOKE_DISPOSABLE=1 \
AITESTWORK_SMOKE_USER=本机测试管理员 \
AITESTWORK_SMOKE_PASSWORD=本机测试密码 \
npm run smoke:real-capture
```

脚本只连接本机 HTTP 后端，在一次性数据库中创建测试项目和绑定，验证主动动作、页面额外操作、证据回写、下载和校验，最后撤销连接。此脚本会写入测试库；不要对生产库运行。

同样的一次性测试后端可运行 `npm run smoke:dual-entry`：DSH 写入草稿，Web 用例库读取并编辑，DSH 拒绝旧审核指纹后提交正式库，随后保存引用该正式用例的草稿并核对来源版本/哈希。两项烟测均需 `AITESTWORK_SMOKE_DISPOSABLE=1` 和测试账号环境变量。

`npm run smoke:http-binding` 还会通过插件实际绑定/状态指令处理器连接本机 HTTP 后端，检查绑定、项目状态读取和服务端撤销后的失效；同样只允许一次性本机库。

## 当前范围

UI/API 资产执行按“分页召回 → 已审核规则快照 → 复用分支 → 本机执行 → 本机证据与 PDF → 结果摘要回写 → 结论”推进。设计或正式用例变更后先用 `aitestwork_scan_automation_readiness` 分页检查 stale、孤儿、审核状态以及 UI/API 运行数据契约；全项目任务再用 `aitestwork_run_project_automation` 自动锁定完整目标，支持 `SMOKE`、`REGRESSION`、`EXTENDED` 和 `ALL` 分层，单条任务可用 `aitestwork_begin_automation_workflow`。截图、trace、录屏、API 请求摘要与 PDF 均保存在 `~/.dsh/aitestwork-local/` 或插件本地报告目录；执行结束只在 DSH 对话中返回最终 `reportPath`，不会自动打开系统 PDF 查看器或新的浏览器窗口。AITestWork 只保存结果、耗时和本地文件 SHA-256。单条 PASS 不能替代规则覆盖结论；本地证据缺失、摘要回写失败或规则未确认时流程为 `INCOMPLETE`。流程状态位于 `~/.dsh/aitestwork-workflows/`。

全项目入口先做目标站点预检并立即持久化返回 `suiteId`；同一连接、项目和目标采用原子单飞创建，已有未完成套件时返回原 `suiteId`，不会重复启动。后台执行与当前会话解耦，可用 `aitestwork_get_automation_suite` 轮询，并用 `aitestwork_resume_project_automation` 续做剩余清单。单条 UI/API 流程默认有 180 秒总超时和 5 秒本地租约心跳；进程失联或租约过期后，`aitestwork_recover_stale_workflows` 会把遗留 RUNNING 收口为 INCOMPLETE 并返回一次性重试令牌。重试前必须核对目标系统没有形成业务结果，再经宿主人工确认调用 `aitestwork_retry_automation_workflow` 解锁；插件不会自动重放不可逆动作。

UI 定位以 `semanticKey` 表达意图，插件按页面语言召回 `(page, semanticKey, locale)` 的已审核 locator map。页面未声明语言时可用项目 `localeHints` 指纹辅助识别；缺少语言变体会多轮重新抓取 DOM、自愈并提交待审候选。项目显式配置 `localeNormalization` 时可临时切到目标语言，运行后验证恢复原语言。日志平台由本次 `targetUrl` 的 origin 加 `/vsk/virsical-admin` 派生，不保存独立域名；日志检查点可复用，默认窗口会在上限内自适应扩展，扫描不完整为 `INCONCLUSIVE`，不会阻断主 UI/API 结论。

新建或实质修订的映射使用 `schemaVersion: 3`：用 `knowledgeRefs` 关联 CASE/TOM/WIKI，用 `runtimeData` 声明环境数据参数，用 `regressionTier` 标注回归层级，并把用例预期拆成 `expectedOutcomes`。每个必须自动验证的预期都要由主断言的 `expectedRef` 覆盖；日志只作为辅助证据。旧映射保持兼容，业务修订时升级。单条 PDF 会展示“预期条目 → 主断言 → 日志证据”归因表，Web 资产详情先显示自然语言契约摘要，技术 JSON 默认折叠。

批量运行用 `aitestwork_begin_automation_suite` 固定 1–100 个不同资产 ID，返回每条 `workflowId`；有隔离条件的用例可交给 DSH 子 Agent，并把该 ID 传给执行工具。结束时 `aitestwork_finalize_automation_suite` 会逐项复核，返回 `expected`、`completed` 和 `missingAssetIds`；缺项不算通过。`aitestwork_get_automation_suite` 可在新会话里按 `suiteId` 找到尚未执行的资产。

当前 DSH 插件直接注册工具并调用原有 AITestWork 后端的受控 HTTP API；独立 MCP Server 不是使用前提。AITestWork 提供项目、TOM、Wiki、正式用例、草稿、自动化资产、权限与证据服务，原 Web 功能继续保留。UI 映射可将导航锚点 `navigation={entryPage,steps,arrival}` 与功能 `page/steps/assertions` 分开保存；已验证且审核通过的资产可复跑，旧映射仍可从目标页直接执行。浏览器采集和 UI/API 报告由本机插件产生，后台不需要为 DSH 推理配置 LLM；原 Web 自身的 AI 功能仍按其配置运行。在线创建新导航映射前须升级对应后端版本；真实业务页面的入口和到达校验仍需实测确认。
