# MVP API

启动服务：

```bash
npm ci
npm start
```

服务默认仅监听本机 `http://127.0.0.1:3000`（`http://localhost:3000` 同样可访问），同时托管原型网页与 API。数据库文件在 `data/travel-agent.db`。容器或局域网部署可通过 `TRAVEL_AGENT_HOST=0.0.0.0` 显式开放监听地址。

静态服务器只公开 `index.html` 与 `Photos/` 图片，不允许下载 `.env.local`、服务端代码、数据库、文档或 Schema。跨域请求只接受同源、本机来源和直接打开文件时的 `null` Origin，避免外部网页读取本地旅行数据。

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/api/health` | 健康检查，并报告数据库与 AI 配置状态 |
| `GET` | `/api/places/search?q=城市` | 查询城市候选，返回地区与城市地图链接 |
| `GET` | `/api/weather?latitude=纬度&longitude=经度&date=可选日期` | 查询近期天气与所选日期可用状态，不需要 AI 密钥 |
| `GET` | `/api/trips` | 获取全部旅行，按最近更新排序 |
| `POST` | `/api/trips/parse` | 通过 AI 提取自然语言旅行需求 |
| `POST` | `/api/trips` | 创建旅行草稿 |
| `GET` | `/api/trips/:tripId` | 获取一段旅行 |
| `PATCH` | `/api/trips/:tripId` | 保存或更新旅行 |
| `POST` | `/api/trips/:tripId/generate` | 通过 AI 生成并保存结构化行程 |
| `GET` | `/api/trips/:tripId/revisions` | 获取行程修改历史 |
| `POST` | `/api/trips/:tripId/revisions` | AI 局部或整段重规划 |
| `PATCH` | `/api/trips/:tripId/locks` | 锁定或解锁日期、活动 |
| `GET` | `/api/trips/:tripId/export` | 下载 Markdown 行程文档 |
| `GET` | `/api/trips/:tripId/photos` | 获取旅行相册 |
| `POST` | `/api/trips/:tripId/photos` | 上传旅行照片 |
| `DELETE` | `/api/trips/:tripId/photos/:photoId` | 删除旅行照片 |
| `GET` | `/api/trips/:tripId/checklist` | 获取行前准备清单 |
| `POST` | `/api/trips/:tripId/checklist/generate` | 通过 AI 生成或更新清单 |
| `POST` | `/api/trips/:tripId/checklist` | 手动添加准备事项 |
| `PATCH` | `/api/trips/:tripId/checklist/:itemId` | 修改事项或完成状态 |
| `DELETE` | `/api/trips/:tripId/checklist/:itemId` | 删除准备事项 |
| `POST` | `/api/trips/:tripId/share` | 创建只读分享令牌 |
| `DELETE` | `/api/trips/:tripId/share` | 撤销当前分享令牌 |
| `GET` | `/api/shared/:token` | 获取脱敏后的只读行程 |

## 创建旅行

```bash
curl -X POST http://localhost:3000/api/trips \
  -H 'content-type: application/json' \
  -d '{
    "originalPrompt":"10 月从上海去东京和京都 7 天，2 人，预算每人 9000。",
    "origin":"上海",
    "destinations":["东京","京都"],
    "durationDays":7,
    "travelers":{"count":2,"tripType":"couple"},
    "preferences":{"interests":["美食","红叶"],"pace":"relaxed","avoid":[],"constraints":["减少换酒店"]}
  }'
```

响应会以 `{ "trip": { ... } }` 返回创建后的完整旅行对象。

## AI 识别旅行需求

`POST /api/trips/parse` 会把原始自然语言交给 DeepSeek，并返回确认页使用的临时需求状态。前端不会用正则或默认人数猜测字段；例如“十月份从济南去新疆旅游，两个人，人均5000，大概7天行程”会被识别为 `travelers.count: 2`、`durationDays: 7` 和 `budget.perPerson: 5000`。

```bash
curl -X POST http://localhost:3000/api/trips/parse \
  -H 'content-type: application/json' \
  -d '{"prompt":"十月份从济南去新疆旅游，两个人，人均5000，大概7天行程"}'
