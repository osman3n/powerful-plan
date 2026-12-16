# Powerful Plan

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md)

面向 [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness)（DSH）的更严格、**无界面的计划模式**。它是一个没有 UI 的 DSH 插件，只增加一个斜杠命令、四个计划工具、一小段策略提示词，以及由宿主强制执行工具调用守卫。

思路很简单：规划期间，agent 可以调查，但不能修改工作区。人类只批准一个确切的计划修订。执行期间，宿主让 agent 一次只做一个步骤，亲自运行该步骤的检查，并且只有真实的检查通过结果才能完成该步骤。

这是 Graphy Planner（`@osman3n/dsh-plan-graph`）的姊妹实验，不是它的替代品，也不是其画布的附加组件。两者都关心核心问题——哪些动作合法由宿主而不是模型的好意决定——但本项目不复制 Graphy Planner 的代码、图模型、UI 或已保存的数据。关系与边界见 [docs/design.md](docs/design.md)。

## 它保证什么

当会话中存在一个 run 时：

- **只读规划。** 仅允许一组明确列入白名单的读取类工具、状态工具和提议工具。写入、shell 命令、未知工具，以及可能把工作委派出去的 agent 工具都会被宿主守卫拒绝。策略文本会向 agent 说明同样的规则；真正执行规则的是守卫。
- **绑定修订的审批。** 提议计划会生成类似 `r1:0a1b2c3d` 的修订号，它由计划和检查内容推导得出。只有人类通过斜杠命令才能批准这个确切的修订。如果 agent 修改计划，旧修订立即失效。agent 没有审批工具，在获批前也无法启动步骤。
- **一次只有一个活动步骤。** 获批后计划不可修改。当前步骤完成之前，agent 不能启动新步骤，并且必须说明启动的是哪一步。步骤之间，普通工作工具会被锁定。
- **只有宿主运行的检查才能完成步骤。** `powerful_plan_verify_step` 要求插件执行检查。插件在工作区中启动命令，带超时限制，捕获有界的输出摘录并记录退出结果。失败、超时、无法启动或被取消的检查永远不会被记为通过。检查输出是展示给模型的证据，而不是模型自己声称的成功。
- **检查运行期间不能工作。** 守卫会临时关闭除 `powerful_plan_status` 之外的所有工具。用户取消会中止检查进程树，并丢弃它原本要返回的结果。完成是终态。
- **状态损坏时安全锁定。** 拥有活动 run 的会话若状态文件不可读，工作工具会被锁定。人类可以运行 `/powerful-plan cancel`，它会把损坏文件另存为备份并解锁会话。删除已加载的状态文件不会解锁进程内的守卫。

“合法性，而非真实性”同样适用于这里。宿主强制执行上述规则，并记录真实的命令退出码。它**不**知道计划是否优秀，不知道通过的检查是否证明了预期结果，也不知道工作区原本是否正确。人类仍然必须在批准前阅读计划和检查。

## 基准测试：宿主真的会拒绝捷径吗？

在一个确定性的执行基准中，我们针对 Powerful Plan 真实的守卫、服务、状态和检查运行器尝试了八种禁止动作：

| 指标 | 普通计划模式（建模的劝告式基线） | Powerful Plan（实测） |
| --- | --- | --- |
| 被拒绝的禁止动作 | 0 / 8 | **8 / 8** |
| 被放行的禁止动作 | 8 / 8 | **0 / 8** |

基线把 DSH 内置计划模式建模为仅靠提示词的建议；Powerful Plan 一列由 `bench/enforcement-bench.mjs` 在临时工作区中实测，不调用任何模型。这是一项范围很窄的宿主策略基准——**不是**对计划质量、模型智力或开发者效率的断言。它检查的捷径包括：规划时写入、跳过审批、同时启动第二步、在批准后重写计划、检查失败却宣称成功，以及步骤之间使用工作工具。方法与逐项证据、局限见 [docs/benchmark.md](docs/benchmark.md)，也可以直接运行 `npm run bench`。

## 安装

需要 Node 22 或更高版本，以及提供 `tools.guard`、`tools.register`、`systemPrompt.section`、`commands.register` 和 `agent/pre-step` 事件的 DSH 安装。插件没有运行时依赖。

把本检出目录链接进一个 DSH profile：

```powershell
dsh plugin --profile <profile> add "link:C:/Users/osman_lam/Projects/Basic/powerful plan"
```

