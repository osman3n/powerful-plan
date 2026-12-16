# Powerful Plan

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md)

面向 [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness)（DSH）的更嚴格、**無介面的計畫模式**。它是一個沒有 UI 的 DSH 外掛，只增加一個斜線命令、四個計畫工具、一小段策略提示詞，以及由宿主強制執行的工具呼叫守衛。

思路很簡單：規劃期間，agent 可以調查，但不能修改工作區。人類只核准一個確切的計畫修訂。執行期間，宿主讓 agent 一次只做一個步驟，親自執行該步驟的檢查，並且只有真實的檢查通過結果才能完成該步驟。

這是 Graphy Planner（`@osman3n/dsh-plan-graph`）的姊妹實驗，不是它的替代品，也不是其畫布的附加元件。兩者都關心核心問題——哪些動作合法由宿主而不是模型的好意決定——但本專案不複製 Graphy Planner 的程式碼、圖模型、UI 或已儲存的資料。關係與邊界見 [docs/design.md](docs/design.md)。

## 它保證什麼

當工作階段中存在一個 run 時：

- **唯讀規劃。** 僅允許一組明確列入白名單的讀取類工具、狀態工具和提議工具。寫入、shell 命令、未知工具，以及可能把工作委派出去的 agent 工具都會被宿主守衛拒絕。策略文字會向 agent 說明同樣的規則；真正執行規則的是守衛。
- **綁定修訂的核准。** 提議計畫會產生類似 `r1:0a1b2c3d` 的修訂號，它由計畫和檢查內容推導得出。只有人類透過斜線命令才能核准這個確切的修訂。如果 agent 修改計畫，舊修訂立即失效。agent 沒有核准工具，在獲准前也無法啟動步驟。
- **一次只有一個作用中步驟。** 獲准後計畫不可修改。目前步驟完成之前，agent 不能啟動新步驟，並且必須說明啟動的是哪一步。步驟之間，一般工作工具會被鎖定。
- **只有宿主執行的檢查才能完成步驟。** `powerful_plan_verify_step` 要求外掛執行檢查。外掛在工作區中啟動命令，帶逾時限制，捕捉有界的輸出摘錄並記錄結束結果。失敗、逾時、無法啟動或被取消的檢查永遠不會被記為通過。檢查輸出是展示給模型的證據，而不是模型自己聲稱的成功。
- **檢查執行期間不能工作。** 守衛會暫時關閉除 `powerful_plan_status` 之外的所有工具。使用者取消會中止檢查處理程序樹，並捨棄它原本要回傳的結果。完成是終止狀態。
- **狀態損壞時安全鎖定。** 擁有作用中 run 的工作階段若狀態檔案不可讀，工作工具會被鎖定。人類可以執行 `/powerful-plan cancel`，它會把損壞檔案另存為備份並解除工作階段鎖定。刪除已載入的狀態檔案不會解除處理程序內的守衛。

「合法性，而非真實性」同樣適用於這裡。宿主強制執行上述規則，並記錄真實的命令結束碼。它**不**知道計畫是否優秀，不知道通過的檢查是否證明了預期結果，也不知道工作區原本是否正確。人類仍然必須在核准前閱讀計畫和檢查。

## 基準測試：宿主真的會拒絕捷徑嗎？

在一個確定性的執行基準中，我們針對 Powerful Plan 真實的守衛、服務、狀態和檢查執行器嘗試了八種禁止動作：

| 指標 | 一般計畫模式（建模的勸告式基準） | Powerful Plan（實測） |
| --- | --- | --- |
| 被拒絕的禁止動作 | 0 / 8 | **8 / 8** |
| 被放行的禁止動作 | 8 / 8 | **0 / 8** |

基準把 DSH 內建計畫模式建模為僅靠提示詞的建議；Powerful Plan 一欄由 `bench/enforcement-bench.mjs` 在臨時工作區中實測，不呼叫任何模型。這是一項範圍很窄的宿主策略基準——**不是**對計畫品質、模型智力或開發者效率的斷言。它檢查的捷徑包括：規劃時寫入、跳過核准、同時啟動第二步、在核准後重寫計畫、檢查失敗卻宣稱成功，以及步驟之間使用工作工具。方法與逐項證據、限制見 [docs/benchmark.md](docs/benchmark.md)，也可以直接執行 `npm run bench`。

## 安裝

需要 Node 22 或更高版本，以及提供 `tools.guard`、`tools.register`、`systemPrompt.section`、`commands.register` 和 `agent/pre-step` 事件的 DSH 安裝。外掛沒有執行時期相依套件。

把本檢查目錄連結進一個 DSH profile：

```powershell
dsh plugin --profile <profile> add "link:C:/Users/osman_lam/Projects/Basic/powerful plan"
```