```

响应格式：

```json
{
  "intent": { "destinations": ["新疆"], "durationDays": 7, "travelers": { "count": 2 } },
  "isReady": true,
  "missingFields": [],
  "followUpQuestions": [],
  "changedFields": []
}
```

当目的地、旅行天数或出行人数缺失时，`isReady` 为 `false`，`followUpQuestions` 最多返回两条 AI 追问。此时客户端仅在浏览器内保留确认状态，不会创建数据库旅行。

补充需求时，传入当前确认的 `currentIntent`。AI 只覆盖本次文本中明确修改的字段，未提及字段保持不变：

模型内部输出包含 `updatedFields` 叶子路径列表，例如 `travelers.count`、`preferences.pace`。服务端只从该列表指定的路径合并结果，不用模型的整份快照覆盖已确认字段。清空字段也必须显式列入列表，例如取消预算时列 `budget` 并返回 `hasBudget:false`。这个字段是 AI 内部契约，浏览器仍接收原有 `changedFields` 顶层字段列表。模型对本轮修改意图的判断仍需用户确认。

```json
{
  "prompt": "改成 3 个人，不要太赶",
  "currentIntent": { "destinations": ["新疆"], "durationDays": 7, "travelers": { "count": 2 } }
}
```

只有 `isReady` 为 `true` 且用户点击生成后，客户端才会将 `intent` 连同 `originalPrompt` 提交到 `POST /api/trips` 创建旅行草稿。

## 保存修改

`PATCH /api/trips/:tripId` 接受旅行对象的部分字段。服务端会合并嵌套的 `travelers` 与 `preferences`，递增 `version`，并更新 `updatedAt`。修改请求可携带当前对象的 `expectedVersion`；若数据库已出现更新，服务端返回 `409` 和 `VERSION_CONFLICT`，避免旧页面覆盖新数据。生成、重规划、锁定与相册写操作也支持同样的版本检查，前端默认会携带该字段。

创建与更新会校验目的地、日期、天数、人数、币种、节奏、状态和文本长度。无效输入返回 `400` 与 `VALIDATION_ERROR`；未知服务端异常仅返回通用 `500`，详细错误只记录在服务端，避免向浏览器泄露数据库或文件路径。

前端“我的行程”使用 `GET /api/trips` 加载全部旅行，并通过更新 `status` 在 `draft`、`ready` 与 `archived` 之间切换。归档不会删除行程或照片。

```bash
curl -X PATCH http://localhost:3000/api/trips/TRIP_ID \
  -H 'content-type: application/json' \
  -d '{"status":"ready","title":"东京京都红叶之旅"}'
```

## AI 输出校验

人工 `POST /api/trips` 和 `PATCH /api/trips/:tripId` 对非空逐日日程也进行结构和一致性检查。日程数量须等于 durationDays，日号连续，日期与活动 ID 唯一，每日 2 至 4 项活动；费用币种一致且下限不高于上限。手动传入非法嵌套字段返回 400 / VALIDATION_ERROR，不写入数据。

修改 startDate 会重新计算每日 date 和 endDate；startDate 为空字符串时清空精确日期。没有精确出发日时每日 date 可省略，界面按 dayNumber 显示。旧版“第 N 天”占位可在保存时转换，不视为 ISO 日期。ready 状态必须包含有效日程。只改 durationDays 而不更新已有日程会被拒绝。

所有模型响应先通过 Ajv 校验对应 JSON Schema，再进入业务检查。缺失嵌套字段、非法类型、未知字段、负数费用、倒置区间或混合币种将返回 `502 / AI_INVALID_OUTPUT`，不会保存结果。首版生成按日号排序，以确认卡里的最新字段为准。人均总预算由五类分项的上下限分别相加并保留两位小数。

## AI 生成行程

先复制 `.env.example` 为 `.env`，或在本机创建 `.env.local` 并在其中设置 `DEEPSEEK_API_KEY`。`.env.local` 优先用于本机覆盖配置；密钥只在服务端读取，浏览器与数据库均不会收到该值。

```bash
cp .env.example .env
npm start
```

`POST /api/trips/:tripId/generate` 会调用 DeepSeek Responses API，以 `schemas/itinerary-generation.schema.json` 约束模型输出，再为每个日期与活动补充本地 ID 并保存。每天包含预计步行距离、通勤分钟数和主要交通提示。模型同时返回人均总预算与大交通、住宿、餐饮、景点活动、预留金五类估算区间，以及与路线匹配的住宿区域和交通方式建议。住宿建议不绑定实时库存，交通建议不虚构实时班次与票价。需求识别使用 `schemas/trip-intent.schema.json`。若缺少 API Key，接口返回 `503`，不会伪造行程。

DeepSeek 请求默认在 45 秒后超时并返回 `504`，可通过 `DEEPSEEK_TIMEOUT_MS` 在 1000–180000 毫秒范围内调整。服务端根据用户人均预算计算 `budgetEstimate.status`：

- `sufficient`：估算上限低于预算的 85%。
- `near_limit`：估算上限达到预算的 85%，但未超过预算。
- `over_budget`：估算上限超过用户预算。
- `unbudgeted`：用户未设置预算。

## 局部重规划与锁定

锁定某一天：

```bash
curl -X PATCH http://localhost:3000/api/trips/TRIP_ID/locks \
  -H 'content-type: application/json' \
  -d '{"dayNumber":3,"locked":true}'