`link:` 让此仓库保持为唯一副本。因为 `package.json` 声明了 bundle patch，DSH 会把 `@osman3n/dsh-powerful-plan` 加入该 profile 的 bundles。在该 profile 中新建会话（如果 DSH 已在运行，则重启）。插件在有人启动 run 之前一直休眠；它不会把自己启用进每个会话，不会修改默认审批策略，也不会注册任何 UI。

插件只会被人类的斜杠命令激活。运行 `/powerful-plan <goal>` 会立即启动；只输入 `/powerful-plan` 会启用一次性的下一步消息目标捕获：你接下来发送的普通用户消息将成为目标，并在 agent 开始这一轮之前进入只读规划。agent 的工具足以提议计划、启动步骤、验证步骤和报告状态，但其中没有任何审批动作。

## 使用

用目标启动一个 run：

```text
/powerful-plan add an input validation layer to the import command and prove it with tests
```

也可以先启用计划模式，再在下一条消息中说明目标：

```text
/powerful-plan
add an input validation layer to the import command and prove it with tests
```

不带目标的命令不会启动一个没有守卫的模型回合。它会等待你的下一条普通用户消息，把其中的文本作为目标，并在 agent 回复前开始只读规划。只会消费第一条这样的消息；注入的插件或工具上下文会被忽略，后续消息也不能替换目标。只有附件、没有文字的消息会转换为一条简短的指令，要求检查这些附件。`/powerful-plan cancel` 会解除待命而不启动 run。如果目标以保留字（`status`、`approve`、`cancel`、`help`）开头，可以在待命后作为消息发送，也可以直接写成 `/powerful-plan start <goal>`。

1. 插件创建一个处于 `planning` 的 run。此时 agent 可以读取、搜索、检查会话，并使用其他已知的只读工具；它不能编辑、运行命令或委派。让它调查并提议计划；它会调用 `powerful_plan_propose`，提交步骤、说明和可选的 shell 检查。
2. 在对话中或通过 `/powerful-plan status` 阅读提议和修订，只批准这个确切的文本：

   ```text
   /powerful-plan approve r1:0a1b2c3d
   ```

   修改后的提议会得到新的修订号，旧的批准命令会失败。活动 run 存在时启动第二个 run 会被拒绝；请先取消。
3. agent 对下一个待处理步骤调用 `powerful_plan_start_step`。该步骤处于活动状态时，它可以使用普通工作工具。当它认为步骤完成时，调用 `powerful_plan_verify_step`；宿主会运行该活动步骤的所有检查。全部通过则步骤完成，可以启动下一步；只要有一个失败，步骤保持活动，agent 可以修复后重试，或报告失败。
4. 只有最后一个步骤的宿主检查通过后，run 才会完成。人类可以随时用 `/powerful-plan cancel` 结束 run；正在运行的检查会被中止并丢弃结果。

命令：

| 命令 | 效果 |
| --- | --- |
| `/powerful-plan help` | 显示用法文本。 |
| `/powerful-plan status` | 显示状态、目标、修订号、步骤、检查以及有界的最新结果。agent 也可以通过 `powerful_plan_status` 查询。 |
| `/powerful-plan` | 启用一次性的目标捕获。下一条普通用户消息成为目标并启动规划 run；中间的 status/help 会保持待命，cancel 会解除待命。 |
| `/powerful-plan cancel` | 结束活动 run 并解锁工作工具；也可解除等待中的裸命令，而不改动已记录的 run。当状态损坏或不可读时，这也是恢复路径；损坏文件会被保留。 |
| `/powerful-plan <goal>` | 用该目标立即启动一个没有计划、没有批准的规划 run。 |
| `/powerful-plan start <goal>` | 同上，立即启动；当目标首词会被当作命令时使用。 |
| `/powerful-plan approve <revision>` | 仅当令牌与当前提议完全一致且 run 正在等待审批时，锁定计划。 |

Agent 工具：

| 工具 | 何时可用 | 作用 |
| --- | --- | --- |
| `powerful_plan_status` | 始终可用，包括验证中与状态损坏时。 | 返回有界的状态。 |
| `powerful_plan_propose` | 规划中与等待审批时。 | 用有序的步骤列表（1–30 步）和检查替换提议计划，并生成新的修订号。 |
| `powerful_plan_start_step` | 执行中，且当前没有活动步骤时。 | 把下一个待处理步骤标为活动。 |
| `powerful_plan_verify_step` | 执行中，仅针对当前活动步骤。 | 通过宿主运行该步骤已批准的检查并记录结果。 |