`link:` 讓此儲存庫保持為唯一副本。因為 `package.json` 宣告了 bundle patch，DSH 會把 `@osman3n/dsh-powerful-plan` 加入該 profile 的 bundles。在該 profile 中新建工作階段（如果 DSH 已在執行，則重新啟動）。外掛在有人啟動 run 之前一直休眠；它不會把自己啟用進每個工作階段，不會修改預設核准策略，也不會註冊任何 UI。

外掛只會被人類的斜線命令啟用。執行 `/powerful-plan <goal>` 會立即啟動；只輸入 `/powerful-plan` 會啟用一次性的下一則訊息目標擷取：你接下來傳送的普通使用者訊息將成為目標，並在 agent 開始這一輪之前進入唯讀規劃。agent 的工具足以提議計畫、啟動步驟、驗證步驟和回報狀態，但其中沒有任何核准動作。

## 使用

用目標啟動一個 run：

```text
/powerful-plan add an input validation layer to the import command and prove it with tests
```

也可以先啟用計畫模式，再於下一則訊息中說明目標：

```text
/powerful-plan
add an input validation layer to the import command and prove it with tests
```

不帶目標的命令不會啟動一個沒有守衛的模型回合。它會等待你的下一則普通使用者訊息，把其中的文字作為目標，並在 agent 回覆前開始唯讀規劃。只會消費第一則這樣的訊息；注入的外掛或工具上下文會被忽略，後續訊息也不能替換目標。只有附件、沒有文字訊息會轉換為一則簡短指令，要求檢查這些附件。`/powerful-plan cancel` 會解除待命而不啟動 run。如果目標以保留字（`status`、`approve`、`cancel`、`help`）開頭，可以在待命後作為訊息傳送，也可以直接寫成 `/powerful-plan start <goal>`。

1. 外掛建立一個處於 `planning` 的 run。此時 agent 可以讀取、搜尋、檢查工作階段，並使用其他已知的唯讀工具；它不能編輯、執行命令或委派。讓它調查並提議計畫；它會呼叫 `powerful_plan_propose`，提交步驟、說明和可選的 shell 檢查。
2. 在對話中或透過 `/powerful-plan status` 閱讀提議和修訂，只核准這個確切的文字：

   ```text
   /powerful-plan approve r1:0a1b2c3d
   ```

   修改後的提議會得到新的修訂號，舊的核准命令會失敗。作用中 run 存在時啟動第二個 run 會被拒絕；請先取消。
3. agent 對下一個待處理步驟呼叫 `powerful_plan_start_step`。該步驟處於作用中狀態時，它可以使用一般工作工具。當它認為步驟完成時，呼叫 `powerful_plan_verify_step`；宿主會執行該作用中步驟的所有檢查。全部通過則步驟完成，可以啟動下一步；只要有一個失敗，步驟保持作用中，agent 可以修復後重試，或回報失敗。
4. 只有最後一個步驟的宿主檢查通過後，run 才會完成。人類可以隨時用 `/powerful-plan cancel` 結束 run；正在執行的檢查會被中止並捨棄結果。

命令：

| 命令 | 效果 |
| --- | --- |
| `/powerful-plan help` | 顯示用法文字。 |
| `/powerful-plan status` | 顯示狀態、目標、修訂號、步驟、檢查以及有界的最新結果。agent 也可以透過 `powerful_plan_status` 查詢。 |
| `/powerful-plan` | 啟用一次性的目標擷取。下一則普通使用者訊息成為目標並啟動規劃 run；中間的 status/help 會保持待命，cancel 會解除待命。 |
| `/powerful-plan cancel` | 結束作用中 run 並解除工作工具鎖定；也可解除等待中的裸命令，而不改動已記錄的 run。當狀態損壞或不可讀時，這也是恢復路徑；損壞檔案會被保留。 |
| `/powerful-plan <goal>` | 用該目標立即啟動一個沒有計畫、沒有核准的規劃 run。 |
| `/powerful-plan start <goal>` | 同上，立即啟動；當目標首詞會被當作命令時使用。 |
| `/powerful-plan approve <revision>` | 僅當權杖與目前提議完全一致且 run 正在等待核准時，鎖定計畫。 |

Agent 工具：

| 工具 | 何時可用 | 作用 |
| --- | --- | --- |
| `powerful_plan_status` | 始終可用，包括驗證中與狀態損壞時。 | 回傳有界的狀態。 |
| `powerful_plan_propose` | 規劃中與等待核准時。 | 用有序的步驟清單（1–30 步）和檢查取代提議計畫，並產生新的修訂號。 |
| `powerful_plan_start_step` | 執行中，且目前沒有作用中步驟時。 | 把下一個待處理步驟標為作用中。 |
| `powerful_plan_verify_step` | 執行中，僅針對目前作用中步驟。 | 透過宿主執行該步驟已核准的檢查並記錄結果。 |