```

锁定某个活动时额外传入 `activityId`。服务端会在重规划后强制恢复所有锁定内容，不依赖模型自行遵守。

局部调整：

```bash
curl -X POST http://localhost:3000/api/trips/TRIP_ID/revisions \
  -H 'content-type: application/json' \
  -d '{
    "instruction":"第三天减少一个景点，安排更多休息时间",
    "scope":"days",
    "affectedDayNumbers":[3],
    "preserveLockedItems":true
  }'
```

恢复锁定活动后还会检查每日 2 至 4 项活动限制、锁定项的相对顺序，以及有明确开始时间的活动是否重叠。只给出上午或下午时不能据此保证无时间冲突。若恢复的最终行程不同于模型候选，将增加一次只重算预算和住宿交通建议的调用；该调用失败时不会写入旅行和修订。每次调用单独使用配置的超时，整次调整可能经历两次等待。

`scope: "days"` 只允许修改指定日期；`scope: "trip"` 可调整整个行程。响应包含保存后的 `trip`，以及受影响日期、修改摘要、预算变化和版本号组成的 `revision`。前端通过 `GET /api/trips/:tripId/revisions` 按时间倒序展示完整修改记录。

测试或部署时可用 `DATABASE_PATH` 覆盖默认的 `data/travel-agent.db`。

## 分享与导出

行程页的“分享”按钮调用 `POST /api/trips/:tripId/share` 创建不可猜测的分享令牌，并复制形如 `/?share=TOKEN` 的链接。访问该链接时，前端只调用 `GET /api/shared/:token`，隐藏编辑、锁定、修改历史等操作。公开响应不包含原始对话、个人偏好与限制、预算目标、相册和行前清单，仅保留展示行程所需的信息。可用 `DELETE /api/trips/:tripId/share` 立即撤销链接。

相同旅行重复分享默认复用现有令牌；传入 `rotate: true` 可以使旧链接失效并创建新令牌。分享链接仍依赖当前服务实例及其数据库可被访问。

`GET /api/trips/:tripId/export` 会下载 UTF-8 Markdown 文档，包含旅行概览、预算、逐日活动与出行提示：

```bash
curl -OJ http://localhost:3000/api/trips/TRIP_ID/export
```

## 旅行相册

MVP 使用 JSON data URL 上传 JPEG、PNG 或 WebP，每张图片最大 8 MB。图片文件保存在 `data/uploads/`，SQLite 仅保存 URL、标题、关联日期与封面等元数据。

```bash
curl -X POST http://localhost:3000/api/trips/TRIP_ID/photos \
  -H 'content-type: application/json' \
  -d '{
    "dataUrl":"data:image/png;base64,...",
    "caption":"西湖日落",
    "dayNumber":2
  }'
```

第一张上传成功的照片自动成为封面；删除封面后会自动选择下一张照片。可通过 `UPLOADS_PATH` 覆盖默认图片目录。`data/uploads/` 已被 Git 忽略。

## 行前准备清单

`POST /api/trips/:tripId/checklist/generate` 根据目的地、时间、同行人、偏好与已有行程调用 DeepSeek 生成准备事项。模型只生成“核对证件要求”等可执行提醒，不把签证、健康或保险信息表述成实时政策结论。请求可携带 `expectedVersion`：

```bash
curl -X POST http://localhost:3000/api/trips/TRIP_ID/checklist/generate \
  -H 'content-type: application/json' \
  -d '{"expectedVersion":3}'
```

重新生成时会按标题保留已有勾选状态，并保留未重复的手动事项。手动添加使用 `POST /api/trips/:tripId/checklist`，正文包含 `title`、可选 `reason`、`category` 与 `expectedVersion`；分类可选 `documents`、`booking`、`packing`、`health`、`money`、`other`。