失败的验证不会抹去已有进度。批准后若计划需要修改，必须取消并重新发起 run；这是刻意设计，确保批准始终对应最终的检查命令列表。

## 配置

bundle patch（`cordis.patch.yml`）会插入一个插件。在 profile 的 patch 层中以 `id: powerful-plan` 为目标覆盖选项：

```yaml
- id: powerful-plan
  config:
    storageDir: .dsh/powerful-plan
    checkTimeoutMs: 300000
    extraReadOnlyTools:
      - mcp__docs__search
```

| 选项 | 默认值 | 含义 |
| --- | --- | --- |
| `storageDir` | `.dsh/powerful-plan` | 保存每会话状态的工作区相对目录。配置 schema 会拒绝绝对路径、盘符和 `..` 段；反斜杠会规范化为 `/`。 |
| `checkTimeoutMs` | `120000` | 每项检查的超时，范围 1000 至 3600000 毫秒。超时会终止子进程树并记为 `timed_out`，永远不会当作通过。 |
| `extraReadOnlyTools` | `[]` | 在规划/等待审批期间允许守卫放行的额外工具名。这是明确的信任决定：只添加你确定不会写入、执行工作或委派的工具。委派类工具名以及 `agent_teams_`/`team_task_` 工具会被拒绝列入此表，因为它们会绕过守卫。 |

[lib/constants.js](lib/constants.js) 中的 `READ_ONLY_TOOLS` 是默认白名单。它包括常见的读取/搜索工具、网页研究、只读的会话/记忆/目标查询、skill、`ask_user_question`，以及检查已有 job/计划/agent 状态。规划期间不在名单中的工具一律拒绝。MCP 工具不会仅因为名字看起来无害就被视为只读；请显式加入白名单。

状态文件是位于 `<workspace>/<storageDir>/<session-hash>.json` 的普通 JSON。它是用于检查与恢复的工作区文件，不是机密。进程存活期间，插件信任自己的内存记录；对文件的外部修改会在下次保存时被覆盖；插件重载前由其他程序写入的状态会按不变量校验，但无法证明其作者。限制见 [docs/design.md](docs/design.md)。

## 开发与测试

```powershell
npm test                 # 51 个确定性测试：状态机、工具、检查、命令流、目标捕获、插件守卫、基准测试、包元数据
npm run test:unit        # 库、工具与命令测试
npm run test:integration # 用应用已注册守卫的伪 DSH 宿主测试插件
npm run bench            # 执行基准：劝告式基线对比 Powerful Plan
npm run bench:json       # 以机器可读 JSON 输出相同结果
npm run check            # 语法检查 + 完整测试套件
npm run smoke:dsh        # 在一次性 DSH_HOME 中真实启动 DSH CLI；不调用模型
```

测试套件不需要网络、模型凭据或已安装的 Graphy Planner。它会为检查启动真实子进程（包括超时与取消测试），并使用临时工作区。`npm run smoke:dsh` 在临时 `DSH_HOME` 下创建全新的无界面 profile，链接本检出目录，确认组装后的配置包含该插件，并以启用插件的状态启动 `dsh --profile smoke --help`。它绝不会接触你自己的 DSH profile，也不会启动模型回合。给 smoke 命令传入 `-- --keep` 可保留一次性目录以便检查。

大部分记录在案的证据与已知缺口见 [docs/verification.md](docs/verification.md)。执行基准的方法与结果见 [docs/benchmark.md](docs/benchmark.md)。状态机与守卫表背后的设计理由见 [docs/design.md](docs/design.md)。

## 这不是什么

- 它不是 UI，不注册画布、小部件、面板或投影。
- 它不是图规划器。它使用有序步骤列表，没有分支、汇合或任意依赖边。Graphy Planner 的 UI 和图设计由另一条工作线独立推进。
- 它不是沙箱。步骤活动期间，DSH 的普通权限和用户已批准的范围仍约束命令能做什么。检查命令以宿主用户权限运行，可能产生副作用；批准前请审阅命令。
- 它不验证检查是否真的测试了标题所声称的内容。退出状态是真实的，但宽松或空洞的检查仍然会通过。这个判断由人类负责。
- 它不是密钥存储，也不是防篡改账本。见上述限制与设计说明。
