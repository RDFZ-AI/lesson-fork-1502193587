<!-- RDFZ lesson integration -->
# 本仓库的实际接入方式

输入模式为 standalone。仓库教学主入口已经使用官方课件 SDK 提供服务，本候选沿用这个服务入口，声明 bridge=true、schoolData=true、useRuntime=true。它包含个人错题、附件、识别和模型批改，不能仅发布前端页面。独立 API 服务及本地账号工具代码、原账号文件和原数据目录保留；宿主发布入口明确选择平台身份与平台模型，不读取旧 Bearer 身份，不自动迁移旧记录。

## 构建与发布

apps/web/index.html 引用 src/main.tsx，不是免构建成品；未发现已提交的可直接浏览静态教学成品。使用根 package.json 的 build 脚本。前端产物为 apps/web/dist；服务入口为 build/server/dist/index.js。现有 scripts/build-release.mjs 将服务依赖、ESM package.json、题库及官方 rdfz-runtime/server.cjs 放进入口所在目录，并将公开样本复制到前端 samples 目录。平台复制产物后不应依赖源码目录。

Vite 已读取 NEXT_PUBLIC_BASE_PATH。浏览器 API、附件和资源通过 apps/web/src/lib/identity.ts 的 lessonUrl() 按文档 URL 解析，兼容无尾斜杠挂载根、index.html 和教师前缀；hash 导航保留挂载路径。不要硬编码课件 ID 或使用站点根路径访问课件资源。

健康路径 GET /api/health 在身份校验、仓库初始化、写锁和模型调用前返回，不写盘、不依赖 NAS 或学生身份。SDK 原件由平台提供，不修改。未变更依赖声明、锁文件或构建脚本，也未用构建脚本改写业务源码。

## 教师后台与权限

普通课件页 /lesson/<id>（含预览）只提供学生或匿名视图，不会注入 context.teacher。教师查看全班结果与判分必须从平台的「查看作答/结果」入口 /lesson/<id>/results 打开；平台按班选定后挂载 /_teacher/<classId>/，共享模式挂载 /_teacher/_shared/。后续后台请求和返回链接必须保留这个挂载前缀。class 模式要求学校已建班并设置本课件使用班级。

当前仓库没有教师查看全班结果或判分界面，不新增后台、结果页或假按钮。原全局题库管理及外部密钥接口不作为教师结果后台，在宿主入口停用。后续教师操作必须单独校验当前请求的 context.teacher，并使用对应 dataScope；严禁添加学号、手机号白名单、环境变量提权或学生端身份调试按钮。

## 学生登录与数据边界

页面启动不自动弹登录框。登录页提供显式「学生登录」按钮，仅用户点击时调用 apps/web/src/lib/identity.ts 的 requestPlatformLogin()，在当前 frameElement 派发 rdfz:lesson-identity。示例：按钮的 onClick 回调内执行 requestPlatformLogin()。用户切换身份或退出也由宿主身份选择框完成。不要在页面加载、会话恢复、进度记录或身份通知处理中调用该函数。

初始及重新确认身份使用 apps/web/src/lib/api.ts 的 restoreSession()，读取当前课件 api/auth/me；服务端根据当前请求 context.student 返回会话。消息监听先于 React 启动和异步会话读取安装，同时验证 event.source === window.parent 与 event.origin === location.origin，按身份字段值去重。首次快照触发会话同步；重复快照不重置页面。切换学生、班级、分组或退出时，中断旧请求，销毁旧用户组件状态并重读会话；保持 iframe 和原导航，不调用 location.reload()，收到通知不再弹登录框。消息中的 student 不用于服务端授权。

浏览器入口清除历史本地登录令牌，仅停止使用旧凭证，不删除草稿和历史数据。宿主入口不会接受自建账号、JWT、前端用户 ID 或供应商 API Key 代替平台身份；旧账号工具模块仍保留供独立环境使用。本机匿名草稿与服务端已登录记录隔离，不自动认领，不宣称本地数据已同步；旧数据没有可信映射时，平台身份从空记录开始，禁止按姓名或邮箱自动认领。未来新增按身份提交业务时必须由服务端重新校验权限。

## 存储、附件与任务

每个业务请求在身份确认后使用 context.dataScope.dataRoot。个人记录、图片、PDF 和任务沿用原所有者检查，匿名请求不得读取或写入个人数据。归档目录也在请求内解析为当前 dataRoot 下的 archive，不再回退到跨班全局归档。独立工具没有课件请求时仍使用原显式目录配置。旧目录保留，不自动搬运或合并。

apps/server/src/store/db.ts 已使用每请求独立快照。withRepository 在读取快照和最终合并落盘时持短写锁，业务处理、图片处理、PDF 渲染及模型调用在锁外。写回重新读取最新记录，合并本次改变；同一记录发生并发冲突时返回 STORAGE_CONFLICT，避免旧快照覆盖其他操作。

任务在创建时固定所有者，模型步骤在创建任务的有效请求内完成，沿用原作用域写回；结果读取仍按当前请求鉴权。不得缓存首次初始化学生身份，不得在响应后借用已结束请求的 runtimeServices。

## 平台模型及能力范围

真实教学调用从 gateway/live.ts 进入 model-providers.ts，宿主请求直接调用 host.ts 的 platformCompletion(messages, maxTokens, timeoutMs)。它从当前请求取得 runtimeServices，执行 chatCompletion({messages,maxTokens,timeoutMs,signal}) 并读取结果 .content。保留识别、图像、解题、复习及费曼业务的提示词和解析；平台选择模型，无需 API Key，不指定供应商模型名与 temperature，也不回退供应商直连。匿名请求没有模型权限。

后续服务端调用示例：在 startLessonApplication 的当前请求处理函数中执行 const result = await runtimeServices.chatCompletion({ messages, maxTokens: 2000, signal: request.signal })，然后读取 result.content。需要流式时使用当前请求的 runtimeServices.chatCompletionStream。图片消息使用 {type:'image',image:{data,mimeType}}。

严禁在 withStoreWriteLock 写锁回调内执行 chatCompletion、chatCompletionStream、lookupStudent 或其他网络调用。必须先读取快照，在锁外完成模型或网络请求，最后短时间加锁按最新记录合并写回。

当前平台契约不支持语音转写，宿主课件停用 ASR 调用，元数据返回 asr=false，/api/asr 返回 ASR_UNAVAILABLE。文字作答和评分继续保留。设置页移除密钥管理和供应商配置提示；外部 API 服务的原模块留在独立入口，不能从宿主课件访问。模型连接测试只在用户点击时发起，使用一次当前请求的平台调用，不将停用的语音能力判为模型故障。

## 核对与验证状态

已只读检查教学 HTML、React 启动及会话调用、身份消息监听、Vite 基址、构建与发布脚本、SDK 装载、身份映射、业务路由、附件读取、任务、存储、归档和实际模型调用链。保持服务端会话及原业务响应结构，模型连接响应仍使用原前端类型；前端登录和设置调用同步调整。

按照本次分析约束，未安装依赖、执行仓库脚本、运行构建、启动服务或执行测试。完整候选的构建、发布产物冷启动和健康检查由平台实际验证。