失敗的驗證不會抹去已有進度。核准後若計畫需要修改，必須取消並重新發起 run；這是刻意設計，確保核准始終對應最終的檢查命令清單。

## 設定

bundle patch（`cordis.patch.yml`）會插入一個外掛。在 profile 的 patch 層中以 `id: powerful-plan` 為目標覆寫選項：

```yaml
- id: powerful-plan
  config:
    storageDir: .dsh/powerful-plan
    checkTimeoutMs: 300000
    extraReadOnlyTools:
      - mcp__docs__search
```

| 選項 | 預設值 | 含義 |
| --- | --- | --- |
| `storageDir` | `.dsh/powerful-plan` | 儲存每個工作階段狀態的工作區相對目錄。設定 schema 會拒絕絕對路徑、磁碟機代號和 `..` 區段；反斜線會正規化為 `/`。 |
| `checkTimeoutMs` | `120000` | 每項檢查的逾時，範圍 1000 至 3600000 毫秒。逾時會終止子處理程序樹並記為 `timed_out`，永遠不會當作通過。 |
| `extraReadOnlyTools` | `[]` | 在規劃/等待核准期間允許守衛放行的額外工具名稱。這是明確的信任決定：只加入你確定不會寫入、執行工作或委派的工具。委派類工具名稱以及 `agent_teams_`/`team_task_` 工具會被拒絕列入此表，因為它們會繞過守衛。 |

[lib/constants.js](lib/constants.js) 中的 `READ_ONLY_TOOLS` 是預設白名單。它包括常見的讀取/搜尋工具、網頁研究、唯讀的工作階段/記憶/目標查詢、skill、`ask_user_question`，以及檢查已有 job/排程/agent 狀態。規劃期間不在名單中的工具一律拒絕。MCP 工具不會僅因為名字看起來無害就被視為唯讀；請明確加入白名單。

狀態檔案是位於 `<workspace>/<storageDir>/<session-hash>.json` 的一般 JSON。它是用於檢查與恢復的工作區檔案，不是機密。處理程序存活期間，外掛信任自己的記憶體記錄；對檔案的外部修改會在下次儲存時被覆寫；外掛重新載入前由其他程式寫入的狀態會按不變量驗證，但無法證明其作者。限制見 [docs/design.md](docs/design.md)。

## 開發與測試

```powershell
npm test                 # 51 個確定性測試：狀態機、工具、檢查、命令流程、目標擷取、外掛守衛、基準測試、套件中繼資料
npm run test:unit        # 函式庫、工具與命令測試
npm run test:integration # 用套用已註冊守衛的偽 DSH 宿主測試外掛
npm run bench            # 執行基準：勸告式基準對比 Powerful Plan
npm run bench:json       # 以機器可讀 JSON 輸出相同結果
npm run check            # 語法檢查 + 完整測試套件
npm run smoke:dsh        # 在一次性 DSH_HOME 中真實啟動 DSH CLI；不呼叫模型
```

測試套件不需要網路、模型憑證或已安裝的 Graphy Planner。它會為檢查啟動真實子處理程序（包括逾時與取消測試），並使用臨時工作區。`npm run smoke:dsh` 在臨時 `DSH_HOME` 下建立全新的無介面 profile，連結本檢查目錄，確認組裝後的設定包含該外掛，並以啟用外掛的狀態啟動 `dsh --profile smoke --help`。它絕不會接觸你自己的 DSH profile，也不會啟動模型回合。給 smoke 命令傳入 `-- --keep` 可保留一次性目錄以便檢查。

大部分記錄在案的證據與已知缺口見 [docs/verification.md](docs/verification.md)。執行基準的方法與結果見 [docs/benchmark.md](docs/benchmark.md)。狀態機與守衛表背後的設計理由見 [docs/design.md](docs/design.md)。

## 這不是什麼

- 它不是 UI，不註冊畫布、小工具、面板或投影。
- 它不是圖規劃器。它使用有序步驟清單，沒有分支、匯合或任意相依邊。Graphy Planner 的 UI 和圖設計由另一條工作線獨立推進。
- 它不是沙箱。步驟作用期間，DSH 的一般權限和使用者已核准的範圍仍約束命令能做什麼。檢查命令以宿主使用者權限執行，可能產生副作用；核准前請審閱命令。
- 它不驗證檢查是否真的測試了標題所聲稱的內容。結束狀態是真實的，但寬鬆或空洞的檢查仍然會通過。這個判斷由人類負責。
- 它不是金鑰儲存，也不是防竄改帳本。見上述限制與設計說明。
